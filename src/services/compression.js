const zlib = require('zlib');
const { PATIENT_STORAGE_QUOTA_BYTES } = require('../config');
const { appendAuditLog } = require('./audit');

async function recalculatePatientStorage(store, patientId) {
  const records = await store.list('records', [['patientId', '==', patientId]]);
  const totalBytes = records.reduce((sum, r) => sum + Number(r.storedSizeBytes || r.originalSizeBytes || 0), 0);
  const profile = await store.get('patient_profiles', patientId);
  if (profile) {
    await store.set('patient_profiles', patientId, {
      ...profile,
      storageUsedBytes: totalBytes,
      storageQuotaBytes: profile.storageQuotaBytes || PATIENT_STORAGE_QUOTA_BYTES,
    });
  }
  return totalBytes;
}

async function storeRecordBlobWithQuota({ store, blobStore, patientId, objectPath, buffer, mimeType }) {
  const profile = await store.get('patient_profiles', patientId);
  if (!profile) {
    const err = new Error('Patient profile not found');
    err.statusCode = 404;
    throw err;
  }
  const quota = profile.storageQuotaBytes || PATIENT_STORAGE_QUOTA_BYTES;
  const currentUsed = Number(profile.storageUsedBytes || 0);
  if (currentUsed + buffer.length > quota) {
    const err = new Error('Patient 1 GB storage quota exceeded');
    err.statusCode = 413;
    throw err;
  }
  await blobStore.putObject(objectPath, buffer, mimeType);
  return {
    originalSizeBytes: buffer.length,
    storedSizeBytes: buffer.length,
    compression: 'NONE',
  };
}

async function readRecordBlob({ blobStore, record }) {
  const raw = await blobStore.getObject(record.gcsObjectPath);
  if (!raw) return null;
  if (record.compression === 'GZIP') {
    return zlib.gunzipSync(raw);
  }
  return raw;
}

async function compressIdleRecords({ store, blobStore, patientId = null, idleAgeMs, force = false, actor = { id: 'system', role: 'SYSTEM' } }) {
  const where = patientId ? [['patientId', '==', patientId]] : [];
  const records = await store.list('records', where);
  const nowMs = Date.now();
  let compressedCount = 0;
  let bytesSaved = 0;

  for (const rec of records) {
    if (rec.compression === 'GZIP') continue;
    const refTime = new Date(rec.lastAccessedAt || rec.createdAt).getTime();
    if (!force && nowMs - refTime < idleAgeMs) continue;

    const raw = await blobStore.getObject(rec.gcsObjectPath);
    if (!raw || raw.length === 0) continue;

    const gz = zlib.gzipSync(raw, { level: 9 });
    if (gz.length < raw.length) {
      const gzPath = `${rec.gcsObjectPath}.gz`;
      await blobStore.putObject(gzPath, gz, 'application/gzip');
      await blobStore.deleteObject(rec.gcsObjectPath);
      const saved = raw.length - gz.length;
      bytesSaved += saved;
      compressedCount++;
      await store.set('records', rec.id, {
        ...rec,
        gcsObjectPath: gzPath,
        storedSizeBytes: gz.length,
        compression: 'GZIP',
        compressedAt: new Date().toISOString(),
      });
      await recalculatePatientStorage(store, rec.patientId);
      await appendAuditLog(store, {
        actorId: actor.id,
        actorRole: actor.role,
        action: 'RECORD_LOSSLESS_COMPRESSED',
        patientId: rec.patientId,
        targetId: rec.id,
        metadata: { originalSizeBytes: raw.length, storedSizeBytes: gz.length, bytesSaved: saved },
      });
    }
  }
  return { compressedCount, bytesSaved };
}

module.exports = {
  recalculatePatientStorage,
  storeRecordBlobWithQuota,
  readRecordBlob,
  compressIdleRecords,
};
