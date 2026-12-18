const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { config } = require('./config');
const { UnauthorizedError, ForbiddenError } = require('./errors');

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user.id),
      id: user.id,
      email: user.email,
      username: user.username,
      role: user.role || 'user',
    },
    config.security.jwtSecret,
    { expiresIn: config.security.jwtExpiresIn }
  );
}

function verifyAccessToken(token) {
  return jwt.verify(token, config.security.jwtSecret);
}

function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.cookies && req.cookies.ef_token) {
    return req.cookies.ef_token;
  }
  return null;
}

function timingSafeMatch(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Populates req.user from either:
 * 1) Trusted API Gateway headers (validated via x-internal-key)
 * 2) Direct Bearer JWT / ef_token cookie
 */
function attachUserContext(req, _res, next) {
  const internalKey = req.headers['x-internal-key'];
  if (internalKey && timingSafeMatch(internalKey, config.security.internalServiceKey)) {
    req.isInternalCall = true;
    const userId = req.headers['x-user-id'];
    if (userId) {
      req.user = {
        id: parseInt(userId, 10),
        email: req.headers['x-user-email'] || null,
        username: req.headers['x-user-name'] || null,
        role: req.headers['x-user-role'] || 'user',
      };
      return next();
    }
  }

  const token = extractToken(req);
  if (token) {
    try {
      const payload = verifyAccessToken(token);
      req.user = {
        id: Number(payload.id || payload.sub),
        email: payload.email,
        username: payload.username,
        role: payload.role || 'user',
      };
    } catch (_err) {
      req.user = null;
    }
  }
  return next();
}

function requireAuth(req, _res, next) {
  if (!req.user || !req.user.id) {
    return next(new UnauthorizedError('Please log in to access this resource'));
  }
  return next();
}

function requireAdmin(req, _res, next) {
  if (!req.user || !req.user.id) {
    return next(new UnauthorizedError('Authentication required'));
  }
  if (req.user.role !== 'admin') {
    return next(new ForbiddenError('Administrator privileges required'));
  }
  return next();
}

function requireInternalKey(req, _res, next) {
  const internalKey = req.headers['x-internal-key'];
  if (!timingSafeMatch(internalKey, config.security.internalServiceKey)) {
    return next(new ForbiddenError('Invalid internal service credentials'));
  }
  return next();
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  extractToken,
  attachUserContext,
  requireAuth,
  requireAdmin,
  requireInternalKey,
  timingSafeMatch,
};
