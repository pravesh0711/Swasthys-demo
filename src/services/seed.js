const { ROLES, CONSENT_STATUS, PATIENT_STORAGE_QUOTA_BYTES } = require('../config');
const { hashPassword, validateAndHashKycLast4, sha256Hex } = require('../crypto');
const { appendAuditLog } = require('./audit');
const { ensureDefaultTemplates, enqueueEmailJob, processEmailQueue } = require('./email');

const SAMPLE_PASSWORD = 'SampleUser@2026';

async function seedSampleData({ store, blobStore, config }) {
  await ensureDefaultTemplates(store);
  if (!config.seedSampleData) return;

  const existingUsers = await store.list('users');
  if (existingUsers.length > 0) return;

  const now = new Date().toISOString();
  const passwordHash = hashPassword(SAMPLE_PASSWORD);

  // 1. Sample Patient
  const patientUserId = 'usr_sample_patient';
  const patientProfileId = 'pat_sample_1001';
  const sampleHealthId = 'SW-4821';

  await store.set('users', patientUserId, {
    id: patientUserId,
    email: 'patient.sample@swasthya.org',
    passwordHash,
    role: ROLES.PATIENT,
    fullName: 'Ananya Verma (Sample)',
    patientId: patientProfileId,
    healthId: sampleHealthId,
    mailboxVerified: true,
    isSample: true,
    createdAt: now,
  });

  await store.set('patient_profiles', patientProfileId, {
    id: patientProfileId,
    healthId: sampleHealthId,
    userId: patientUserId,
    fullName: 'Ananya Verma (Sample)',
    contactEmail: 'patient.sample@swasthya.org',
    kycType: 'AADHAAR',
    kycLast4Hash: validateAndHashKycLast4('AADHAAR', '4821', config.kycHashPepper),
    status: 'ACTIVE',
    storageUsedBytes: 0,
    storageQuotaBytes: PATIENT_STORAGE_QUOTA_BYTES,
    isSample: true,
    createdAt: now,
  });

  // 2. Sample Hospital
  const hospitalUserId = 'usr_sample_hospital';
  await store.set('users', hospitalUserId, {
    id: hospitalUserId,
    email: 'hospital.sample@swasthya.org',
    passwordHash,
    role: ROLES.HOSPITAL,
    fullName: 'Priya Nair (Sample Desk)',
    orgName: 'Arogya Care Hospital (Sample)',
    mailboxVerified: true,
    isSample: true,
    createdAt: now,
  });

  // 3. Sample Insurer
  const insurerUserId = 'usr_sample_insurer';
  await store.set('users', insurerUserId, {
    id: insurerUserId,
    email: 'insurer.sample@swasthya.org',
    passwordHash,
    role: ROLES.INSURER,
    fullName: 'Rohan Mehta (Sample Claims)',
    orgName: 'Suraksha Health Insurance (Sample)',
    mailboxVerified: true,
    isSample: true,
    createdAt: now,
  });

  // 4. Sample Super Admin
  const adminUserId = 'usr_sample_admin';
  await store.set('users', adminUserId, {
    id: adminUserId,
    email: 'admin.sample@swasthya.org',
    passwordHash,
    role: ROLES.ADMIN,
    fullName: 'Vikram Rao (Sample Admin)',
    orgName: 'SWASTHYA Platform Admin',
    mailboxVerified: true,
    isSample: true,
    createdAt: now,
  });

  // 5. Sample Medical Records (1 patient-uploaded, 1 hospital-uploaded)
  const patientReportText = Buffer.from(
    'SWASTHYA Sample Patient-Uploaded Lab Report\nPatient: Ananya Verma (SW-4821)\nHemoglobin: 13.4 g/dL\nFasting Glucose: 92 mg/dL\n'
  );
  const patientBlobPath = `patients/${patientProfileId}/rec_sample_lab.txt`;
  await blobStore.putObject(patientBlobPath, patientReportText, 'text/plain');
  await store.set('records', 'rec_sample_lab', {
    id: 'rec_sample_lab',
    patientId: patientProfileId,
    healthId: sampleHealthId,
    title: 'Annual Blood Panel (Sample)',
    recordType: 'LAB_REPORT',
    sourceRole: ROLES.PATIENT,
    sourceHospitalId: null,
    sourceLabel: 'Uploaded by Patient',
    mimeType: 'text/plain',
    fileName: 'annual-blood-panel.txt',
    originalSizeBytes: patientReportText.length,
    storedSizeBytes: patientReportText.length,
    compression: 'NONE',
    gcsObjectPath: patientBlobPath,
    sha256: sha256Hex(patientReportText),
    lastAccessedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: now,
  });

  const dischargeText = Buffer.from(
    'SWASTHYA Sample Hospital Discharge Summary\nHospital: Arogya Care Hospital (Sample)\nPatient: Ananya Verma (SW-4821)\nDiagnosis: Routine Viral Recovery\nAdvice: Hydration and rest for 5 days.\n'
  );
  const dischargeBlobPath = `patients/${patientProfileId}/rec_sample_discharge.txt`;
  await blobStore.putObject(dischargeBlobPath, dischargeText, 'text/plain');
  await store.set('records', 'rec_sample_discharge', {
    id: 'rec_sample_discharge',
    patientId: patientProfileId,
    healthId: sampleHealthId,
    title: 'OPD Discharge Summary (Sample)',
    recordType: 'DISCHARGE_SUMMARY',
    sourceRole: ROLES.HOSPITAL,
    sourceHospitalId: hospitalUserId,
    sourceLabel: 'Uploaded by Arogya Care Hospital (Sample)',
    mimeType: 'text/plain',
    fileName: 'opd-discharge-summary.txt',
    originalSizeBytes: dischargeText.length,
    storedSizeBytes: dischargeText.length,
    compression: 'NONE',
    gcsObjectPath: dischargeBlobPath,
    sha256: sha256Hex(dischargeText),
    lastAccessedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: now,
  });

  const currentProfile = await store.get('patient_profiles', patientProfileId);
  await store.set('patient_profiles', patientProfileId, {
    ...currentProfile,
    storageUsedBytes: patientReportText.length + dischargeText.length,
  });

  // 6. Sample Pending Desk Profile awaiting Super Admin approval
  await store.set('patient_profiles', 'pat_sample_pending', {
    id: 'pat_sample_pending',
    healthId: 'SW-9104',
    userId: null,
    fullName: 'Karthik Iyer (Sample Pending)',
    contactEmail: 'karthik.pending@swasthya.org',
    kycType: 'PAN',
    kycLast4Hash: validateAndHashKycLast4('PAN', '910K', config.kycHashPepper),
    status: 'PENDING',
    createdByHospitalId: hospitalUserId,
    createdByHospitalName: 'Arogya Care Hospital (Sample)',
    storageUsedBytes: 0,
    storageQuotaBytes: PATIENT_STORAGE_QUOTA_BYTES,
    isSample: true,
    createdAt: now,
  });

  // 7. Sample Consent Request from Insurer (pending patient decision)
  await store.set('consents', 'con_sample_insurer', {
    id: 'con_sample_insurer',
    patientId: patientProfileId,
    granteeId: insurerUserId,
    granteeRole: ROLES.INSURER,
    granteeName: 'Suraksha Health Insurance (Sample)',
    purpose: 'Cashless claim verification for OPD discharge',
    requestedRecordTypes: ['DISCHARGE_SUMMARY', 'LAB_REPORT'],
    allowedRecordTypes: ['DISCHARGE_SUMMARY', 'LAB_REPORT'],
    allowedRecordIds: [],
    durationHours: 72,
    status: CONSENT_STATUS.REQUESTED,
    expiresAt: null,
    requestedAt: now,
    updatedAt: now,
    revokedAt: null,
  });

  // 8. Seed initial hash-chained audit logs and sample email delivery
  await appendAuditLog(store, {
    actorId: patientUserId,
    actorRole: ROLES.PATIENT,
    action: 'SAMPLE_PROFILE_INITIALIZED',
    patientId: patientProfileId,
    targetId: sampleHealthId,
    metadata: { healthId: sampleHealthId },
  });

  await enqueueEmailJob(store, {
    userId: patientUserId,
    toEmail: 'patient.sample@swasthya.org',
    templateKey: 'patient_welcome_pdf',
    vars: { fullName: 'Ananya Verma (Sample)', healthId: sampleHealthId, role: ROLES.PATIENT },
    dedupeKey: `sample_welcome:${patientUserId}`,
    requiresMailboxVerified: true,
    hasHealthCardPdf: true,
  });
  await processEmailQueue({ store, config });
}

module.exports = { seedSampleData, SAMPLE_PASSWORD };
