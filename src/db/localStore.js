const fs = require('fs');
const path = require('path');

class LocalStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbFile = path.join(dataDir, 'db.json');
    this._mutex = Promise.resolve();
    this._ensureInit();
  }

  _ensureInit() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(this.dbFile)) {
      this._writeData({});
    }
  }

  _readData() {
    if (!fs.existsSync(this.dbFile)) return {};
    const raw = fs.readFileSync(this.dbFile, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  }

  _writeData(data) {
    const tmp = `${this.dbFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbFile);
  }

  async _withLock(fn) {
    const prev = this._mutex;
    let release;
    this._mutex = new Promise((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async get(collection, id) {
    const data = this._readData();
    const col = data[collection] || {};
    const doc = col[id];
    return doc ? structuredClone(doc) : null;
  }

  async set(collection, id, doc) {
    return this._withLock(async () => {
      const data = this._readData();
      if (!data[collection]) data[collection] = {};
      data[collection][id] = structuredClone({ ...doc, id });
      this._writeData(data);
      return structuredClone(data[collection][id]);
    });
  }

  async delete(collection, id) {
    return this._withLock(async () => {
      const data = this._readData();
      if (data[collection] && data[collection][id]) {
        delete data[collection][id];
        this._writeData(data);
        return true;
      }
      return false;
    });
  }

  async list(collection, where = []) {
    const data = this._readData();
    const col = data[collection] || {};
    let items = Object.values(col).map((d) => structuredClone(d));
    for (const [field, op, value] of where) {
      items = items.filter((item) => {
        const v = item[field];
        if (op === '==') return v === value;
        if (op === '!=') return v !== value;
        if (op === 'in') return Array.isArray(value) && value.includes(v);
        if (op === '<=') return v <= value;
        if (op === '>=') return v >= value;
        return true;
      });
    }
    return items;
  }

  async runTransaction(fn) {
    return this._withLock(async () => {
      const snapshot = this._readData();
      const working = structuredClone(snapshot);
      const tx = {
        get: async (collection, id) => {
          const doc = (working[collection] || {})[id];
          return doc ? structuredClone(doc) : null;
        },
        set: async (collection, id, doc) => {
          if (!working[collection]) working[collection] = {};
          working[collection][id] = structuredClone({ ...doc, id });
        },
        delete: async (collection, id) => {
          if (working[collection]) delete working[collection][id];
        },
        list: async (collection, where = []) => {
          let items = Object.values(working[collection] || {}).map((d) => structuredClone(d));
          for (const [field, op, value] of where) {
            items = items.filter((item) => {
              const v = item[field];
              if (op === '==') return v === value;
              if (op === '!=') return v !== value;
              if (op === 'in') return Array.isArray(value) && value.includes(v);
              return true;
            });
          }
          return items;
        },
      };
      const result = await fn(tx);
      this._writeData(working);
      return result;
    });
  }
}

module.exports = { LocalStore };
