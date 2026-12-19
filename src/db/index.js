const { LocalStore } = require('./localStore');
const { FirestoreStore } = require('./firestoreStore');

function createStore(config) {
  if (config.dbMode === 'firestore') {
    return new FirestoreStore(config.gcpProjectId);
  }
  return new LocalStore(config.localDataDir);
}

module.exports = { createStore };
