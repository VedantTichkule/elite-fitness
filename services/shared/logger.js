const crypto = require('crypto');

function createLogger(serviceName) {
  function log(level, message, meta = {}) {
    const entry = {
      ts: new Date().toISOString(),
      service: serviceName,
      level,
      message,
      ...meta,
    };
    const line = JSON.stringify(entry);
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  return {
    info: (msg, meta) => log('info', msg, meta),
    warn: (msg, meta) => log('warn', msg, meta),
    error: (msg, meta) => log('error', msg, meta),
    requestMiddleware: () => (req, res, next) => {
      const requestId = req.headers['x-request-id'] || crypto.randomUUID();
      req.requestId = requestId;
      res.setHeader('x-request-id', requestId);
      const start = Date.now();
      res.on('finish', () => {
        if (req.originalUrl === '/health') return;
        log('info', `${req.method} ${req.originalUrl}`, {
          requestId,
          statusCode: res.statusCode,
          durationMs: Date.now() - start,
          userId: req.user?.id || null,
        });
      });
      next();
    },
  };
}

module.exports = { createLogger };
