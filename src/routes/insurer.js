const express = require('express');
const { ROLES } = require('../config');
const { appendAuditLog } = require('../services/audit');
const {
  expireStaleConsents,
  filterVisibleRecordsForActor,
  canActorAccessRecord,
  createConsentRequest,
} = require('../services/consent');
const { readRecordBlob } = require('../services/compression');

function createInsurerRouter({ store, blobStore, auth }) {
  const router = express.Router();
  router.use(auth.requireRole(ROLES.INSURER));

  router.get('/patients/lookup', async (req, res, next) => {
    try {
      const healthId = String(req.query.healthId || '').trim().toUpperCase();
      if (!/^SW-[A-Z0-9]{4}$/.test(healthId)) {
        return res.status(400).json({ error: 'Valid SW-XXXX Health ID is required' });
      }
      const profiles = await store.list('patient_profiles', [['healthId', '==', healthId]]);
      const profile = profiles[0];
      if (!profile || profile.status === 'DELETED') {
        return res.status(404).json({ error: 'Patient Health ID not found' });
      }
      return res.json({
        patient: {
          id: profile.id,
          healthId: profile.healthId,
          status: profile.status,
        },
      });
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

  // Insurer sees ONLY the document list the patient has approved, nothing else
  router.get('/records', async (req, res, next) => {
    try {
      await expireStaleConsents(store);
      const myConsents = await store.list('consents', [['granteeId', '==', req.user.id]]);
      const patientIds = [...new Set(myConsents.map((c) => c.patientId))];
      const approvedRecords = [];

      for (const patientId of patientIds) {
        const visible = await filterVisibleRecordsForActor(store, req.user, patientId);
        for (const rec of visible) {
          approvedRecords.push({
            id: rec.id,
            patientId: rec.patientId,
            healthId: rec.healthId,
            title: rec.title,
            recordType: rec.recordType,
            sourceLabel: rec.sourceLabel,
            fileName: rec.fileName,
            createdAt: rec.createdAt,
          });
        }
        if (visible.length > 0) {
          await appendAuditLog(store, {
            actorId: req.user.id,
            actorRole: ROLES.INSURER,
            action: 'INSURER_VIEWED_APPROVED_LIST',
            patientId,
            targetId: req.user.id,
            metadata: { count: visible.length },
          });
        }
      }

      return res.json({ records: approvedRecords });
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
        return res.status(403).json({ error: 'Access denied: active patient consent is required' });
      }
      const buf = await readRecordBlob({ blobStore, record });
      if (!buf) return res.status(404).json({ error: 'Record blob missing' });

      await store.set('records', record.id, { ...record, lastAccessedAt: new Date().toISOString() });
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.INSURER,
        action: 'INSURER_DOWNLOADED_RECORD',
        patientId: record.patientId,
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

  return router;
}

module.exports = { createInsurerRouter };
