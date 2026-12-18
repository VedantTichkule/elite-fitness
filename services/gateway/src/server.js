const { config, assertRequiredConfig } = require('../../shared/config');
const { app, logger } = require('./app');

assertRequiredConfig();

const port = config.ports.gateway;
const server = app.listen(port, () => {
  logger.info(`API Gateway listening on http://localhost:${port}`);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
