const { Firestore } = require('@google-cloud/firestore');

class FirestoreStore {
  constructor(projectId) {
    this.db = new Firestore({ projectId, ignoreUndefinedProperties: true });
  }

  async get(collection, id) {
    const snap = await this.db.collection(collection).doc(id).get();
    if (!snap.exists) return null;
    return { ...snap.data(), id: snap.id };
  }

  async set(collection, id, doc) {
    const clean = { ...doc, id };
    await this.db.collection(collection).doc(id).set(clean);
    return clean;
  }

  async delete(collection, id) {
    await this.db.collection(collection).doc(id).delete();
    return true;
  }

  async list(collection, where = []) {
    let ref = this.db.collection(collection);
    for (const [field, op, value] of where) {
      ref = ref.where(field, op, value);
    }
    const snap = await ref.get();
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  }

  async runTransaction(fn) {
    return this.db.runTransaction(async (t) => {
      const tx = {
        get: async (collection, id) => {
          const ref = this.db.collection(collection).doc(id);
          const snap = await t.get(ref);
          return snap.exists ? { ...snap.data(), id: snap.id } : null;
        },
        set: async (collection, id, doc) => {
          const ref = this.db.collection(collection).doc(id);
          t.set(ref, { ...doc, id });
        },
        delete: async (collection, id) => {
          const ref = this.db.collection(collection).doc(id);
          t.delete(ref);
        },
        list: async (collection, where = []) => {
          let ref = this.db.collection(collection);
          for (const [field, op, value] of where) {
            ref = ref.where(field, op, value);
          }
          const snap = await t.get(ref);
          return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
        },
      };
      return fn(tx);
    });
  }
}

module.exports = { FirestoreStore };
