const { config, assertRequiredConfig } = require('../../shared/config');
const { app, logger } = require('./app');
const authService = require('./services/authService');

assertRequiredConfig();

const port = config.ports.auth;
const server = app.listen(port, () => {
  logger.info(`Auth & Membership service listening on port ${port}`);
});

// Automated background renewal reminder check every 6 hours (and once 15s after boot)
const bootTimer = setTimeout(() => {
  authService.runRenewalCheck(logger).catch((err) => logger.warn('Boot renewal check failed', { error: err.message }));
}, 15000);

const interval = setInterval(() => {
  authService.runRenewalCheck(logger).catch((err) => logger.warn('Scheduled renewal check failed', { error: err.message }));
}, 6 * 60 * 60 * 1000);

process.on('SIGTERM', () => {
  clearTimeout(bootTimer);
  clearInterval(interval);
  server.close(() => process.exit(0));
});
