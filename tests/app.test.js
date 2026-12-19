const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { getConfig } = require('../src/config');
const { SAMPLE_PASSWORD } = require('../src/services/seed');
const { verifyAuditChain } = require('../src/services/audit');

function createCookieClient(baseUrl) {
  let cookieHeader = '';
  return async function req(pathname, options = {}) {
    const headers = {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(`${baseUrl}${pathname}`, {
      ...options,
      headers,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      cookieHeader = setCookie.split(';')[0];
    }
    const ct = res.headers.get('content-type') || '';
    let body;
    if (ct.includes('application/json')) {
      body = await res.json();
    } else if (ct.includes('application/pdf') || ct.includes('octet-stream')) {
      body = Buffer.from(await res.arrayBuffer());
    } else {
      body = await res.text();
    }
    return { status: res.status, headers: res.headers, body };
  };
}

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swasthya-test-'));
  const cfg = {
    ...getConfig(),
    port: 0,
    localDataDir: tmpDir,
    dbMode: 'local',
    blobMode: 'local',
    seedSampleData: true,
  };
  const instance = createApp(cfg);
  await instance.init();
  const server = await new Promise((resolve) => {
    const s = instance.app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    ...instance,
    baseUrl,
    cleanup: () =>
      new Promise((resolve) => {
        server.close(() => {
          fs.rmSync(tmpDir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

test('Brand, green-and-white theme (zero blue), honesty badges, and role restrictions', async () => {
  const srv = await startTestServer();
  try {
    const client = createCookieClient(srv.baseUrl);
    const health = await client('/api/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');

    const html = await client('/');
    assert.equal(html.status, 200);
    assert.match(html.body, /SWASTHYA/);
    assert.match(html.body, /OriginStack\.ai/);
    assert.match(html.body, /Planned/);

    const css = await client('/styles.css');
    assert.equal(css.status, 200);
    // Ensure no blue color declarations exist in CSS
    assert.equal(/\bblue\b|#0000ff|#007bff|#2563eb|#3b82f6|#1d4ed8/i.test(css.body), false);

    // Reject invented DOCTOR role
    const badRole = await client('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'doc@example.com',
        password: 'Password@123',
        fullName: 'Dr Fake',
        role: 'DOCTOR',
      }),
    });
    assert.equal(badRole.status, 400);
    assert.match(badRole.body.error, /no doctor\/provider role/i);
  } finally {
    await srv.cleanup();
  }
});

test('Registration gates Health Card PDF email until mailbox verification, plus QR & PDF generation', async () => {
  const srv = await startTestServer();
  try {
    const patient = createCookieClient(srv.baseUrl);
    const admin = createCookieClient(srv.baseUrl);

    const reg = await patient('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'meera.patient@example.com',
        password: 'StrongPass@123',
        fullName: 'Meera Nair',
        role: 'PATIENT',
        kycType: 'AADHAAR',
        kycLast4: '7788',
      }),
    });
    assert.equal(reg.status, 201);
    assert.match(reg.body.profile.healthId, /^SW-[A-Z0-9]{4}$/);
    assert.equal(reg.body.user.mailboxVerified, false);
    assert.ok(reg.body.verificationTokenForLocalFlow);

    // Admin logs in and checks email queue: verification delivered, PDF email still QUEUED (not mailed yet!)
    const admLogin = await admin('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    assert.equal(admLogin.status, 200);

    const logsBefore = await admin('/api/admin/email-logs');
    const meeraJobsBefore = logsBefore.body.logs.filter((j) => j.toEmail === 'meera.patient@example.com');
    const verifyJob = meeraJobsBefore.find((j) => j.templateKey === 'mailbox_verification');
    const pdfJobBefore = meeraJobsBefore.find((j) => j.templateKey === 'patient_welcome_pdf');
    assert.equal(verifyJob.status, 'delivered');
    assert.equal(pdfJobBefore.status, 'queued');

    // Verify mailbox -> PDF welcome email is immediately delivered
    const verifyRes = await patient('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token: reg.body.verificationTokenForLocalFlow }),
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.verified, true);

    const logsAfter = await admin('/api/admin/email-logs');
    const pdfJobAfter = logsAfter.body.logs.find(
      (j) => j.toEmail === 'meera.patient@example.com' && j.templateKey === 'patient_welcome_pdf'
    );
    assert.equal(pdfJobAfter.status, 'delivered');
    assert.equal(pdfJobAfter.hasHealthCardPdf, true);

    // QR and PDF endpoint work
    const prof = await patient('/api/patient/profile');
    assert.equal(prof.status, 200);
    assert.ok(prof.body.qr.dataUrl.startsWith('data:image/png;base64,'));

    const pdf = await patient('/api/patient/card.pdf');
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.subarray(0, 5).toString('utf8'), '%PDF-');
  } finally {
    await srv.cleanup();
  }
});

test('Zero-trust consent: hospital own uploads, insurer narrow & immediate revoke, and auto-expiry', async () => {
  const srv = await startTestServer();
  try {
    const patient = createCookieClient(srv.baseUrl);
    const hospitalA = createCookieClient(srv.baseUrl);
    const hospitalB = createCookieClient(srv.baseUrl);
    const insurer = createCookieClient(srv.baseUrl);

    await patient('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'patient.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    await hospitalA('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'hospital.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    await insurer('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'insurer.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });

    // Register a second Hospital B
    const regB = await hospitalB('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'hosp.b@example.com',
        password: 'StrongPass@123',
        fullName: 'Desk B',
        role: 'HOSPITAL',
        orgName: 'City Clinic',
      }),
    });
    assert.equal(regB.status, 201);

    // Hospital A sees ONLY its own upload on SW-4821, NOT patient's Blood Panel
    const searchA = await hospitalA('/api/hospital/patients/search?healthId=SW-4821');
    assert.equal(searchA.status, 200);
    assert.equal(searchA.body.visibleRecords.length, 1);
    assert.equal(searchA.body.visibleRecords[0].id, 'rec_sample_discharge');

    // Hospital B sees ZERO records on SW-4821
    const searchB = await hospitalB('/api/hospital/patients/search?healthId=SW-4821');
    assert.equal(searchB.status, 200);
    assert.equal(searchB.body.visibleRecords.length, 0);

    // Hospital B cannot download Hospital A's record without consent
    const dlDeniedB = await hospitalB('/api/hospital/records/rec_sample_discharge/download');
    assert.equal(dlDeniedB.status, 403);

    // Insurer sees ZERO records before patient approval
    const insBefore = await insurer('/api/insurer/records');
    assert.equal(insBefore.status, 200);
    assert.equal(insBefore.body.records.length, 0);
    const insDlDenied = await insurer('/api/insurer/records/rec_sample_lab/download');
    assert.equal(insDlDenied.status, 403);

    // Patient NARROWS the pending insurer consent to LAB_REPORT only
    const narrowRes = await patient('/api/patient/consents/con_sample_insurer', {
      method: 'PATCH',
      body: JSON.stringify({
        action: 'NARROW',
        allowedRecordTypes: ['LAB_REPORT'],
        durationHours: 24,
      }),
    });
    assert.equal(narrowRes.status, 200);
    assert.equal(narrowRes.body.consent.status, 'NARROWED');

    // Insurer now sees ONLY rec_sample_lab, NOT rec_sample_discharge
    const insNarrowed = await insurer('/api/insurer/records');
    assert.equal(insNarrowed.body.records.length, 1);
    assert.equal(insNarrowed.body.records[0].id, 'rec_sample_lab');
    const insDlAllowed = await insurer('/api/insurer/records/rec_sample_lab/download');
    assert.equal(insDlAllowed.status, 200);
    const insDlBlockedDischarge = await insurer('/api/insurer/records/rec_sample_discharge/download');
    assert.equal(insDlBlockedDischarge.status, 403);

    // Patient REVOKES -> insurer access cut IMMEDIATELY
    const revokeRes = await patient('/api/patient/consents/con_sample_insurer', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'REVOKE' }),
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.body.consent.status, 'REVOKED');

    const insAfterRevoke = await insurer('/api/insurer/records');
    assert.equal(insAfterRevoke.body.records.length, 0);
    const insDlAfterRevoke = await insurer('/api/insurer/records/rec_sample_lab/download');
    assert.equal(insDlAfterRevoke.status, 403);

    // Auto-expiry test: re-approve then force past expiry
    await patient('/api/patient/consents/con_sample_insurer', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'APPROVE', durationHours: 1 }),
    });
    const storedCon = await srv.store.get('consents', 'con_sample_insurer');
    await srv.store.set('consents', 'con_sample_insurer', {
      ...storedCon,
      expiresAt: new Date(Date.now() - 60000).toISOString(),
    });
    const insAfterExpiry = await insurer('/api/insurer/records');
    assert.equal(insAfterExpiry.body.records.length, 0);
    const expiredCon = await srv.store.get('consents', 'con_sample_insurer');
    assert.equal(expiredCon.status, 'EXPIRED');
  } finally {
    await srv.cleanup();
  }
});

test('Hospital desk Pending profile (last 4 hashed only), Admin approval, and /claim flow', async () => {
  const srv = await startTestServer();
  try {
    const hospital = createCookieClient(srv.baseUrl);
    const admin = createCookieClient(srv.baseUrl);
    const claimant = createCookieClient(srv.baseUrl);

    await hospital('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'hospital.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });

    // Reject full 12-digit Aadhaar
    const fullAadhaar = await hospital('/api/hospital/patients', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Full Id Rejected',
        kycType: 'AADHAAR',
        kycLast4: '123456789012',
      }),
    });
    assert.equal(fullAadhaar.status, 400);

    // Create valid Pending desk profile with last 4 digits only
    const created = await hospital('/api/hospital/patients', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Ramesh Kulkarni',
        contactEmail: 'ramesh.kulkarni@example.com',
        kycType: 'AADHAAR',
        kycLast4: '5678',
      }),
    });
    assert.equal(created.status, 201);
    const hid = created.body.profile.healthId;
    assert.equal(created.body.profile.status, 'PENDING');
    assert.match(created.body.profile.verificationDisclaimer, /not government verified/i);

    // Cannot claim while PENDING
    const earlyClaim = await claimant('/api/auth/claim', {
      method: 'POST',
      body: JSON.stringify({
        healthId: hid,
        kycType: 'AADHAAR',
        kycLast4: '5678',
        email: 'ramesh.kulkarni@example.com',
        password: 'MyClaimPassword@1',
      }),
    });
    assert.equal(earlyClaim.status, 403);

    // Super Admin approves profile
    await admin('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    const approve = await admin(`/api/admin/pending-profiles/${created.body.profile.id}/approve`, {
      method: 'POST',
    });
    assert.equal(approve.status, 200);
    assert.equal(approve.body.profile.status, 'ACTIVE');

    // Wrong last 4 rejected
    const wrongLast4 = await claimant('/api/auth/claim', {
      method: 'POST',
      body: JSON.stringify({
        healthId: hid,
        kycType: 'AADHAAR',
        kycLast4: '0000',
        email: 'ramesh.kulkarni@example.com',
        password: 'MyClaimPassword@1',
      }),
    });
    assert.equal(wrongLast4.status, 403);

    // Valid /claim succeeds
    const claimOk = await claimant('/api/auth/claim', {
      method: 'POST',
      body: JSON.stringify({
        healthId: hid,
        kycType: 'AADHAAR',
        kycLast4: '5678',
        email: 'ramesh.kulkarni@example.com',
        password: 'MyClaimPassword@1',
      }),
    });
    assert.equal(claimOk.status, 201);
    assert.equal(claimOk.body.user.role, 'PATIENT');
    assert.equal(claimOk.body.profile.healthId, hid);
  } finally {
    await srv.cleanup();
  }
});

test('Login alert per-device dedupe, admin email controls, safe preview redaction, & audit hash chain', async () => {
  const srv = await startTestServer();
  try {
    const devA1 = createCookieClient(srv.baseUrl);
    const devA2 = createCookieClient(srv.baseUrl);
    const devB = createCookieClient(srv.baseUrl);
    const admin = createCookieClient(srv.baseUrl);

    const l1 = await devA1('/api/auth/login', {
      method: 'POST',
      headers: { 'x-device-id': 'laptop-chrome-1', 'user-agent': 'Chrome/120' },
      body: JSON.stringify({ email: 'patient.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    assert.equal(l1.body.loginAlertStatus, 'sent');

    // Same device second login -> deduped
    const l2 = await devA2('/api/auth/login', {
      method: 'POST',
      headers: { 'x-device-id': 'laptop-chrome-1', 'user-agent': 'Chrome/120' },
      body: JSON.stringify({ email: 'patient.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    assert.equal(l2.body.loginAlertStatus, 'deduped');

    // Different device -> sent
    const l3 = await devB('/api/auth/login', {
      method: 'POST',
      headers: { 'x-device-id': 'phone-safari-2', 'user-agent': 'Safari/17' },
      body: JSON.stringify({ email: 'patient.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    assert.equal(l3.body.loginAlertStatus, 'sent');

    // Trigger bounced & failed email jobs
    await createCookieClient(srv.baseUrl)('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'user+bounce@example.com',
        password: 'StrongPass@123',
        fullName: 'Bounce User',
        role: 'PATIENT',
      }),
    });
    await createCookieClient(srv.baseUrl)('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'user+fail@example.com',
        password: 'StrongPass@123',
        fullName: 'Fail User',
        role: 'PATIENT',
      }),
    });

    await admin('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin.sample@swasthya.org', password: SAMPLE_PASSWORD }),
    });
    const logs = await admin('/api/admin/email-logs');
    assert.ok(logs.body.totals.bounced >= 1);
    assert.ok(logs.body.totals.failed >= 1);
    assert.ok(logs.body.totals.delivered >= 1);

    // Safe preview must NEVER contain real verification links
    const prev = await admin('/api/admin/email-preview/mailbox_verification');
    assert.equal(prev.status, 200);
    assert.equal(prev.body.preview.containsRealVerificationLinks, false);
    assert.match(prev.body.preview.text, /VERIFICATION_LINK_REDACTED_IN_PREVIEW/);

    // Toggle template off
    const toggle = await admin('/api/admin/email-templates/consent_notification', {
      method: 'PATCH',
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(toggle.status, 200);
    assert.equal(toggle.body.template.enabled, false);

    // Retry a failed job & resend a delivered job
    const failJob = logs.body.logs.find((j) => j.toEmail === 'user+fail@example.com' && j.status === 'failed');
    assert.ok(failJob);
    const retryRes = await admin(`/api/admin/email-logs/${failJob.id}/retry`, { method: 'POST' });
    assert.equal(retryRes.status, 200);
    const resendRes = await admin(`/api/admin/email-logs/${failJob.id}/resend`, { method: 'POST' });
    assert.equal(resendRes.status, 200);
    assert.ok(resendRes.body.job.id !== failJob.id);

    // Audit hash chain intact
    const chainOk = await verifyAuditChain(srv.store);
    assert.equal(chainOk.valid, true);

    // Audit hash chain tamper detection
    const allAudit = await srv.store.list('audit_logs');
    const firstAudit = allAudit.sort((a, b) => a.seq - b.seq)[0];
    await srv.store.set('audit_logs', firstAudit.id, { ...firstAudit, action: 'TAMPERED_ACTION' });
    const chainTampered = await verifyAuditChain(srv.store);
    assert.equal(chainTampered.valid, false);
    assert.equal(chainTampered.brokenAtSeq, firstAudit.seq);
  } finally {
    await srv.cleanup();
  }
});

test('Lossless idle compression, self-service data export, and account deletion', async () => {
  const srv = await startTestServer();
  try {
    const patient = createCookieClient(srv.baseUrl);
    const reg = await patient('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'storage.patient@example.com',
        password: 'StrongPass@123',
        fullName: 'Storage Patient',
        role: 'PATIENT',
      }),
    });
    assert.equal(reg.status, 201);

    const repetitiveText = 'PATIENT LAB LINE: HEMOGLOBIN 14.0 g/dL NORMAL.\n'.repeat(80);
    const fd = new FormData();
    fd.append('title', 'Compressible Lab Report');
    fd.append('recordType', 'LAB_REPORT');
    fd.append('file', new Blob([repetitiveText], { type: 'text/plain' }), 'lab.txt');

    const up = await patient('/api/patient/records', {
      method: 'POST',
      body: fd,
    });
    assert.equal(up.status, 201);
    const recId = up.body.record.id;

    // Run lossless compression
    const comp = await patient('/api/patient/storage/compress', {
      method: 'POST',
      body: JSON.stringify({ force: true }),
    });
    assert.equal(comp.status, 200);
    assert.equal(comp.body.compressedCount, 1);
    assert.ok(comp.body.bytesSaved > 0);

    // Download returns exact original bytes after lossless decompression
    const dl = await patient(`/api/patient/records/${recId}/download`);
    assert.equal(dl.status, 200);
    assert.equal(dl.body, repetitiveText);

    // Data export
    const exp = await patient('/api/patient/export');
    assert.equal(exp.status, 200);
    const parsedExp = typeof exp.body === 'string' ? JSON.parse(exp.body) : exp.body;
    assert.equal(parsedExp.records.length, 1);
    assert.ok(parsedExp.records[0].contentBase64);

    // Delete account requires confirmation
    const badDel = await patient('/api/patient/account', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: 'NOPE' }),
    });
    assert.equal(badDel.status, 400);

    const okDel = await patient('/api/patient/account', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: 'DELETE' }),
    });
    assert.equal(okDel.status, 200);
    assert.equal(okDel.body.deleted, true);

    // Cannot log back in after account deletion
    const relogin = await patient('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'storage.patient@example.com', password: 'StrongPass@123' }),
    });
    assert.equal(relogin.status, 401);
  } finally {
    await srv.cleanup();
  }
});
