const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { config } = require('../../shared/config');
const { createLogger } = require('../../shared/logger');
const { attachUserContext } = require('../../shared/auth');
const { openApiSpec } = require('./openapi');

const logger = createLogger('api-gateway');
const app = express();
const ROOT_DIR = path.resolve(__dirname, '../../..');

// Security headers tuned to allow local scripts, Chart.js CDN, and Google Fonts
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);
app.use(cors({ origin: config.security.corsOrigins, credentials: true }));
app.use(cookieParser());
app.use(logger.requestMiddleware());

// Strip any spoofed internal headers before resolving JWT user context at the edge
app.use((req, _res, next) => {
  delete req.headers['x-internal-key'];
  delete req.headers['x-user-id'];
  delete req.headers['x-user-email'];
  delete req.headers['x-user-name'];
  delete req.headers['x-user-role'];
  next();
});
app.use(attachUserContext);

// Rate Limiters
const globalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again shortly.' } },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'AUTH_RATE_LIMITED', message: 'Too many authentication attempts. Try again later.' } },
});

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 80,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'AI_RATE_LIMITED', message: 'AI usage limit reached for this window. Please wait a moment.' } },
});

app.use('/api/', globalApiLimiter);
app.use('/api/v1/auth/', authLimiter);
app.use('/api/v1/ai/', aiLimiter);

// Aggregated Cluster Health Endpoint
app.get('/health', async (_req, res) => {
  const targets = [
    { name: 'auth-service', url: `${config.services.authUrl}/health` },
    { name: 'store-service', url: `${config.services.storeUrl}/health` },
    { name: 'ai-fitness-service', url: `${config.services.aiUrl}/health` },
  ];

  const results = await Promise.all(
    targets.map(async (t) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      try {
        const resp = await fetch(t.url, { signal: controller.signal });
        const json = await resp.json();
        return { ...json, ok: resp.ok };
      } catch (err) {
        return { service: t.name, status: 'unreachable', ok: false, error: err.message };
      } finally {
        clearTimeout(timer);
      }
    })
  );

  const allHealthy = results.every((r) => r.ok);
  res.status(allHealthy ? 200 : 503).json({
    gateway: 'healthy',
    port: config.ports.gateway,
    services: results,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});

app.get('/api/docs', (_req, res) => {
  res.redirect('/api-docs.html');
});

function buildProxy(target, pathRewrite) {
  return createProxyMiddleware({
    target,
    changeOrigin: true,
    pathRewrite,
    proxyTimeout: 20000,
    timeout: 20000,
    on: {
      proxyReq: (proxyReq, req) => {
        proxyReq.setHeader('x-internal-key', config.security.internalServiceKey);
        if (req.requestId) proxyReq.setHeader('x-request-id', req.requestId);
        if (req.user?.id) {
          proxyReq.setHeader('x-user-id', String(req.user.id));
          proxyReq.setHeader('x-user-email', req.user.email || '');
          proxyReq.setHeader('x-user-name', req.user.username || '');
          proxyReq.setHeader('x-user-role', req.user.role || 'user');
        }
      },
      error: (err, req, res) => {
        logger.error('Proxy upstream error', { target, url: req.originalUrl, error: err.message });
        if (!res.headersSent) {
          res.status(503).json({
            success: false,
            error: { code: 'UPSTREAM_UNAVAILABLE', message: `Downstream microservice (${target}) is currently unavailable.` },
          });
        }
      },
    },
  });
}

// 1. Auth & Membership Service (:5001)
const authPrefixes = ['/api/v1/auth', '/api/v1/profile', '/api/v1/memberships', '/api/v1/notifications', '/api/v1/admin/users', '/api/v1/admin/analytics', '/api/v1/admin/renewals'];
app.use(
  createProxyMiddleware({
    pathFilter: (pathname) => authPrefixes.some((p) => pathname.startsWith(p)) || ['/register', '/login', '/logout', '/check-session', '/current-user'].includes(pathname),
    target: config.services.authUrl,
    changeOrigin: true,
    pathRewrite: { '^/api/v1': '' },
    on: {
      proxyReq: (proxyReq, req) => {
        proxyReq.setHeader('x-internal-key', config.security.internalServiceKey);
        if (req.requestId) proxyReq.setHeader('x-request-id', req.requestId);
        if (req.user?.id) {
          proxyReq.setHeader('x-user-id', String(req.user.id));
          proxyReq.setHeader('x-user-email', req.user.email || '');
          proxyReq.setHeader('x-user-name', req.user.username || '');
          proxyReq.setHeader('x-user-role', req.user.role || 'user');
        }
      },
      error: (err, req, res) => {
        logger.error('Auth proxy error', { error: err.message, url: req.originalUrl });
        if (!res.headersSent) {
          res.status(503).json({ success: false, error: { code: 'AUTH_SERVICE_DOWN', message: 'Auth service unavailable' } });
        }
      },
    },
  })
);

// 2. Store, Order & Payment Gateway Service (:5002)
const storePrefixes = ['/api/v1/store', '/api/v1/payments', '/api/v1/orders', '/api/v1/reviews', '/api/v1/admin/products', '/api/v1/admin/inventory', '/api/v1/admin/orders', '/api/v1/admin/store'];
app.use(
  createProxyMiddleware({
    pathFilter: (pathname) => storePrefixes.some((p) => pathname.startsWith(p)) || ['/products', '/check-stock', '/manual-checkout'].includes(pathname),
    target: config.services.storeUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/api/v1/admin/store/analytics': '/admin/analytics',
      '^/api/v1': '',
    },
    on: {
      proxyReq: (proxyReq, req) => {
        proxyReq.setHeader('x-internal-key', config.security.internalServiceKey);
        if (req.requestId) proxyReq.setHeader('x-request-id', req.requestId);
        if (req.user?.id) {
          proxyReq.setHeader('x-user-id', String(req.user.id));
          proxyReq.setHeader('x-user-email', req.user.email || '');
          proxyReq.setHeader('x-user-name', req.user.username || '');
          proxyReq.setHeader('x-user-role', req.user.role || 'user');
        }
      },
      error: (err, req, res) => {
        logger.error('Store proxy error', { error: err.message, url: req.originalUrl });
        if (!res.headersSent) {
          res.status(503).json({ success: false, error: { code: 'STORE_SERVICE_DOWN', message: 'Store service unavailable' } });
        }
      },
    },
  })
);

// 3. Fitness & AI Intelligence Service (:5003)
const aiPrefixes = ['/api/v1/exercises', '/api/v1/ai', '/api/v1/workouts', '/api/v1/nutrition', '/api/v1/progress', '/api/v1/search'];
app.use(
  createProxyMiddleware({
    pathFilter: (pathname) => aiPrefixes.some((p) => pathname.startsWith(p)),
    target: config.services.aiUrl,
    changeOrigin: true,
    pathRewrite: { '^/api/v1': '' },
    on: {
      proxyReq: (proxyReq, req) => {
        proxyReq.setHeader('x-internal-key', config.security.internalServiceKey);
        if (req.requestId) proxyReq.setHeader('x-request-id', req.requestId);
        if (req.user?.id) {
          proxyReq.setHeader('x-user-id', String(req.user.id));
          proxyReq.setHeader('x-user-email', req.user.email || '');
          proxyReq.setHeader('x-user-name', req.user.username || '');
          proxyReq.setHeader('x-user-role', req.user.role || 'user');
        }
      },
      error: (err, req, res) => {
        logger.error('AI proxy error', { error: err.message, url: req.originalUrl });
        if (!res.headersSent) {
          res.status(503).json({ success: false, error: { code: 'AI_SERVICE_DOWN', message: 'AI Fitness service unavailable' } });
        }
      },
    },
  })
);

// Block sensitive backend/config/source paths from static serving
app.use((req, res, next) => {
  const blocked = [
    '/services',
    '/database',
    '/tests',
    '/node_modules',
    '/legacy-archive',
    '/gym-store-backend',
    '/user-registration-backend',
    '/.env',
    '/.git',
    '/package.json',
    '/package-lock.json',
  ];
  const lower = req.path.toLowerCase();
  if (blocked.some((b) => lower === b || lower.startsWith(`${b}/`)) || lower.endsWith('.php') || lower.endsWith('.sql')) {
    return res.status(404).send('Not found');
  }
  return next();
});

app.use(express.static(ROOT_DIR));

app.use('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    error: { code: 'API_ROUTE_NOT_FOUND', message: `Cannot ${req.method} ${req.originalUrl}` },
  });
});

module.exports = { app, logger, buildProxy };
