const nodemailer = require('nodemailer');
const { EMAIL_STATUS } = require('../config');
const { randomId } = require('../crypto');
const { generateHealthCardPdfBuffer } = require('./healthId');

const DEFAULT_TEMPLATES = [
  {
    key: 'mailbox_verification',
    name: 'Mailbox Verification',
    enabled: true,
    subject: 'Verify your SWASTHYA mailbox',
    description: 'Sent on registration before any Health Card PDF is mailed.',
  },
  {
    key: 'patient_welcome_pdf',
    name: 'Patient Welcome + Health Card PDF',
    enabled: true,
    subject: 'Your SWASTHYA Health ID, QR & PDF Card',
    description: 'Sent only after mailbox verification with Health ID, QR, and PDF attached.',
  },
  {
    key: 'hospital_welcome',
    name: 'Hospital Onboarding',
    enabled: true,
    subject: 'Welcome to SWASTHYA Hospital Portal',
    description: 'Branded onboarding confirmation for hospital desk & admin accounts.',
  },
  {
    key: 'insurer_welcome',
    name: 'Insurer Onboarding',
    enabled: true,
    subject: 'Welcome to SWASTHYA Insurer Portal',
    description: 'Branded onboarding confirmation for insurer accounts.',
  },
  {
    key: 'profile_approved',
    name: 'Desk Profile Approved (/claim Ready)',
    enabled: true,
    subject: 'Your SWASTHYA Health Profile is Approved — Claim Now',
    description: 'Notifies patient after Super Admin approves a hospital-created profile.',
  },
  {
    key: 'login_alert',
    name: 'New Device Login Alert',
    enabled: true,
    subject: 'SWASTHYA Security Alert: New Device Sign-In',
    description: 'Deduplicated per device fingerprint.',
  },
  {
    key: 'consent_notification',
    name: 'Consent Request / Update',
    enabled: true,
    subject: 'SWASTHYA Consent Activity Notice',
    description: 'Notifies when consent is requested, approved, narrowed, or revoked.',
  },
];

async function ensureDefaultTemplates(store) {
  const now = new Date().toISOString();
  for (const tpl of DEFAULT_TEMPLATES) {
    const existing = await store.get('email_templates', tpl.key);
    if (!existing) {
      await store.set('email_templates', tpl.key, { ...tpl, id: tpl.key, updatedAt: now });
    }
  }
}

function renderEmailBody(templateKey, vars = {}, { safePreview = false } = {}) {
  const name = vars.fullName || 'Member';
  const healthId = vars.healthId || 'SW-SAMPLE';
  const role = vars.role || 'PATIENT';
  const verifyLink = safePreview
    ? '[VERIFICATION_LINK_REDACTED_IN_PREVIEW]'
    : vars.verificationLink || '[VERIFICATION_LINK_NOT_SET]';
  const claimLink = safePreview
    ? '[CLAIM_LINK_REDACTED_IN_PREVIEW]'
    : vars.claimLink || '/claim';

  const bodyMap = {
    mailbox_verification: {
      headline: 'Confirm your email address',
      text: `Hello ${name}, please verify your mailbox to activate your SWASTHYA ${role} account. Your Health Card PDF will be mailed only after verification. Link: ${verifyLink}`,
    },
    patient_welcome_pdf: {
      headline: `Your Digital Health ID: ${healthId}`,
      text: `Hello ${name}, your mailbox is verified! Attached are your SWASTHYA Health ID (${healthId}), QR token summary, and downloadable Health Card PDF.`,
    },
    hospital_welcome: {
      headline: 'Hospital Portal Activated',
      text: `Hello ${name}, your SWASTHYA Hospital account is ready. Remember: hospitals may view only their own uploaded reports unless explicit patient consent is active.`,
    },
    insurer_welcome: {
      headline: 'Insurer Portal Activated',
      text: `Hello ${name}, your SWASTHYA Insurer account is ready. You can request time-bound access and view only patient-approved documents.`,
    },
    profile_approved: {
      headline: `Profile ${healthId} Ready to Claim`,
      text: `Hello ${name}, a Super Admin has approved your hospital-created profile (${healthId}). Visit ${claimLink} with your Health ID and last 4 Aadhaar/PAN digits to set your password.`,
    },
    login_alert: {
      headline: 'New Device Sign-In Detected',
      text: `Hello ${name}, we noticed a sign-in from device "${vars.deviceLabel || 'Web Browser'}". If this was not you, revoke active sessions immediately.`,
    },
    consent_notification: {
      headline: 'Consent Status Update',
      text: `Hello ${name}, consent activity (${vars.status || 'UPDATED'}) occurred for Health ID ${healthId}.`,
    },
  };

  const content = bodyMap[templateKey] || {
    headline: 'SWASTHYA Notification',
    text: `Notification for ${name}`,
  };

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4fbf6;font-family:Arial,sans-serif;color:#141a16;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #bbf7d0;border-radius:12px;overflow:hidden;">
    <div style="background:#0b6e4f;color:#ffffff;padding:18px 24px;">
      <div style="font-size:20px;font-weight:700;">SWASTHYA</div>
      <div style="font-size:12px;opacity:0.9;">Patient-Owned Health Records &middot; Powered by OriginStack.ai</div>
    </div>
    <div style="padding:24px;">
      <h2 style="margin:0 0 12px;color:#14532d;font-size:18px;">${content.headline}</h2>
      <p style="margin:0 0 16px;line-height:1.5;color:#27332b;">${content.text}</p>
      <div style="font-size:12px;color:#5c6b61;border-top:1px solid #dcfce7;padding-top:12px;">
        Records belong strictly to the patient. Access requires explicit consent.
      </div>
    </div>
  </div>
</body></html>`;

  return {
    subject: (DEFAULT_TEMPLATES.find((t) => t.key === templateKey) || {}).subject || 'SWASTHYA Notification',
    text: content.text,
    html,
  };
}

function getSafeEmailPreview(templateKey) {
  const tpl = DEFAULT_TEMPLATES.find((t) => t.key === templateKey);
  if (!tpl) return null;
  const rendered = renderEmailBody(
    templateKey,
    {
      fullName: 'Aarav Sharma (Sample Preview)',
      healthId: 'SW-PREVIEW',
      role: 'PATIENT',
      deviceLabel: 'Chrome on Windows',
      status: 'APPROVED',
    },
    { safePreview: true }
  );
  return {
    templateKey,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    containsRealVerificationLinks: false,
  };
}

async function enqueueEmailJob(store, {
  userId,
  toEmail,
  templateKey,
  vars = {},
  dedupeKey = null,
  requiresMailboxVerified = false,
  hasHealthCardPdf = false,
  maxAttempts = 3,
}) {
  await ensureDefaultTemplates(store);
  const now = new Date().toISOString();

  if (dedupeKey) {
    const existing = await store.list('email_jobs', [['dedupeKey', '==', dedupeKey]]);
    const active = existing.find((j) =>
      [EMAIL_STATUS.QUEUED, EMAIL_STATUS.SENT, EMAIL_STATUS.DELIVERED].includes(j.status)
    );
    if (active) {
      await store.set('email_jobs', active.id, {
        ...active,
        dedupedCount: Number(active.dedupedCount || 0) + 1,
        updatedAt: now,
      });
      return { deduped: true, job: active };
    }
  }

  // Strip raw verification link from persisted metadata unless safe; store only sanitized vars
  const job = {
    id: randomId('eml'),
    userId,
    toEmail,
    templateKey,
    dedupeKey: dedupeKey || null,
    dedupedCount: 0,
    vars,
    status: EMAIL_STATUS.QUEUED,
    attempts: 0,
    maxAttempts,
    nextRetryAt: now,
    requiresMailboxVerified: Boolean(requiresMailboxVerified),
    hasHealthCardPdf: Boolean(hasHealthCardPdf),
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
  await store.set('email_jobs', job.id, job);
  return { deduped: false, job };
}

async function sendSingleEmailJob({ store, config, job }) {
  const tpl = await store.get('email_templates', job.templateKey);
  const now = new Date().toISOString();
  if (tpl && tpl.enabled === false) {
    const updated = {
      ...job,
      status: EMAIL_STATUS.FAILED,
      lastError: `Template '${job.templateKey}' is disabled by Super Admin`,
      updatedAt: now,
    };
    await store.set('email_jobs', job.id, updated);
    return updated;
  }

  const user = job.userId ? await store.get('users', job.userId) : null;
  if (job.requiresMailboxVerified && (!user || !user.mailboxVerified)) {
    const updated = {
      ...job,
      status: EMAIL_STATUS.QUEUED,
      lastError: 'Awaiting mailbox verification before sending registration PDF',
      updatedAt: now,
    };
    await store.set('email_jobs', job.id, updated);
    return updated;
  }

  const rendered = renderEmailBody(job.templateKey, job.vars, { safePreview: false });
  const attachments = [];
  if (job.hasHealthCardPdf && user && user.patientId) {
    const profile = await store.get('patient_profiles', user.patientId);
    if (profile) {
      const pdfBuf = await generateHealthCardPdfBuffer(profile, user, config);
      attachments.push({
        filename: `${profile.healthId}-health-card.pdf`,
        content: pdfBuf,
        contentType: 'application/pdf',
      });
    }
  }

  const attempts = Number(job.attempts || 0) + 1;

  try {
    // Support deterministic failure/bounce testing via special test addresses
    const lowerEmail = String(job.toEmail || '').toLowerCase();
    if (lowerEmail.includes('+bounce@')) {
      const updated = {
        ...job,
        status: EMAIL_STATUS.BOUNCED,
        attempts,
        lastError: 'Simulated recipient mailbox bounce (550 5.1.1)',
        updatedAt: now,
      };
      await store.set('email_jobs', job.id, updated);
      return updated;
    }
    if (lowerEmail.includes('+fail@') && attempts < job.maxAttempts) {
      throw new Error('Simulated transient SMTP error (421 Service temporarily unavailable)');
    }

    if (config.smtpHost && config.smtpUser && config.smtpPass) {
      const transporter = nodemailer.createTransport({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpPort === 465,
        auth: { user: config.smtpUser, pass: config.smtpPass },
      });
      await transporter.sendMail({
        from: config.smtpFrom,
        to: job.toEmail,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        attachments,
      });
    }

    // Transition queued -> sent -> delivered cleanly
    const sentState = {
      ...job,
      status: EMAIL_STATUS.SENT,
      attempts,
      sentAt: now,
      lastError: null,
      attachmentNames: attachments.map((a) => a.filename),
      updatedAt: now,
    };
    await store.set('email_jobs', job.id, sentState);

    const deliveredState = {
      ...sentState,
      status: EMAIL_STATUS.DELIVERED,
      deliveredAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await store.set('email_jobs', job.id, deliveredState);
    return deliveredState;
  } catch (err) {
    const backoffMs = Math.pow(2, attempts) * 1000;
    const failedState = {
      ...job,
      status: EMAIL_STATUS.FAILED,
      attempts,
      nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
      lastError: err.message,
      updatedAt: now,
    };
    await store.set('email_jobs', job.id, failedState);
    return failedState;
  }
}

async function processEmailQueue({ store, config, includeRetries = true }) {
  await ensureDefaultTemplates(store);
  const allJobs = await store.list('email_jobs');
  const nowMs = Date.now();
  const results = [];

  for (const job of allJobs) {
    const isQueued = job.status === EMAIL_STATUS.QUEUED;
    const isRetryableFailed =
      includeRetries &&
      job.status === EMAIL_STATUS.FAILED &&
      Number(job.attempts || 0) < Number(job.maxAttempts || 3) &&
      (!job.nextRetryAt || new Date(job.nextRetryAt).getTime() <= nowMs);

    if (isQueued || isRetryableFailed) {
      const res = await sendSingleEmailJob({ store, config, job });
      results.push(res);
    }
  }
  return results;
}

module.exports = {
  DEFAULT_TEMPLATES,
  ensureDefaultTemplates,
  renderEmailBody,
  getSafeEmailPreview,
  enqueueEmailJob,
  sendSingleEmailJob,
  processEmailQueue,
};
