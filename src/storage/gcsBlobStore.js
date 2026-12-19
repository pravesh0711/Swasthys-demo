const { Storage } = require('@google-cloud/storage');

class GcsBlobStore {
  constructor(projectId, bucketName) {
    this.storage = new Storage({ projectId });
    this.bucket = this.storage.bucket(bucketName);
  }

  async putObject(objectPath, buffer, contentType = 'application/octet-stream') {
    const file = this.bucket.file(objectPath);
    await file.save(buffer, {
      resumable: false,
      contentType,
      metadata: { cacheControl: 'private, no-store' },
    });
    return { objectPath, bytes: buffer.length };
  }

  async getObject(objectPath) {
    const file = this.bucket.file(objectPath);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [contents] = await file.download();
    return contents;
  }

  async deleteObject(objectPath) {
    const file = this.bucket.file(objectPath);
    await file.delete({ ignoreNotFound: true });
    return true;
  }
}

module.exports = { GcsBlobStore };
