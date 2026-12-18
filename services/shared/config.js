const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function getEnv(key, fallback = undefined) {
  const val = process.env[key];
  if (val === undefined || val === '') return fallback;
  return val;
}

const config = {
  nodeEnv: getEnv('NODE_ENV', 'development'),
  ports: {
    gateway: parseInt(getEnv('GATEWAY_PORT', '5000'), 10),
    auth: parseInt(getEnv('AUTH_SERVICE_PORT', '5001'), 10),
    store: parseInt(getEnv('STORE_SERVICE_PORT', '5002'), 10),
    ai: parseInt(getEnv('AI_SERVICE_PORT', '5003'), 10),
  },
  services: {
    authUrl: getEnv('AUTH_SERVICE_URL', 'http://localhost:5001'),
    storeUrl: getEnv('STORE_SERVICE_URL', 'http://localhost:5002'),
    aiUrl: getEnv('AI_SERVICE_URL', 'http://localhost:5003'),
  },
  security: {
    jwtSecret: getEnv('JWT_SECRET'),
    jwtExpiresIn: getEnv('JWT_EXPIRES_IN', '7d'),
    internalServiceKey: getEnv('INTERNAL_SERVICE_KEY'),
    paymentSigningSecret: getEnv('PAYMENT_SIGNING_SECRET'),
    corsOrigins: getEnv('CORS_ORIGINS', 'http://localhost:5000,http://127.0.0.1:5000')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  db: {
    host: getEnv('DB_HOST', 'localhost'),
    port: parseInt(getEnv('DB_PORT', '3306'), 10),
    user: getEnv('DB_USER', 'root'),
    password: process.env.DB_PASSWORD ?? '',
    authDb: getEnv('AUTH_DB_NAME', 'user_registration'),
    storeDb: getEnv('STORE_DB_NAME', 'gym_store'),
    aiDb: getEnv('AI_DB_NAME', 'elite_fitness_ai'),
  },
  payment: {
    stripeSecretKey: getEnv('STRIPE_SECRET_KEY', ''),
    stripePublishableKey: getEnv('STRIPE_PUBLISHABLE_KEY', ''),
    stripeWebhookSecret: getEnv('STRIPE_WEBHOOK_SECRET', ''),
  },
  ai: {
    provider: getEnv('AI_PROVIDER', 'auto'),
    geminiApiKey: getEnv('GEMINI_API_KEY', ''),
    geminiModel: getEnv('GEMINI_MODEL', 'gemini-2.0-flash'),
    openaiApiKey: getEnv('OPENAI_API_KEY', ''),
    openaiBaseUrl: getEnv('OPENAI_BASE_URL', 'https://api.openai.com/v1'),
    openaiModel: getEnv('OPENAI_MODEL', 'gpt-4o-mini'),
    timeoutMs: parseInt(getEnv('AI_TIMEOUT_MS', '15000'), 10),
  },
  smtp: {
    host: getEnv('SMTP_HOST', ''),
    port: parseInt(getEnv('SMTP_PORT', '587'), 10),
    user: getEnv('SMTP_USER', ''),
    pass: getEnv('SMTP_PASS', ''),
    from: getEnv('SMTP_FROM', 'no-reply@elitefitness.local'),
  },
};

function assertRequiredConfig() {
  const missing = [];
  if (!config.security.jwtSecret) missing.push('JWT_SECRET');
  if (!config.security.internalServiceKey) missing.push('INTERNAL_SERVICE_KEY');
  if (!config.security.paymentSigningSecret) missing.push('PAYMENT_SIGNING_SECRET');
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

module.exports = { config, assertRequiredConfig };
