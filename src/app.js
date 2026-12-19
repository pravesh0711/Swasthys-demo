const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { getConfig } = require('./config');
const { createStore } = require('./db');
const { createBlobStore } = require('./storage');
const { createAuthMiddleware } = require('./middleware/auth');
const { createAuthRouter } = require('./routes/auth');
const { createPatientRouter } = require('./routes/patient');
const { createHospitalRouter } = require('./routes/hospital');
const { createInsurerRouter } = require('./routes/insurer');
const { createAdminRouter } = require('./routes/admin');
const { createInternalRouter } = require('./routes/internal');
const { seedSampleData } = require('./services/seed');

function createApp(customConfig = null) {
  const config = customConfig || getConfig();
  const store = createStore(config);
  const blobStore = createBlobStore(config);
  const auth = createAuthMiddleware(store, config);

  const app = express();
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
        },
      },
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(auth.attachUser);

  app.get('/api/healthz', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'SWASTHYA (Powered by OriginStack.ai)',
      dbMode: config.dbMode,
      blobMode: config.blobMode,
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', createAuthRouter({ store, config, auth }));
  app.use('/api/patient', createPatientRouter({ store, blobStore, config, auth }));
  app.use('/api/hospital', createHospitalRouter({ store, blobStore, config, auth }));
  app.use('/api/insurer', createInsurerRouter({ store, blobStore, config, auth }));
  app.use('/api/admin', createAdminRouter({ store, config, auth }));
  app.use('/api/internal', createInternalRouter({ store, blobStore, config }));

  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API endpoint not found' });
    }
    return res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use((err, _req, res, _next) => {
    const status = err.statusCode || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    res.status(status).json({
      error: status >= 500 && config.isProd ? 'Internal server error' : err.message || 'Unexpected error',
    });
  });

  async function init() {
    await seedSampleData({ store, blobStore, config });
  }

  return { app, init, store, blobStore, config };
}

module.exports = { createApp };
