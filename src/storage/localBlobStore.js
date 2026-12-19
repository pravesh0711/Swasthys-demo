const fs = require('fs');
const path = require('path');

class LocalBlobStore {
  constructor(dataDir) {
    this.blobsDir = path.join(dataDir, 'blobs');
    fs.mkdirSync(this.blobsDir, { recursive: true });
  }

  _safePath(objectPath) {
    const clean = path.normalize(objectPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const full = path.resolve(this.blobsDir, clean);
    if (!full.startsWith(this.blobsDir)) {
      throw new Error('Invalid object path');
    }
    return full;
  }

  async putObject(objectPath, buffer) {
    const full = this._safePath(objectPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, buffer);
    return { objectPath, bytes: buffer.length };
  }

  async getObject(objectPath) {
    const full = this._safePath(objectPath);
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full);
  }

  async deleteObject(objectPath) {
    const full = this._safePath(objectPath);
    if (fs.existsSync(full)) {
      fs.unlinkSync(full);
      return true;
    }
    return false;
  }
}

module.exports = { LocalBlobStore };
