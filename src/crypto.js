const crypto = require('crypto');

function randomId(prefix = '') {
  const hex = crypto.randomBytes(12).toString('hex');
  return prefix ? `${prefix}_${hex}` : hex;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function validateAndHashKycLast4(kycType, rawLast4, pepper) {
  const type = String(kycType || '').toUpperCase();
  const clean = String(rawLast4 || '').trim().toUpperCase();
  if (type === 'AADHAAR') {
    if (!/^\d{4}$/.test(clean)) {
      const err = new Error('Only the last 4 numeric digits of Aadhaar are permitted (never full Aadhaar).');
      err.statusCode = 400;
      throw err;
    }
  } else if (type === 'PAN') {
    if (!/^[A-Z0-9]{4}$/.test(clean)) {
      const err = new Error('Only the last 4 characters of PAN are permitted (never full PAN).');
      err.statusCode = 400;
      throw err;
    }
  } else {
    const err = new Error('kycType must be AADHAAR or PAN');
    err.statusCode = 400;
    throw err;
  }
  return crypto.createHmac('sha256', pepper).update(`${type}:${clean}`).digest('hex');
}

function signToken(payload, secret, ttlSeconds = 3600) {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload = { ...payload, iat: nowSec, exp: nowSec + ttlSeconds };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (parsed.exp && Math.floor(Date.now() / 1000) > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function stableSortValue(val) {
  if (Array.isArray(val)) return val.map(stableSortValue);
  if (val && typeof val === 'object') {
    return Object.keys(val)
      .sort()
      .reduce((acc, k) => {
        if (val[k] !== undefined) acc[k] = stableSortValue(val[k]);
        return acc;
      }, {});
  }
  return val;
}

function computeAuditEntryHash(entryWithoutHash) {
  const canonical = JSON.stringify(stableSortValue(entryWithoutHash));
  return sha256Hex(canonical);
}

module.exports = {
  randomId,
  sha256Hex,
  hashPassword,
  verifyPassword,
  validateAndHashKycLast4,
  signToken,
  verifyToken,
  computeAuditEntryHash,
};
