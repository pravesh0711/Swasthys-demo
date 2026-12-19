const { LocalBlobStore } = require('./localBlobStore');
const { GcsBlobStore } = require('./gcsBlobStore');

function createBlobStore(config) {
  if (config.blobMode === 'gcs') {
    return new GcsBlobStore(config.gcpProjectId, config.gcsBucket);
  }
  return new LocalBlobStore(config.localDataDir);
}

module.exports = { createBlobStore };
