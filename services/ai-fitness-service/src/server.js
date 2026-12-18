const { config, assertRequiredConfig } = require('../../shared/config');
const { app, logger } = require('./app');

assertRequiredConfig();

const port = config.ports.ai;
const server = app.listen(port, () => {
  logger.info(`Fitness & AI Intelligence service listening on port ${port}`);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
