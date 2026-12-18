const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'EliteFitness AI Ecosystem API',
    version: '2.0.0',
    description:
      'Microservices REST API behind the EliteFitness API Gateway (:5000), routing across Identity & Memberships (:5001), Store, Orders & Payment Gateway (:5002), and Fitness & AI Intelligence (:5003).',
  },
  servers: [{ url: 'http://localhost:5000', description: 'API Gateway (Local)' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      cookieAuth: { type: 'apiKey', in: 'cookie', name: 'ef_token' },
    },
  },
  paths: {
    '/health': {
      get: { summary: 'Aggregated microservice & database health check', tags: ['Gateway'] },
    },
    '/api/v1/auth/register': {
      post: { summary: 'Register a new user account', tags: ['Auth Service (:5001)'] },
    },
    '/api/v1/auth/login': {
      post: { summary: 'Login and receive JWT + httpOnly cookie', tags: ['Auth Service (:5001)'] },
    },
    '/api/v1/auth/me': {
      get: { summary: 'Get authenticated user, profile & membership', tags: ['Auth Service (:5001)'] },
    },
    '/api/v1/profile': {
      get: { summary: 'Fetch user fitness profile', tags: ['Auth Service (:5001)'] },
      put: { summary: 'Update user fitness profile & preferences', tags: ['Auth Service (:5001)'] },
    },
    '/api/v1/memberships/plans': {
      get: { summary: 'List active membership plans (Basic, Pro, Elite AI)', tags: ['Memberships (:5001)'] },
    },
    '/api/v1/memberships/checkout': {
      post: { summary: 'Start membership subscription checkout via Payment Gateway', tags: ['Memberships (:5001)'] },
    },
    '/api/v1/notifications': {
      get: { summary: 'List user notifications & renewal alerts', tags: ['Automation (:5001)'] },
    },
    '/api/v1/store/products': {
      get: { summary: 'List products with search, category, stock filter, sort & pagination', tags: ['Store Service (:5002)'] },
    },
    '/api/v1/store/products/{id}': {
      get: { summary: 'Get product details + related products', tags: ['Store Service (:5002)'] },
    },
    '/api/v1/payments/config': {
      get: { summary: 'Get active payment gateway capabilities (Stripe / Signed UPI / Card / QR)', tags: ['Payment Gateway (:5002)'] },
    },
    '/api/v1/payments/create-intent': {
      post: { summary: 'Create idempotent server-priced payment intent for cart checkout', tags: ['Payment Gateway (:5002)'] },
    },
    '/api/v1/payments/confirm': {
      post: { summary: 'Verify payment signature/Stripe status, lock & decrement stock atomically', tags: ['Payment Gateway (:5002)'] },
    },
    '/api/v1/payments/webhook': {
      post: { summary: 'Stripe webhook receiver (signature verified)', tags: ['Payment Gateway (:5002)'] },
    },
    '/api/v1/orders/me': {
      get: { summary: 'Get authenticated user order history', tags: ['Store Service (:5002)'] },
    },
    '/api/v1/reviews': {
      get: { summary: 'List verified customer reviews from MySQL', tags: ['Store Service (:5002)'] },
      post: { summary: 'Submit a new review (authenticated)', tags: ['Store Service (:5002)'] },
    },
    '/api/v1/exercises': {
      get: { summary: 'Browse exercise library with video demonstrations & filters', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/ai/status': {
      get: { summary: 'Check configured AI provider (Gemini / OpenAI / Algorithmic Engine)', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/ai/coach/chat': {
      post: { summary: 'Chat with context-aware AI Personal Fitness Coach', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/ai/workouts/generate': {
      post: { summary: 'Generate & persist customized multi-day workout plan', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/workouts/logs': {
      get: { summary: 'List completed workout logs', tags: ['AI & Fitness (:5003)'] },
      post: { summary: 'Log a completed workout & evaluate achievement badges', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/ai/nutrition/generate': {
      post: { summary: 'Generate Mifflin-St Jeor + AI personalized meal plan', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/nutrition/meals/{id}': {
      patch: { summary: 'Customize an individual meal record', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/progress/logs': {
      post: { summary: 'Record body weight & measurement progress entry', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/ai/progress/analyze': {
      get: { summary: 'Analyze workout consistency, measurement trends, badges & adjustments', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/ai/reports/weekly': {
      post: { summary: 'Generate & store AI Weekly Fitness Report', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/ai/recommendations/products': {
      get: { summary: 'Goal-aware e-commerce recommendations grounded in live MySQL inventory', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/search': {
      get: { summary: 'Natural-language smart search across exercises, products & plans', tags: ['AI & Fitness (:5003)'] },
    },
    '/api/v1/admin/analytics': {
      get: { summary: 'Admin membership & user analytics (Auth Service)', tags: ['Admin RBAC'] },
    },
    '/api/v1/admin/store/analytics': {
      get: { summary: 'Admin revenue, top products & inventory alerts (Store Service)', tags: ['Admin RBAC'] },
    },
  },
};

module.exports = { openApiSpec };
