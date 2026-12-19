const { CONSENT_STATUS, RECORD_TYPES, ROLES } = require('../config');
const { randomId } = require('../crypto');
const { appendAuditLog } = require('./audit');

function isConsentActive(consent, nowMs = Date.now()) {
  if (!consent) return false;
  if (consent.status !== CONSENT_STATUS.APPROVED && consent.status !== CONSENT_STATUS.NARROWED) {
    return false;
  }
  if (!consent.expiresAt) return false;
  return new Date(consent.expiresAt).getTime() > nowMs;
}

async function expireStaleConsents(store) {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const all = await store.list('consents');
  let expiredCount = 0;
  for (const consent of all) {
    if (
      (consent.status === CONSENT_STATUS.APPROVED || consent.status === CONSENT_STATUS.NARROWED) &&
      consent.expiresAt &&
      new Date(consent.expiresAt).getTime() <= nowMs
    ) {
      await store.set('consents', consent.id, {
        ...consent,
        status: CONSENT_STATUS.EXPIRED,
        updatedAt: nowIso,
      });
      await appendAuditLog(store, {
        actorId: 'system',
        actorRole: 'SYSTEM',
        action: 'CONSENT_AUTO_EXPIRED',
        patientId: consent.patientId,
        targetId: consent.id,
        metadata: { granteeId: consent.granteeId, granteeRole: consent.granteeRole },
      });
      expiredCount++;
    }
  }
  return expiredCount;
}

async function getActiveConsentsForGrantee(store, patientId, granteeId) {
  await expireStaleConsents(store);
  const consents = await store.list('consents', [
    ['patientId', '==', patientId],
    ['granteeId', '==', granteeId],
  ]);
  const nowMs = Date.now();
  return consents.filter((c) => isConsentActive(c, nowMs));
}

function recordMatchesConsent(record, consent) {
  if (!consent) return false;
  const types = Array.isArray(consent.allowedRecordTypes) ? consent.allowedRecordTypes : [];
  if (types.length > 0 && !types.includes(record.recordType)) {
    return false;
  }
  const ids = Array.isArray(consent.allowedRecordIds) ? consent.allowedRecordIds : [];
  if (ids.length > 0 && !ids.includes(record.id)) {
    return false;
  }
  return true;
}

async function filterVisibleRecordsForActor(store, actor, patientId) {
  const allRecords = await store.list('records', [['patientId', '==', patientId]]);
  if (actor.role === ROLES.PATIENT) {
    if (actor.patientId !== patientId) return [];
    return allRecords;
  }
  if (actor.role === ROLES.HOSPITAL) {
    const activeConsents = await getActiveConsentsForGrantee(store, patientId, actor.id);
    return allRecords.filter((rec) => {
      if (rec.sourceHospitalId && rec.sourceHospitalId === actor.id) return true;
      return activeConsents.some((c) => recordMatchesConsent(rec, c));
    });
  }
  if (actor.role === ROLES.INSURER) {
    const activeConsents = await getActiveConsentsForGrantee(store, patientId, actor.id);
    if (activeConsents.length === 0) return [];
    return allRecords.filter((rec) => activeConsents.some((c) => recordMatchesConsent(rec, c)));
  }
  return [];
}

async function canActorAccessRecord(store, actor, record) {
  if (!actor || !record) return false;
  if (actor.role === ROLES.PATIENT) {
    return actor.patientId === record.patientId;
  }
  if (actor.role === ROLES.HOSPITAL) {
    if (record.sourceHospitalId && record.sourceHospitalId === actor.id) return true;
    const activeConsents = await getActiveConsentsForGrantee(store, record.patientId, actor.id);
    return activeConsents.some((c) => recordMatchesConsent(record, c));
  }
  if (actor.role === ROLES.INSURER) {
    const activeConsents = await getActiveConsentsForGrantee(store, record.patientId, actor.id);
    return activeConsents.some((c) => recordMatchesConsent(record, c));
  }
  return false;
}

function sanitizeRecordTypes(input) {
  if (!Array.isArray(input) || input.length === 0) return [...RECORD_TYPES];
  const filtered = input.map((t) => String(t).toUpperCase()).filter((t) => RECORD_TYPES.includes(t));
  if (filtered.length === 0) {
    const err = new Error('At least one valid record type is required');
    err.statusCode = 400;
    throw err;
  }
  return [...new Set(filtered)];
}

async function createConsentRequest(store, { patientId, granteeUser, purpose, recordTypes, durationHours }) {
  const cleanPurpose = String(purpose || '').trim();
  if (cleanPurpose.length < 3) {
    const err = new Error('Purpose is required (at least 3 characters)');
    err.statusCode = 400;
    throw err;
  }
  const hours = Math.min(Math.max(Number(durationHours || 24), 1), 24 * 365);
  const allowedRecordTypes = sanitizeRecordTypes(recordTypes);
  const now = new Date();
  const consent = {
    id: randomId('con'),
    patientId,
    granteeId: granteeUser.id,
    granteeRole: granteeUser.role,
    granteeName: granteeUser.orgName || granteeUser.fullName || granteeUser.email,
    purpose: cleanPurpose,
    requestedRecordTypes: allowedRecordTypes,
    allowedRecordTypes,
    allowedRecordIds: [],
    durationHours: hours,
    status: CONSENT_STATUS.REQUESTED,
    expiresAt: null,
    requestedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    revokedAt: null,
  };
  await store.set('consents', consent.id, consent);
  await appendAuditLog(store, {
    actorId: granteeUser.id,
    actorRole: granteeUser.role,
    action: 'CONSENT_REQUESTED',
    patientId,
    targetId: consent.id,
    metadata: { purpose: cleanPurpose, recordTypes: allowedRecordTypes, durationHours: hours },
  });
  return consent;
}

module.exports = {
  isConsentActive,
  expireStaleConsents,
  getActiveConsentsForGrantee,
  recordMatchesConsent,
  filterVisibleRecordsForActor,
  canActorAccessRecord,
  sanitizeRecordTypes,
  createConsentRequest,
};
