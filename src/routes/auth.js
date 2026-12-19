const express = require('express');
const { ROLES, PATIENT_STORAGE_QUOTA_BYTES } = require('../config');
const {
  randomId,
  hashPassword,
  verifyPassword,
  validateAndHashKycLast4,
  signToken,
  verifyToken,
  sha256Hex,
} = require('../crypto');
const { appendAuditLog } = require('../services/audit');
const { generateUniqueHealthId } = require('../services/healthId');
const { enqueueEmailJob, processEmailQueue } = require('../services/email');
const { getDeviceFingerprint, setSessionCookie, clearSessionCookie } = require('../middleware/auth');

function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash, verificationTokenHash, ...safe } = user;
  return safe;
}

function createAuthRouter({ store, config, auth }) {
  const router = express.Router();

  router.get('/sample-accounts', async (_req, res, next) => {
    try {
      const users = await store.list('users');
      const samples = users
        .filter((u) => u.isSample && !u.deletedAt)
        .map((u) => ({
          role: u.role,
          email: u.email,
          fullName: u.fullName,
          orgName: u.orgName || null,
          healthId: u.healthId || null,
          isSample: true,
        }));
      res.json({ samples });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', async (req, res, next) => {
    try {
      if (!req.user) return res.json({ user: null, profile: null });
      let profile = null;
      if (req.user.patientId) {
        profile = await store.get('patient_profiles', req.user.patientId);
      }
      return res.json({ user: sanitizeUser(req.user), profile });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/register', async (req, res, next) => {
    try {
      const { email, password, fullName, role = ROLES.PATIENT, orgName, kycType = 'AADHAAR', kycLast4 } = req.body || {};
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanName = String(fullName || '').trim();
      const targetRole = String(role || '').toUpperCase();

      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ error: 'Valid email is required' });
      }
      if (!cleanName || cleanName.length < 2) {
        return res.status(400).json({ error: 'Full name is required' });
      }
      if (![ROLES.PATIENT, ROLES.HOSPITAL, ROLES.INSURER].includes(targetRole)) {
        return res.status(400).json({ error: 'Role must be PATIENT, HOSPITAL, or INSURER (no doctor/provider role exists)' });
      }
      if ((targetRole === ROLES.HOSPITAL || targetRole === ROLES.INSURER) && !String(orgName || '').trim()) {
        return res.status(400).json({ error: 'Organization name is required for Hospital and Insurer registration' });
      }

      const existing = await store.list('users', [['email', '==', cleanEmail]]);
      if (existing.some((u) => !u.deletedAt)) {
        return res.status(409).json({ error: 'An account with this email already exists' });
      }

      let passwordHash;
      try {
        passwordHash = hashPassword(password);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      let kycLast4Hash = null;
      if (targetRole === ROLES.PATIENT && kycLast4 !== undefined && String(kycLast4).trim() !== '') {
        kycLast4Hash = validateAndHashKycLast4(kycType, kycLast4, config.kycHashPepper);
      }

      const now = new Date().toISOString();
      const userId = randomId('usr');
      const verifyTokenRaw = signToken(
        { typ: 'verify_mailbox', uid: userId, email: cleanEmail },
        config.sessionSecret,
        24 * 3600
      );

      let patientId = null;
      let healthId = null;
      let profile = null;

      if (targetRole === ROLES.PATIENT) {
        healthId = await generateUniqueHealthId(store);
        patientId = randomId('pat');
        profile = {
          id: patientId,
          healthId,
          userId,
          fullName: cleanName,
          contactEmail: cleanEmail,
          kycType: kycLast4Hash ? String(kycType).toUpperCase() : null,
          kycLast4Hash,
          status: 'ACTIVE',
          storageUsedBytes: 0,
          storageQuotaBytes: PATIENT_STORAGE_QUOTA_BYTES,
          isSample: false,
          createdAt: now,
        };
        await store.set('patient_profiles', patientId, profile);
      }

      const user = {
        id: userId,
        email: cleanEmail,
        passwordHash,
        role: targetRole,
        fullName: cleanName,
        orgName: orgName ? String(orgName).trim() : null,
        patientId,
        healthId,
        mailboxVerified: false,
        verificationTokenHash: sha256Hex(verifyTokenRaw),
        isSample: false,
        createdAt: now,
      };
      await store.set('users', userId, user);

      const verificationLink = `${config.appBaseUrl}/verify-email?token=${encodeURIComponent(verifyTokenRaw)}`;
      await enqueueEmailJob(store, {
        userId,
        toEmail: cleanEmail,
        templateKey: 'mailbox_verification',
        vars: { fullName: cleanName, healthId, role: targetRole, verificationLink },
        dedupeKey: `verify_mailbox:${userId}`,
      });

      if (targetRole === ROLES.PATIENT) {
        await enqueueEmailJob(store, {
          userId,
          toEmail: cleanEmail,
          templateKey: 'patient_welcome_pdf',
          vars: { fullName: cleanName, healthId, role: targetRole },
          dedupeKey: `welcome_pdf:${userId}`,
          requiresMailboxVerified: true,
          hasHealthCardPdf: true,
        });
      } else if (targetRole === ROLES.HOSPITAL) {
        await enqueueEmailJob(store, {
          userId,
          toEmail: cleanEmail,
          templateKey: 'hospital_welcome',
          vars: { fullName: cleanName, role: targetRole },
          dedupeKey: `welcome_hosp:${userId}`,
          requiresMailboxVerified: true,
        });
      } else if (targetRole === ROLES.INSURER) {
        await enqueueEmailJob(store, {
          userId,
          toEmail: cleanEmail,
          templateKey: 'insurer_welcome',
          vars: { fullName: cleanName, role: targetRole },
          dedupeKey: `welcome_ins:${userId}`,
          requiresMailboxVerified: true,
        });
      }

      await processEmailQueue({ store, config });
      await appendAuditLog(store, {
        actorId: userId,
        actorRole: targetRole,
        action: 'USER_REGISTERED',
        patientId,
        targetId: userId,
        metadata: { role: targetRole, healthId },
      });

      setSessionCookie(res, user, config);
      return res.status(201).json({
        user: sanitizeUser(user),
        profile,
        mailboxVerificationRequired: true,
        ...(config.smtpHost ? {} : { verificationTokenForLocalFlow: verifyTokenRaw }),
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/verify-email', async (req, res, next) => {
    try {
      const token = String((req.body && req.body.token) || req.query.token || '').trim();
      if (!token) return res.status(400).json({ error: 'Verification token is required' });
      const payload = verifyToken(token, config.sessionSecret);
      if (!payload || payload.typ !== 'verify_mailbox') {
        return res.status(400).json({ error: 'Invalid or expired verification token' });
      }
      const user = await store.get('users', payload.uid);
      if (!user || user.deletedAt) {
        return res.status(404).json({ error: 'User not found' });
      }
      if (user.verificationTokenHash && user.verificationTokenHash !== sha256Hex(token)) {
        return res.status(400).json({ error: 'Verification token does not match' });
      }

      const updatedUser = {
        ...user,
        mailboxVerified: true,
        mailboxVerifiedAt: new Date().toISOString(),
      };
      await store.set('users', user.id, updatedUser);

      // Process queued welcome + Health Card PDF now that mailbox is verified
      await processEmailQueue({ store, config });
      await appendAuditLog(store, {
        actorId: user.id,
        actorRole: user.role,
        action: 'MAILBOX_VERIFIED',
        patientId: user.patientId || null,
        targetId: user.id,
        metadata: { email: user.email },
      });

      return res.json({ verified: true, user: sanitizeUser(updatedUser) });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      const cleanEmail = String(email || '').trim().toLowerCase();
      const users = await store.list('users', [['email', '==', cleanEmail]]);
      const user = users.find((u) => !u.deletedAt);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ error: 'Invalid email or password' });
      }

      const deviceFp = getDeviceFingerprint(req);
      const deviceId = `${user.id}_${deviceFp}`;
      const existingDevice = await store.get('login_devices', deviceId);
      const now = new Date().toISOString();

      let loginAlertStatus = 'deduped';
      if (!existingDevice) {
        await store.set('login_devices', deviceId, {
          id: deviceId,
          userId: user.id,
          deviceFingerprint: deviceFp,
          userAgent: String(req.headers['user-agent'] || 'Web Browser').slice(0, 180),
          firstSeenAt: now,
          lastSeenAt: now,
          alertCount: 1,
        });
        await enqueueEmailJob(store, {
          userId: user.id,
          toEmail: user.email,
          templateKey: 'login_alert',
          vars: {
            fullName: user.fullName,
            deviceLabel: String(req.headers['user-agent'] || 'Web Browser').slice(0, 80),
          },
          dedupeKey: `login_alert:${user.id}:${deviceFp}`,
        });
        await processEmailQueue({ store, config });
        loginAlertStatus = 'sent';
      } else {
        await store.set('login_devices', deviceId, {
          ...existingDevice,
          lastSeenAt: now,
          dedupedLogins: Number(existingDevice.dedupedLogins || 0) + 1,
        });
      }

      await appendAuditLog(store, {
        actorId: user.id,
        actorRole: user.role,
        action: 'USER_LOGIN',
        patientId: user.patientId || null,
        targetId: user.id,
        metadata: { deviceFingerprint: deviceFp, loginAlertStatus },
      });

      setSessionCookie(res, user, config);
      let profile = null;
      if (user.patientId) profile = await store.get('patient_profiles', user.patientId);
      return res.json({ user: sanitizeUser(user), profile, loginAlertStatus });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/logout', auth.requireAuth, async (req, res, next) => {
    try {
      await appendAuditLog(store, {
        actorId: req.user.id,
        actorRole: req.user.role,
        action: 'USER_LOGOUT',
        patientId: req.user.patientId || null,
        targetId: req.user.id,
      });
      clearSessionCookie(res);
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/claim', async (req, res, next) => {
    try {
      const { healthId, kycType, kycLast4, email, password, fullName } = req.body || {};
      const cleanHealthId = String(healthId || '').trim().toUpperCase();
      const cleanEmail = String(email || '').trim().toLowerCase();

      if (!/^SW-[A-Z0-9]{4}$/.test(cleanHealthId)) {
        return res.status(400).json({ error: 'Valid Health ID in SW-XXXX format is required' });
      }
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ error: 'Valid email is required to claim profile' });
      }

      const profiles = await store.list('patient_profiles', [['healthId', '==', cleanHealthId]]);
      const profile = profiles[0];
      if (!profile) {
        return res.status(404).json({ error: 'Health ID not found' });
      }
      if (profile.status === 'PENDING') {
        return res.status(403).json({ error: 'Profile is Pending Super Admin approval and cannot be claimed yet' });
      }
      if (profile.status !== 'ACTIVE') {
        return res.status(403).json({ error: `Profile status '${profile.status}' cannot be claimed` });
      }
      if (profile.userId) {
        return res.status(409).json({ error: 'This Health ID profile has already been claimed' });
      }

      const providedHash = validateAndHashKycLast4(kycType, kycLast4, config.kycHashPepper);
      if (providedHash !== profile.kycLast4Hash || String(kycType).toUpperCase() !== profile.kycType) {
        return res.status(403).json({ error: 'Last 4 digits do not match the hospital desk record' });
      }

      const existingEmailUsers = await store.list('users', [['email', '==', cleanEmail]]);
      if (existingEmailUsers.some((u) => !u.deletedAt)) {
        return res.status(409).json({ error: 'An account with this email already exists' });
      }

      let passwordHash;
      try {
        passwordHash = hashPassword(password);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      const now = new Date().toISOString();
      const userId = randomId('usr');
      const verifyTokenRaw = signToken(
        { typ: 'verify_mailbox', uid: userId, email: cleanEmail },
        config.sessionSecret,
        24 * 3600
      );

      const finalName = String(fullName || profile.fullName || 'Patient').trim();
      const user = {
        id: userId,
        email: cleanEmail,
        passwordHash,
        role: ROLES.PATIENT,
        fullName: finalName,
        patientId: profile.id,
        healthId: profile.healthId,
        mailboxVerified: false,
        verificationTokenHash: sha256Hex(verifyTokenRaw),
        isSample: false,
        createdAt: now,
      };
      await store.set('users', userId, user);

      const updatedProfile = {
        ...profile,
        userId,
        fullName: finalName,
        contactEmail: cleanEmail,
        claimedAt: now,
      };
      await store.set('patient_profiles', profile.id, updatedProfile);

      const verificationLink = `${config.appBaseUrl}/verify-email?token=${encodeURIComponent(verifyTokenRaw)}`;
      await enqueueEmailJob(store, {
        userId,
        toEmail: cleanEmail,
        templateKey: 'mailbox_verification',
        vars: { fullName: finalName, healthId: profile.healthId, role: ROLES.PATIENT, verificationLink },
        dedupeKey: `verify_mailbox:${userId}`,
      });
      await enqueueEmailJob(store, {
        userId,
        toEmail: cleanEmail,
        templateKey: 'patient_welcome_pdf',
        vars: { fullName: finalName, healthId: profile.healthId, role: ROLES.PATIENT },
        dedupeKey: `welcome_pdf:${userId}`,
        requiresMailboxVerified: true,
        hasHealthCardPdf: true,
      });
      await processEmailQueue({ store, config });

      await appendAuditLog(store, {
        actorId: userId,
        actorRole: ROLES.PATIENT,
        action: 'PROFILE_CLAIMED',
        patientId: profile.id,
        targetId: profile.healthId,
        metadata: { healthId: profile.healthId },
      });

      setSessionCookie(res, user, config);
      return res.status(201).json({
        user: sanitizeUser(user),
        profile: updatedProfile,
        mailboxVerificationRequired: true,
        ...(config.smtpHost ? {} : { verificationTokenForLocalFlow: verifyTokenRaw }),
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAuthRouter, sanitizeUser };
