const express = require('express');
const multer = require('multer');
const { ROLES, RECORD_TYPES, CONSENT_STATUS } = require('../config');
const { randomId, sha256Hex } = require('../crypto');
const { appendAuditLog, verifyAuditChain } = require('../services/audit');
const { buildQrPayload, generateQrDataUrl, generateHealthCardPdfBuffer } = require('../services/healthId');
const { expireStaleConsents, sanitizeRecordTypes } = require('../services/consent');
const {
  storeRecordBlobWithQuota,
  readRecordBlob,
  compressIdleRecords,
  recalculatePatientStorage,
} = require('../services/compression');
const { enqueueEmailJob, processEmailQueue } = require('../services/email');
const { clearSessionCookie } = require('../middleware/auth');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function createPatientRouter({ store, blobStore, config, auth }) {
  const router = express.Router();
  router.use(auth.requireRole(ROLES.PATIENT));

  router.get('/profile', async (req, res, next) => {
    try {
      const profile = await store.get('patient_profiles', req.user.patientId);
      if (!profile) return res.status(404).json({ error: 'Patient profile not found' });
      const { qrUri, token } = buildQrPayload(profile, config);
      const qrDataUrl = await generateQrDataUrl(qrUri);
      return res.json({
        profile,
        qr: { qrUri, token, dataUrl: qrDataUrl },
        plannedIntegrations: [
          { name: 'FHIR R4 Export', status: 'Planned' },
          { name: 'ABDM / ABHA Bridge', status: 'Planned' },
          { name: 'Real SMS Alerts', status: 'Planned' },
        ],
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/card.pdf', async (req, res, next) => {
    try {
      const profile = await store.get('patient_profiles', req.user.patientId);
      if (!profile) return res.status(404).json({ error: 'Patient profile not found' });
      const pdfBuf = await generateHealthCardPdfBuffer(profile, req.user, config);
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.PATIENT,
        action: 'HEALTH_CARD_PDF_DOWNLOADED',
        patientId: profile.id,
        targetId: profile.healthId,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${profile.healthId}-health-card.pdf"`);
      return res.send(pdfBuf);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/records', async (req, res, next) => {
    try {
      const records = await store.list('records', [['patientId', '==', req.user.patientId]]);
      records.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return res.json({ records });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/records', upload.single('file'), async (req, res, next) => {
    try {
      const { title, recordType = 'OTHER', textContent, fileName } = req.body || {};
      const cleanTitle = String(title || '').trim();
      const cleanType = String(recordType || 'OTHER').toUpperCase();
      if (!cleanTitle || cleanTitle.length < 2) {
        return res.status(400).json({ error: 'Record title is required' });
      }
      if (!RECORD_TYPES.includes(cleanType)) {
        return res.status(400).json({ error: `Invalid recordType. Allowed: ${RECORD_TYPES.join(', ')}` });
      }

      let buffer;
      let mimeType;
      let finalFileName;
      if (req.file) {
        buffer = req.file.buffer;
        mimeType = req.file.mimetype || 'application/octet-stream';
        finalFileName = req.file.originalname || 'report.bin';
      } else if (typeof textContent === 'string' && textContent.trim().length > 0) {
        buffer = Buffer.from(textContent, 'utf8');
        mimeType = 'text/plain';
        finalFileName = String(fileName || 'record.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
      } else {
        return res.status(400).json({ error: 'Either a file upload or textContent is required' });
      }

      const profile = await store.get('patient_profiles', req.user.patientId);
      const recordId = randomId('rec');
      const objectPath = `patients/${profile.id}/${recordId}_${finalFileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const storedMeta = await storeRecordBlobWithQuota({
        store,
        blobStore,
        patientId: profile.id,
        objectPath,
        buffer,
        mimeType,
      });

      const now = new Date().toISOString();
      const record = {
        id: recordId,
        patientId: profile.id,
        healthId: profile.healthId,
        title: cleanTitle,
        recordType: cleanType,
        sourceRole: ROLES.PATIENT,
        sourceHospitalId: null,
        sourceLabel: 'Uploaded by Patient',
        mimeType,
        fileName: finalFileName,
        ...storedMeta,
        gcsObjectPath: objectPath,
        sha256: sha256Hex(buffer),
        lastAccessedAt: now,
        createdAt: now,
      };
      await store.set('records', recordId, record);
      const storageUsedBytes = await recalculatePatientStorage(store, profile.id);

      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.PATIENT,
        action: 'RECORD_UPLOADED_BY_PATIENT',
        patientId: profile.id,
        targetId: recordId,
        metadata: { title: cleanTitle, recordType: cleanType, bytes: buffer.length },
      });

      return res.status(201).json({ record, storageUsedBytes });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/records/:id/download', async (req, res, next) => {
    try {
      const record = await store.get('records', req.params.id);
      if (!record || record.patientId !== req.user.patientId) {
        return res.status(404).json({ error: 'Record not found' });
      }
      const buf = await readRecordBlob({ blobStore, record });
      if (!buf) return res.status(404).json({ error: 'Record file blob missing' });

      await store.set('records', record.id, { ...record, lastAccessedAt: new Date().toISOString() });
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.PATIENT,
        action: 'RECORD_DOWNLOADED',
        patientId: req.user.patientId,
        targetId: record.id,
        metadata: { title: record.title },
      });

      res.setHeader('Content-Type', record.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${record.fileName || record.id}"`);
      return res.send(buf);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/consents', async (req, res, next) => {
    try {
      await expireStaleConsents(store);
      const consents = await store.list('consents', [['patientId', '==', req.user.patientId]]);
      consents.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
      return res.json({ consents });
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/consents/:id', async (req, res, next) => {
    try {
      const consent = await store.get('consents', req.params.id);
      if (!consent || consent.patientId !== req.user.patientId) {
        return res.status(404).json({ error: 'Consent request not found' });
      }
      const { action, allowedRecordTypes, allowedRecordIds, durationHours } = req.body || {};
      const act = String(action || '').toUpperCase();
      const now = new Date();
      let nextStatus = consent.status;
      let nextTypes = consent.allowedRecordTypes;
      let nextIds = consent.allowedRecordIds || [];
      let nextExpiresAt = consent.expiresAt;
      let revokedAt = consent.revokedAt || null;

      if (act === 'APPROVE') {
        const hours = Math.min(Math.max(Number(durationHours || consent.durationHours || 24), 1), 24 * 365);
        nextStatus = CONSENT_STATUS.APPROVED;
        nextExpiresAt = new Date(now.getTime() + hours * 3600 * 1000).toISOString();
      } else if (act === 'NARROW') {
        nextTypes = sanitizeRecordTypes(allowedRecordTypes || consent.allowedRecordTypes);
        if (Array.isArray(allowedRecordIds)) {
          nextIds = allowedRecordIds.map((x) => String(x));
        }
        const hours = Math.min(Math.max(Number(durationHours || consent.durationHours || 24), 1), 24 * 365);
        nextStatus = CONSENT_STATUS.NARROWED;
        nextExpiresAt = new Date(now.getTime() + hours * 3600 * 1000).toISOString();
      } else if (act === 'DECLINE') {
        nextStatus = CONSENT_STATUS.DECLINED;
        nextExpiresAt = null;
      } else if (act === 'REVOKE') {
        nextStatus = CONSENT_STATUS.REVOKED;
        nextExpiresAt = now.toISOString();
        revokedAt = now.toISOString();
      } else {
        return res.status(400).json({ error: 'action must be APPROVE, NARROW, DECLINE, or REVOKE' });
      }

      const updated = {
        ...consent,
        status: nextStatus,
        allowedRecordTypes: nextTypes,
        allowedRecordIds: nextIds,
        expiresAt: nextExpiresAt,
        revokedAt,
        updatedAt: now.toISOString(),
      };
      await store.set('consents', consent.id, updated);

      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.PATIENT,
        action: `CONSENT_${act}`,
        patientId: req.user.patientId,
        targetId: consent.id,
        metadata: {
          granteeId: consent.granteeId,
          granteeRole: consent.granteeRole,
          status: nextStatus,
          allowedRecordTypes: nextTypes,
          allowedRecordIds: nextIds,
          expiresAt: nextExpiresAt,
        },
      });

      const grantee = await store.get('users', consent.granteeId);
      const profile = await store.get('patient_profiles', req.user.patientId);
      if (grantee) {
        await enqueueEmailJob(store, {
          userId: grantee.id,
          toEmail: grantee.email,
          templateKey: 'consent_notification',
          vars: { fullName: grantee.fullName, healthId: profile ? profile.healthId : '', status: nextStatus },
          dedupeKey: `consent_${consent.id}_${nextStatus}_${Date.now()}`,
        });
        await processEmailQueue({ store, config });
      }

      return res.json({ consent: updated });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/access-history', async (req, res, next) => {
    try {
      const logs = await store.list('audit_logs', [['patientId', '==', req.user.patientId]]);
      logs.sort((a, b) => b.seq - a.seq);
      const chainStatus = await verifyAuditChain(store);
      return res.json({ logs, chainIntegrity: chainStatus });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/storage', async (req, res, next) => {
    try {
      const profile = await store.get('patient_profiles', req.user.patientId);
      const records = await store.list('records', [['patientId', '==', req.user.patientId]]);
      const usedBytes = await recalculatePatientStorage(store, req.user.patientId);
      const originalBytes = records.reduce((s, r) => s + Number(r.originalSizeBytes || 0), 0);
      const compressedCount = records.filter((r) => r.compression === 'GZIP').length;
      return res.json({
        storageUsedBytes: usedBytes,
        storageQuotaBytes: profile.storageQuotaBytes,
        originalBytes,
        bytesSaved: Math.max(0, originalBytes - usedBytes),
        compressedCount,
        totalRecords: records.length,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/storage/compress', async (req, res, next) => {
    try {
      const force = Boolean(req.body && req.body.force);
      const result = await compressIdleRecords({
        store,
        blobStore,
        patientId: req.user.patientId,
        idleAgeMs: config.idleCompressAgeMs,
        force,
        actor: req.user,
      });
      const storageUsedBytes = await recalculatePatientStorage(store, req.user.patientId);
      return res.json({ ...result, storageUsedBytes });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/export', async (req, res, next) => {
    try {
      const profile = await store.get('patient_profiles', req.user.patientId);
      const records = await store.list('records', [['patientId', '==', req.user.patientId]]);
      const consents = await store.list('consents', [['patientId', '==', req.user.patientId]]);
      const logs = await store.list('audit_logs', [['patientId', '==', req.user.patientId]]);

      const recordsWithData = [];
      for (const rec of records) {
        const buf = await readRecordBlob({ blobStore, record: rec });
        recordsWithData.push({
          ...rec,
          contentBase64: buf ? buf.toString('base64') : null,
        });
      }

      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.PATIENT,
        action: 'PATIENT_DATA_EXPORTED',
        patientId: req.user.patientId,
        targetId: profile.healthId,
      });

      const bundle = {
        exportedAt: new Date().toISOString(),
        platform: 'SWASTHYA (Powered by OriginStack.ai)',
        profile,
        records: recordsWithData,
        consents,
        accessHistory: logs.sort((a, b) => a.seq - b.seq),
      };

      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${profile.healthId}-swasthya-export.json"`);
      return res.send(JSON.stringify(bundle, null, 2));
    } catch (err) {
      return next(err);
    }
  });

  router.delete('/account', async (req, res, next) => {
    try {
      const confirm = String((req.body && req.body.confirm) || '').trim();
      if (confirm !== 'DELETE') {
        return res.status(400).json({ error: 'Confirmation required: pass { "confirm": "DELETE" }' });
      }
      const patientId = req.user.patientId;
      const profile = await store.get('patient_profiles', patientId);
      const records = await store.list('records', [['patientId', '==', patientId]]);
      for (const rec of records) {
        await blobStore.deleteObject(rec.gcsObjectPath);
        await store.delete('records', rec.id);
      }

      const consents = await store.list('consents', [['patientId', '==', patientId]]);
      const now = new Date().toISOString();
      for (const con of consents) {
        await store.set('consents', con.id, {
          ...con,
          status: CONSENT_STATUS.REVOKED,
          revokedAt: now,
          updatedAt: now,
        });
      }

      if (profile) {
        await store.set('patient_profiles', patientId, {
          ...profile,
          fullName: 'Deleted Patient',
          contactEmail: null,
          kycLast4Hash: null,
          status: 'DELETED',
          storageUsedBytes: 0,
          deletedAt: now,
        });
      }

      await store.set('users', req.user.id, {
        ...req.user,
        fullName: 'Deleted User',
        passwordHash: 'DELETED',
        deletedAt: now,
      });

      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.PATIENT,
        action: 'PATIENT_ACCOUNT_DELETED',
        patientId,
        targetId: profile ? profile.healthId : patientId,
      });

      clearSessionCookie(res);
      return res.json({ deleted: true });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createPatientRouter };
