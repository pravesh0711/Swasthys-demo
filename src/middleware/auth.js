const { signToken, verifyToken, sha256Hex } = require('../crypto');

const SESSION_COOKIE_NAME = 'swasthya_session';

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      result[k] = decodeURIComponent(v);
    } catch {
      result[k] = v;
    }
  }
  return result;
}

function getDeviceFingerprint(req) {
  const explicit = req.headers['x-device-id'];
  const ua = req.headers['user-agent'] || 'unknown-agent';
  if (explicit && typeof explicit === 'string') {
    return sha256Hex(`dev:${explicit.slice(0, 128)}:${ua.slice(0, 128)}`).slice(0, 24);
  }
  return sha256Hex(`ua:${ua.slice(0, 256)}`).slice(0, 24);
}

function setSessionCookie(res, user, config) {
  const token = signToken(
    { uid: user.id, role: user.role },
    config.sessionSecret,
    7 * 24 * 3600
  );
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${7 * 24 * 3600}`,
  ];
  if (config.isProd) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function createAuthMiddleware(store, config) {
  async function attachUser(req, _res, next) {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const authHeader = req.headers.authorization;
      let token = cookies[SESSION_COOKIE_NAME];
      if (!token && authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.slice(7).trim();
      }
      if (!token) {
        req.user = null;
        return next();
      }
      const payload = verifyToken(token, config.sessionSecret);
      if (!payload || !payload.uid) {
        req.user = null;
        return next();
      }
      const user = await store.get('users', payload.uid);
      if (!user || user.deletedAt) {
        req.user = null;
        return next();
      }
      req.user = user;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  function requireAuth(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    return next();
  }

  function requireRole(...allowedRoles) {
    return (req, res, next) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (!allowedRoles.includes(req.user.role)) {
        return res.status(403).json({ error: `Forbidden: requires role ${allowedRoles.join(' or ')}` });
      }
      return next();
    };
  }

  return { attachUser, requireAuth, requireRole };
}

module.exports = {
  SESSION_COOKIE_NAME,
  getDeviceFingerprint,
  setSessionCookie,
  clearSessionCookie,
  createAuthMiddleware,
};
