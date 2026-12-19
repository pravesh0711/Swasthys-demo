const { createApp } = require('./app');

async function start() {
  const { app, init, config } = createApp();
  await init();
  app.listen(config.port, () => {
    console.log(
      JSON.stringify({
        severity: 'INFO',
        message: `SWASTHYA server listening on port ${config.port}`,
        dbMode: config.dbMode,
        blobMode: config.blobMode,
      })
    );
  });
}

start().catch((err) => {
  console.error(JSON.stringify({ severity: 'ERROR', message: err.message, stack: err.stack }));
  process.exit(1);
});
