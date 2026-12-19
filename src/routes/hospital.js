const express = require('express');
const multer = require('multer');
const { ROLES, RECORD_TYPES } = require('../config');
const { randomId, sha256Hex, validateAndHashKycLast4 } = require('../crypto');
const { appendAuditLog } = require('../services/audit');
const { generateUniqueHealthId } = require('../services/healthId');
const {
  expireStaleConsents,
  filterVisibleRecordsForActor,
  canActorAccessRecord,
  createConsentRequest,
} = require('../services/consent');
const { storeRecordBlobWithQuota, readRecordBlob, recalculatePatientStorage } = require('../services/compression');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function createHospitalRouter({ store, blobStore, config, auth }) {
  const router = express.Router();
  router.use(auth.requireRole(ROLES.HOSPITAL));

  router.get('/metrics', async (req, res, next) => {
    try {
      await expireStaleConsents(store);
      const uploads = await store.list('records', [['sourceHospitalId', '==', req.user.id]]);
      const createdProfiles = await store.list('patient_profiles', [['createdByHospitalId', '==', req.user.id]]);
      const consents = await store.list('consents', [['granteeId', '==', req.user.id]]);
      return res.json({
        ownUploadsCount: uploads.length,
        deskProfilesCreated: createdProfiles.length,
        pendingApprovals: createdProfiles.filter((p) => p.status === 'PENDING').length,
        consentsRequested: consents.length,
        consentsActive: consents.filter((c) => c.status === 'APPROVED' || c.status === 'NARROWED').length,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/patients/search', async (req, res, next) => {
    try {
      const healthId = String(req.query.healthId || '').trim().toUpperCase();
      if (!/^SW-[A-Z0-9]{4}$/.test(healthId)) {
        return res.status(400).json({ error: 'Search requires a valid SW-XXXX Health ID' });
      }
      const profiles = await store.list('patient_profiles', [['healthId', '==', healthId]]);
      const profile = profiles[0];
      if (!profile || profile.status === 'DELETED') {
        return res.status(404).json({ error: 'Patient Health ID not found' });
      }

      const visibleRecords = await filterVisibleRecordsForActor(store, req.user, profile.id);
      const consentedViews = visibleRecords.filter((r) => r.sourceHospitalId !== req.user.id);
      if (consentedViews.length > 0) {
        await appendAuditLog(store, {
          actorId: req.user.id,
          actorRole: ROLES.HOSPITAL,
          action: 'HOSPITAL_VIEWED_CONSENTED_RECORDS',
          patientId: profile.id,
          targetId: profile.healthId,
          metadata: { recordIds: consentedViews.map((r) => r.id) },
        });
      }

      return res.json({
        patient: {
          id: profile.id,
          healthId: profile.healthId,
          fullName: profile.fullName,
          status: profile.status,
          kycType: profile.kycType,
        },
        visibleRecords,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/patients', async (req, res, next) => {
    try {
      const { fullName, contactEmail, kycType = 'AADHAAR', kycLast4 } = req.body || {};
      const cleanName = String(fullName || '').trim();
      const cleanEmail = contactEmail ? String(contactEmail).trim().toLowerCase() : null;
      if (!cleanName || cleanName.length < 2) {
        return res.status(400).json({ error: 'Patient fullName is required' });
      }
      if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ error: 'Invalid contactEmail format' });
      }

      const kycLast4Hash = validateAndHashKycLast4(kycType, kycLast4, config.kycHashPepper);
      const healthId = await generateUniqueHealthId(store);
      const profileId = randomId('pat');
      const now = new Date().toISOString();

      const profile = {
        id: profileId,
        healthId,
        userId: null,
        fullName: cleanName,
        contactEmail: cleanEmail,
        kycType: String(kycType).toUpperCase(),
        kycLast4Hash,
        status: 'PENDING',
        verificationDisclaimer: 'Hospital desk entry — Pending Super Admin approval (not government verified)',
        createdByHospitalId: req.user.id,
        createdByHospitalName: req.user.orgName || req.user.fullName,
        storageUsedBytes: 0,
        storageQuotaBytes: config.storageQuotaBytes,
        isSample: false,
        createdAt: now,
      };
      await store.set('patient_profiles', profileId, profile);

      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.HOSPITAL,
        action: 'HOSPITAL_CREATED_PENDING_PROFILE',
        patientId: profileId,
        targetId: healthId,
        metadata: { healthId, kycType: profile.kycType },
      });

      return res.status(201).json({
        profile: {
          id: profile.id,
          healthId: profile.healthId,
          fullName: profile.fullName,
          status: profile.status,
          kycType: profile.kycType,
          verificationDisclaimer: profile.verificationDisclaimer,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/records', upload.single('file'), async (req, res, next) => {
    try {
      const { healthId, title, recordType = 'DISCHARGE_SUMMARY', textContent, fileName } = req.body || {};
      const cleanHealthId = String(healthId || '').trim().toUpperCase();
      const cleanTitle = String(title || '').trim();
      const cleanType = String(recordType || 'DISCHARGE_SUMMARY').toUpperCase();

      if (!/^SW-[A-Z0-9]{4}$/.test(cleanHealthId)) {
        return res.status(400).json({ error: 'Valid SW-XXXX Health ID is required' });
      }
      if (!cleanTitle || cleanTitle.length < 2) {
        return res.status(400).json({ error: 'Record title is required' });
      }
      if (!RECORD_TYPES.includes(cleanType)) {
        return res.status(400).json({ error: `Invalid recordType. Allowed: ${RECORD_TYPES.join(', ')}` });
      }

      const profiles = await store.list('patient_profiles', [['healthId', '==', cleanHealthId]]);
      const profile = profiles[0];
      if (!profile || profile.status === 'DELETED') {
        return res.status(404).json({ error: 'Patient profile not found' });
      }

      let buffer;
      let mimeType;
      let finalFileName;
      if (req.file) {
        buffer = req.file.buffer;
        mimeType = req.file.mimetype || 'application/octet-stream';
        finalFileName = req.file.originalname || 'hospital-report.bin';
      } else if (typeof textContent === 'string' && textContent.trim().length > 0) {
        buffer = Buffer.from(textContent, 'utf8');
        mimeType = 'text/plain';
        finalFileName = String(fileName || 'discharge-report.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
      } else {
        return res.status(400).json({ error: 'Either a file upload or textContent is required' });
      }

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

      const hospitalLabel = req.user.orgName || req.user.fullName;
      const now = new Date().toISOString();
      const record = {
        id: recordId,
        patientId: profile.id,
        healthId: profile.healthId,
        title: cleanTitle,
        recordType: cleanType,
        sourceRole: ROLES.HOSPITAL,
        sourceHospitalId: req.user.id,
        sourceLabel: `Uploaded by ${hospitalLabel}`,
        mimeType,
        fileName: finalFileName,
        ...storedMeta,
        gcsObjectPath: objectPath,
        sha256: sha256Hex(buffer),
        lastAccessedAt: now,
        createdAt: now,
      };
      await store.set('records', recordId, record);
      await recalculatePatientStorage(store, profile.id);

      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.HOSPITAL,
        action: 'RECORD_UPLOADED_BY_HOSPITAL',
        patientId: profile.id,
        targetId: recordId,
        metadata: { healthId: profile.healthId, title: cleanTitle, recordType: cleanType },
      });

      return res.status(201).json({ record });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/uploads', async (req, res, next) => {
    try {
      const records = await store.list('records', [['sourceHospitalId', '==', req.user.id]]);
      records.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return res.json({ records });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/records/:id/download', async (req, res, next) => {
    try {
      const record = await store.get('records', req.params.id);
      if (!record) return res.status(404).json({ error: 'Record not found' });
      const allowed = await canActorAccessRecord(store, req.user, record);
      if (!allowed) {
        return res.status(403).json({ error: 'Access denied: hospitals can view only own uploads or actively consented records' });
      }
      const buf = await readRecordBlob({ blobStore, record });
      if (!buf) return res.status(404).json({ error: 'Record blob missing' });

      await store.set('records', record.id, { ...record, lastAccessedAt: new Date().toISOString() });
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.HOSPITAL,
        action: 'HOSPITAL_DOWNLOADED_RECORD',
        patientId: record.patientId,
        targetId: record.id,
        metadata: { ownUpload: record.sourceHospitalId === req.user.id, title: record.title },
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
      const consents = await store.list('consents', [['granteeId', '==', req.user.id]]);
      consents.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
      return res.json({ consents });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/consents/request', async (req, res, next) => {
    try {
      const { healthId, purpose, recordTypes, durationHours } = req.body || {};
      const cleanHealthId = String(healthId || '').trim().toUpperCase();
      const profiles = await store.list('patient_profiles', [['healthId', '==', cleanHealthId]]);
      const profile = profiles[0];
      if (!profile || profile.status === 'DELETED') {
        return res.status(404).json({ error: 'Patient Health ID not found' });
      }
      const consent = await createConsentRequest(store, {
        patientId: profile.id,
        granteeUser: req.user,
        purpose,
        recordTypes,
        durationHours,
      });
      return res.status(201).json({ consent });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createHospitalRouter };
