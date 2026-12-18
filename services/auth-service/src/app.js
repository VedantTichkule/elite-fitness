const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const helmet = require('helmet');
const { config } = require('../../shared/config');
const { createLogger } = require('../../shared/logger');
const { attachUserContext } = require('../../shared/auth');
const { pingDb } = require('../../shared/db');
const { notFoundHandler, createErrorHandler } = require('../../shared/errors');
const authRepo = require('./repositories/authRepo');
const authRoutes = require('./routes/authRoutes');

const logger = createLogger('auth-service');
const app = express();

app.set('logger', logger);
app.use(helmet());
app.use(cors({ origin: config.security.corsOrigins, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(logger.requestMiddleware());
app.use(attachUserContext);

app.get('/health', async (_req, res) => {
  try {
    await pingDb(authRepo.pool);
    res.json({ service: 'auth-service', status: 'healthy', database: config.db.authDb });
  } catch (err) {
    res.status(503).json({ service: 'auth-service', status: 'unhealthy', error: err.message });
  }
});

app.use('/', authRoutes);
app.use(notFoundHandler);
app.use(createErrorHandler(logger));

module.exports = { app, logger };
