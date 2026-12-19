const path = require('path');

const ROLES = Object.freeze({
  PATIENT: 'PATIENT',
  HOSPITAL: 'HOSPITAL',
  INSURER: 'INSURER',
  ADMIN: 'ADMIN',
});

const RECORD_TYPES = Object.freeze([
  'DISCHARGE_SUMMARY',
  'LAB_REPORT',
  'PRESCRIPTION',
  'IMAGING',
  'OTHER',
]);

const CONSENT_STATUS = Object.freeze({
  REQUESTED: 'REQUESTED',
  APPROVED: 'APPROVED',
  NARROWED: 'NARROWED',
  DECLINED: 'DECLINED',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED',
});

const EMAIL_STATUS = Object.freeze({
  QUEUED: 'queued',
  SENT: 'sent',
  FAILED: 'failed',
  DELIVERED: 'delivered',
  BOUNCED: 'bounced',
});

const PATIENT_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GB per patient

function requireSecret(envName, devFallback) {
  const val = process.env[envName];
  if (val && val.length >= 16) return val;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`Missing required production secret env var: ${envName}`);
  }
  return devFallback;
}

function getConfig() {
  const isProd = process.env.NODE_ENV === 'production';
  return {
    port: Number(process.env.PORT || 8080),
    nodeEnv: process.env.NODE_ENV || 'development',
    isProd,
    appBaseUrl: (process.env.APP_BASE_URL || 'http://localhost:8080').replace(/\/+$/, ''),
    dbMode: process.env.DB_MODE || (isProd ? 'firestore' : 'local'),
    blobMode: process.env.BLOB_MODE || (isProd ? 'gcs' : 'local'),
    localDataDir: path.resolve(process.env.LOCAL_DATA_DIR || './data'),
    gcpProjectId: process.env.GCP_PROJECT_ID || 'geminisprint26del-4685',
    gcsBucket: process.env.GCS_BUCKET || 'geminisprint26del-4685-swasthya-records',
    qrTokenSecret: requireSecret('QR_TOKEN_SECRET', 'dev-only-qr-token-secret-32chars!!'),
    sessionSecret: requireSecret('SESSION_SECRET', 'dev-only-session-secret-32chars!!'),
    kycHashPepper: requireSecret('KYC_HASH_PEPPER', 'dev-only-kyc-hash-pepper-32chars!!'),
    cronToken: requireSecret('CRON_TOKEN', 'dev-only-cron-token-secret-32chars'),
    smtpHost: process.env.SMTP_HOST || '',
    smtpPort: Number(process.env.SMTP_PORT || 587),
    smtpUser: process.env.SMTP_USER || '',
    smtpPass: process.env.SMTP_PASS || '',
    smtpFrom: process.env.SMTP_FROM || 'SWASTHYA <noreply@swasthya.local>',
    idleCompressAgeMs: Number(process.env.IDLE_COMPRESS_AGE_MS || 7 * 24 * 60 * 60 * 1000),
    seedSampleData: process.env.SEED_SAMPLE_DATA !== 'false',
    storageQuotaBytes: PATIENT_STORAGE_QUOTA_BYTES,
  };
}

module.exports = {
  ROLES,
  RECORD_TYPES,
  CONSENT_STATUS,
  EMAIL_STATUS,
  PATIENT_STORAGE_QUOTA_BYTES,
  getConfig,
};
