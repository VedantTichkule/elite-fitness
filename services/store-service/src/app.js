const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const helmet = require('helmet');
const { config } = require('../../shared/config');
const { createLogger } = require('../../shared/logger');
const { attachUserContext } = require('../../shared/auth');
const { pingDb } = require('../../shared/db');
const { notFoundHandler, createErrorHandler } = require('../../shared/errors');
const storeRepo = require('./repositories/storeRepo');
const storeCtrl = require('./controllers/storeController');
const storeRoutes = require('./routes/storeRoutes');

const logger = createLogger('store-service');
const app = express();

app.use(helmet());
app.use(cors({ origin: config.security.corsOrigins, credentials: true }));

// Stripe webhook requires raw Buffer body before express.json()
app.post('/payments/webhook', express.raw({ type: 'application/json' }), storeCtrl.stripeWebhook);

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(logger.requestMiddleware());
app.use(attachUserContext);

app.get('/health', async (_req, res) => {
  try {
    await pingDb(storeRepo.pool);
    res.json({ service: 'store-service', status: 'healthy', database: config.db.storeDb });
  } catch (err) {
    res.status(503).json({ service: 'store-service', status: 'unhealthy', error: err.message });
  }
});

app.use('/', storeRoutes);
app.use(notFoundHandler);
app.use(createErrorHandler(logger));

module.exports = { app, logger };
