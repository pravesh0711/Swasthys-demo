const express = require('express');
const { ROLES, EMAIL_STATUS } = require('../config');
const { appendAuditLog, verifyAuditChain } = require('../services/audit');
const {
  ensureDefaultTemplates,
  getSafeEmailPreview,
  enqueueEmailJob,
  sendSingleEmailJob,
  processEmailQueue,
} = require('../services/email');
const { expireStaleConsents } = require('../services/consent');
const { sanitizeUser } = require('./auth');

function sanitizeEmailJob(job) {
  const { vars = {}, ...rest } = job;
  const { verificationLink, ...safeVars } = vars;
  return {
    ...rest,
    vars: {
      ...safeVars,
      ...(verificationLink ? { verificationLink: '[REDACTED]' } : {}),
    },
  };
}

function createAdminRouter({ store, config, auth }) {
  const router = express.Router();
  router.use(auth.requireRole(ROLES.ADMIN));

  router.get('/metrics', async (_req, res, next) => {
    try {
      await expireStaleConsents(store);
      const users = (await store.list('users')).filter((u) => !u.deletedAt);
      const profiles = await store.list('patient_profiles');
      const records = await store.list('records');
      const consents = await store.list('consents');
      const emailJobs = await store.list('email_jobs');
      const auditIntegrity = await verifyAuditChain(store);

      return res.json({
        usersTotal: users.length,
        usersByRole: {
          PATIENT: users.filter((u) => u.role === ROLES.PATIENT).length,
          HOSPITAL: users.filter((u) => u.role === ROLES.HOSPITAL).length,
          INSURER: users.filter((u) => u.role === ROLES.INSURER).length,
          ADMIN: users.filter((u) => u.role === ROLES.ADMIN).length,
        },
        profiles: {
          total: profiles.length,
          active: profiles.filter((p) => p.status === 'ACTIVE').length,
          pending: profiles.filter((p) => p.status === 'PENDING').length,
          deleted: profiles.filter((p) => p.status === 'DELETED').length,
        },
        recordsTotal: records.length,
        activeConsents: consents.filter((c) => c.status === 'APPROVED' || c.status === 'NARROWED').length,
        emailTotals: {
          queued: emailJobs.filter((j) => j.status === EMAIL_STATUS.QUEUED).length,
          sent: emailJobs.filter((j) => j.status === EMAIL_STATUS.SENT).length,
          delivered: emailJobs.filter((j) => j.status === EMAIL_STATUS.DELIVERED).length,
          failed: emailJobs.filter((j) => j.status === EMAIL_STATUS.FAILED).length,
          bounced: emailJobs.filter((j) => j.status === EMAIL_STATUS.BOUNCED).length,
          deduped: emailJobs.reduce((sum, j) => sum + Number(j.dedupedCount || 0), 0),
        },
        auditIntegrity,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/pending-profiles', async (_req, res, next) => {
    try {
      const profiles = await store.list('patient_profiles', [['status', '==', 'PENDING']]);
      profiles.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return res.json({ profiles });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/pending-profiles/:id/approve', async (req, res, next) => {
    try {
      const profile = await store.get('patient_profiles', req.params.id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      if (profile.status !== 'PENDING') {
        return res.status(400).json({ error: `Profile is '${profile.status}', not PENDING` });
      }
      const now = new Date().toISOString();
      const updated = {
        ...profile,
        status: 'ACTIVE',
        approvedByAdminId: req.user.id,
        approvedAt: now,
        verificationDisclaimer: 'Approved by SWASTHYA Super Admin for self-claim (not government verified)',
      };
      await store.set('patient_profiles', profile.id, updated);

      if (profile.contactEmail) {
        await enqueueEmailJob(store, {
          userId: null,
          toEmail: profile.contactEmail,
          templateKey: 'profile_approved',
          vars: {
            fullName: profile.fullName,
            healthId: profile.healthId,
            claimLink: `${config.appBaseUrl}/claim`,
          },
          dedupeKey: `profile_approved:${profile.id}`,
        });
        await processEmailQueue({ store, config });
      }

      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.ADMIN,
        action: 'ADMIN_APPROVED_PROFILE',
        patientId: profile.id,
        targetId: profile.healthId,
      });

      return res.json({ profile: updated });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/pending-profiles/:id/reject', async (req, res, next) => {
    try {
      const profile = await store.get('patient_profiles', req.params.id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      if (profile.status !== 'PENDING') {
        return res.status(400).json({ error: `Profile is '${profile.status}', not PENDING` });
      }
      const updated = {
        ...profile,
        status: 'REJECTED',
        rejectedByAdminId: req.user.id,
        rejectedAt: new Date().toISOString(),
      };
      await store.set('patient_profiles', profile.id, updated);
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.ADMIN,
        action: 'ADMIN_REJECTED_PROFILE',
        patientId: profile.id,
        targetId: profile.healthId,
      });
      return res.json({ profile: updated });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/users', async (_req, res, next) => {
    try {
      const users = await store.list('users');
      users.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return res.json({ users: users.map(sanitizeUser) });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/email-logs', async (req, res, next) => {
    try {
      const statusFilter = req.query.status ? String(req.query.status).toLowerCase() : null;
      const all = await store.list('email_jobs');
      const totals = {
        queued: all.filter((j) => j.status === EMAIL_STATUS.QUEUED).length,
        sent: all.filter((j) => j.status === EMAIL_STATUS.SENT).length,
        delivered: all.filter((j) => j.status === EMAIL_STATUS.DELIVERED).length,
        failed: all.filter((j) => j.status === EMAIL_STATUS.FAILED).length,
        bounced: all.filter((j) => j.status === EMAIL_STATUS.BOUNCED).length,
        deduped: all.reduce((sum, j) => sum + Number(j.dedupedCount || 0), 0),
      };
      let logs = all;
      if (statusFilter) logs = logs.filter((j) => j.status === statusFilter);
      logs.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
      return res.json({ totals, logs: logs.map(sanitizeEmailJob) });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/email-logs/:id/retry', async (req, res, next) => {
    try {
      const job = await store.get('email_jobs', req.params.id);
      if (!job) return res.status(404).json({ error: 'Email job not found' });
      const queued = {
        ...job,
        status: EMAIL_STATUS.QUEUED,
        nextRetryAt: new Date().toISOString(),
      };
      await store.set('email_jobs', job.id, queued);
      const updated = await sendSingleEmailJob({ store, config, job: queued });
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.ADMIN,
        action: 'ADMIN_RETRIED_EMAIL_JOB',
        targetId: job.id,
        metadata: { status: updated.status },
      });
      return res.json({ job: sanitizeEmailJob(updated) });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/email-logs/:id/resend', async (req, res, next) => {
    try {
      const orig = await store.get('email_jobs', req.params.id);
      if (!orig) return res.status(404).json({ error: 'Email job not found' });
      const { job } = await enqueueEmailJob(store, {
        userId: orig.userId,
        toEmail: orig.toEmail,
        templateKey: orig.templateKey,
        vars: orig.vars || {},
        dedupeKey: null,
        requiresMailboxVerified: orig.requiresMailboxVerified,
        hasHealthCardPdf: orig.hasHealthCardPdf,
      });
      const processed = await sendSingleEmailJob({ store, config, job });
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.ADMIN,
        action: 'ADMIN_RESENT_EMAIL_JOB',
        targetId: processed.id,
        metadata: { originalJobId: orig.id, status: processed.status },
      });
      return res.json({ job: sanitizeEmailJob(processed) });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/email-templates', async (_req, res, next) => {
    try {
      await ensureDefaultTemplates(store);
      const templates = await store.list('email_templates');
      return res.json({ templates });
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/email-templates/:key', async (req, res, next) => {
    try {
      await ensureDefaultTemplates(store);
      const tpl = await store.get('email_templates', req.params.key);
      if (!tpl) return res.status(404).json({ error: 'Template not found' });
      const enabled = Boolean(req.body && req.body.enabled);
      const updated = { ...tpl, enabled, updatedAt: new Date().toISOString() };
      await store.set('email_templates', tpl.key, updated);
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: ROLES.ADMIN,
        action: 'ADMIN_TOGGLED_EMAIL_TEMPLATE',
        targetId: tpl.key,
        metadata: { enabled },
      });
      return res.json({ template: updated });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/email-preview/:templateKey', async (req, res, next) => {
    try {
      const preview = getSafeEmailPreview(req.params.templateKey);
      if (!preview) return res.status(404).json({ error: 'Template not found' });
      return res.json({ preview });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAdminRouter };
