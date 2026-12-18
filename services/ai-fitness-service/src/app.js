const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const helmet = require('helmet');
const { config } = require('../../shared/config');
const { createLogger } = require('../../shared/logger');
const { attachUserContext } = require('../../shared/auth');
const { pingDb } = require('../../shared/db');
const { notFoundHandler, createErrorHandler } = require('../../shared/errors');
const fitnessRepo = require('./repositories/fitnessRepo');
const fitnessRoutes = require('./routes/fitnessRoutes');

const logger = createLogger('ai-fitness-service');
const app = express();

app.use(helmet());
app.use(cors({ origin: config.security.corsOrigins, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(logger.requestMiddleware());
app.use(attachUserContext);

app.get('/health', async (_req, res) => {
  try {
    await pingDb(fitnessRepo.pool);
    res.json({ service: 'ai-fitness-service', status: 'healthy', database: config.db.aiDb });
  } catch (err) {
    res.status(503).json({ service: 'ai-fitness-service', status: 'unhealthy', error: err.message });
  }
});

app.use('/', fitnessRoutes);
app.use(notFoundHandler);
app.use(createErrorHandler(logger));

module.exports = { app, logger };
