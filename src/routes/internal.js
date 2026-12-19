const express = require('express');
const { ROLES } = require('../config');
const { expireStaleConsents } = require('../services/consent');
const { compressIdleRecords } = require('../services/compression');
const { processEmailQueue } = require('../services/email');

function createInternalRouter({ store, blobStore, config }) {
  const router = express.Router();

  function requireCronOrAdmin(req, res, next) {
    const headerToken = req.headers['x-cron-token'];
    if (headerToken && headerToken === config.cronToken) return next();
    if (req.user && req.user.role === ROLES.ADMIN) return next();
    return res.status(403).json({ error: 'Cron token or Super Admin authentication required' });
  }

  router.use(requireCronOrAdmin);

  router.post('/cron/expire-consents', async (_req, res, next) => {
    try {
      const expiredCount = await expireStaleConsents(store);
      return res.json({ expiredCount });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/cron/compress-idle', async (req, res, next) => {
    try {
      const force = Boolean(req.body && req.body.force);
      const result = await compressIdleRecords({
        store,
        blobStore,
        idleAgeMs: config.idleCompressAgeMs,
        force,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  router.post('/cron/process-emails', async (_req, res, next) => {
    try {
      const processed = await processEmailQueue({ store, config, includeRetries: true });
      return res.json({ processedCount: processed.length });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createInternalRouter };
