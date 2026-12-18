const { config, assertRequiredConfig } = require('../../shared/config');
const { app, logger } = require('./app');

assertRequiredConfig();

const port = config.ports.store;
const server = app.listen(port, () => {
  logger.info(`Store & Payment Gateway service listening on port ${port}`);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
