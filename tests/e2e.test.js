const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');

const { config, assertRequiredConfig } = require('../services/shared/config');
assertRequiredConfig();

const { app: authApp } = require('../services/auth-service/src/app');
const { app: storeApp } = require('../services/store-service/src/app');
const { app: aiApp } = require('../services/ai-fitness-service/src/app');

let servers = [];
let gatewayUrl = '';
let testUser = null;
let testToken = '';
let purchasedProductId = null;
let originalStockQty = null;
let testOrderId = null;

function listenOnEphemeral(app) {
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test.before(async () => {
  const auth = await listenOnEphemeral(authApp);
  const store = await listenOnEphemeral(storeApp);
  const ai = await listenOnEphemeral(aiApp);

  // Point gateway config dynamically to ephemeral microservice ports
  config.services.authUrl = auth.url;
  config.services.storeUrl = store.url;
  config.services.aiUrl = ai.url;

  const { app: gatewayApp } = require('../services/gateway/src/app');
  const gw = await listenOnEphemeral(gatewayApp);

  servers = [gw.srv, auth.srv, store.srv, ai.srv];
  gatewayUrl = gw.url;
});

test.after(async () => {
  // Clean up synthetic test records from MySQL so real data stays pristine
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
  });

  try {
    if (testUser?.id) {
      await conn.query(`DELETE FROM \`${config.db.aiDb}\`.weekly_reports WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.aiDb}\`.user_badges WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.aiDb}\`.ai_conversations WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.aiDb}\`.progress_logs WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.aiDb}\`.nutrition_plans WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.aiDb}\`.workout_logs WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.aiDb}\`.workout_plans WHERE user_id = ?`, [testUser.id]);

      await conn.query(`DELETE FROM \`${config.db.storeDb}\`.reviews WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.storeDb}\`.payment_transactions WHERE user_id = ?`, [testUser.id]);
      if (testOrderId) {
        await conn.query(`DELETE FROM \`${config.db.storeDb}\`.manual_order_items WHERE order_id = ?`, [testOrderId]);
        await conn.query(`DELETE FROM \`${config.db.storeDb}\`.manual_orders WHERE id = ?`, [testOrderId]);
      }
      if (purchasedProductId && originalStockQty !== null) {
        await conn.query(`UPDATE \`${config.db.storeDb}\`.store_products SET quantity = ? WHERE id = ?`, [originalStockQty, purchasedProductId]);
      }

      await conn.query(`DELETE FROM \`${config.db.authDb}\`.notifications WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.authDb}\`.user_memberships WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.authDb}\`.user_profiles WHERE user_id = ?`, [testUser.id]);
      await conn.query(`DELETE FROM \`${config.db.authDb}\`.users WHERE id = ?`, [testUser.id]);
    }
  } finally {
    await conn.end();
  }

  for (const s of servers) {
    if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
    await new Promise((res) => s.close(res));
  }

  const authRepo = require('../services/auth-service/src/repositories/authRepo');
  const storeRepo = require('../services/store-service/src/repositories/storeRepo');
  const fitnessRepo = require('../services/ai-fitness-service/src/repositories/fitnessRepo');
  await Promise.all([
    authRepo.pool.end(),
    storeRepo.pool.end(),
    fitnessRepo.pool.end(),
  ]);
});

async function api(path, opts = {}) {
  const res = await fetch(`${gatewayUrl}${path}`, {
    ...opts,
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(testToken ? { Authorization: `Bearer ${testToken}` } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('1. Cluster /health reports all 3 downstream microservices healthy', async () => {
  const { status, data } = await api('/health');
  assert.equal(status, 200);
  assert.equal(data.gateway, 'healthy');
  assert.equal(data.services.length, 3);
  assert.ok(data.services.every((s) => s.ok === true));
});

test('2. Registration validation, registration, login, profile update & RBAC enforcement', async () => {
  const email = `e2e_${Date.now()}@elitefitness.test`;

  const badReg = await api('/api/v1/auth/register', {
    method: 'POST',
    body: { username: 'TestUser', email, password: 'secret123', confirm_password: 'wrong' },
  });
  assert.equal(badReg.status, 400);

  const reg = await api('/api/v1/auth/register', {
    method: 'POST',
    body: { username: 'E2E Runner', email, password: 'secret123', confirm_password: 'secret123' },
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.data.token);
  testUser = reg.data.user;

  const dup = await api('/api/v1/auth/register', {
    method: 'POST',
    body: { username: 'E2E Runner', email, password: 'secret123' },
  });
  assert.equal(dup.status, 409);

  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password: 'secret123' },
  });
  assert.equal(login.status, 200);
  testToken = login.data.token;

  const me = await api('/api/v1/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, email);

  const prof = await api('/api/v1/profile', {
    method: 'PUT',
    body: { age: 25, weight_kg: 72, height_cm: 176, fitness_goal: 'muscle_gain', experience_level: 'intermediate' },
  });
  assert.equal(prof.status, 200);
  assert.equal(prof.data.profile.fitness_goal, 'muscle_gain');

  // RBAC check: regular user blocked from admin endpoint
  const adminAttempt = await api('/api/v1/admin/analytics');
  assert.equal(adminAttempt.status, 403);
});

test('3. Store catalog, fixed /check-stock, and full Payment Gateway flow', async () => {
  const catalog = await api('/api/v1/store/products?inStock=true');
  assert.equal(catalog.status, 200);
  assert.ok(catalog.data.products.length > 0);

  const targetProduct = catalog.data.products.find((p) => p.quantity >= 2) || catalog.data.products[0];
  purchasedProductId = targetProduct.id;
  originalStockQty = targetProduct.quantity;

  const stockRes = await api('/api/v1/store/check-stock', {
    method: 'POST',
    body: { items: [{ product_id: targetProduct.id, quantity: 1 }] },
  });
  assert.equal(stockRes.status, 200);
  assert.equal(stockRes.data.success, true);

  const idemKey = `test_idem_${Date.now()}`;
  const intentRes = await api('/api/v1/payments/create-intent', {
    method: 'POST',
    body: {
      email: testUser.email,
      address: '101 Tech Park, Pune 411001',
      items: [{ product_id: targetProduct.id, quantity: 1 }],
      gateway: 'sandbox_upi',
      idempotencyKey: idemKey,
    },
  });
  assert.equal(intentRes.status, 201);
  const intent = intentRes.data.data;
  testOrderId = intent.orderId;
  assert.equal(intent.amount, targetProduct.price);

  // Forged signature must fail
  const badConfirm = await api('/api/v1/payments/confirm', {
    method: 'POST',
    body: { paymentIntentId: intent.paymentIntentId, clientSecret: 'forged_sig', paymentProof: { upiId: 'a@okaxis' } },
  });
  assert.equal(badConfirm.status, 400);

  // Recreate fresh intent after failure mark and confirm legitimately
  const intentRes2 = await api('/api/v1/payments/create-intent', {
    method: 'POST',
    body: {
      email: testUser.email,
      address: '101 Tech Park, Pune 411001',
      items: [{ product_id: targetProduct.id, quantity: 1 }],
      gateway: 'sandbox_upi',
      idempotencyKey: `${idemKey}_2`,
    },
  });
  const intent2 = intentRes2.data.data;
  // Clean up first pending order id after updating testOrderId
  const firstOrderId = testOrderId;
  testOrderId = intent2.orderId;

  const confirmRes = await api('/api/v1/payments/confirm', {
    method: 'POST',
    body: {
      paymentIntentId: intent2.paymentIntentId,
      clientSecret: intent2.clientSecret,
      paymentProof: { upiId: 'runner@okaxis' },
    },
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.data.data.order.payment_status, 'paid');

  // Idempotent confirmation replay must not double-decrement stock
  const replayRes = await api('/api/v1/payments/confirm', {
    method: 'POST',
    body: {
      paymentIntentId: intent2.paymentIntentId,
      clientSecret: intent2.clientSecret,
      paymentProof: { upiId: 'runner@okaxis' },
    },
  });
  assert.equal(replayRes.status, 200);
  assert.equal(replayRes.data.data.alreadyConfirmed, true);

  const afterProd = await api(`/api/v1/store/products/${targetProduct.id}`);
  assert.equal(afterProd.data.product.quantity, originalStockQty - 1);

  const ordersRes = await api('/api/v1/orders/me');
  assert.equal(ordersRes.status, 200);
  assert.ok(ordersRes.data.orders.some((o) => o.id === intent2.orderId));

  // Cleanup extra first order
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
  });
  await conn.query(`DELETE FROM \`${config.db.storeDb}\`.manual_order_items WHERE order_id = ?`, [firstOrderId]);
  await conn.query(`DELETE FROM \`${config.db.storeDb}\`.manual_orders WHERE id = ?`, [firstOrderId]);
  await conn.end();
});

test('4. Cross-service Membership Checkout & Activation', async () => {
  const plans = await api('/api/v1/memberships/plans');
  assert.equal(plans.status, 200);
  assert.ok(plans.data.plans.length >= 3);

  const checkout = await api('/api/v1/memberships/checkout', {
    method: 'POST',
    body: { planId: plans.data.plans[0].id, gateway: 'sandbox_qr' },
  });
  assert.equal(checkout.status, 201);
  const { payment } = checkout.data.data;

  const confirm = await api('/api/v1/payments/confirm', {
    method: 'POST',
    body: {
      paymentIntentId: payment.paymentIntentId,
      clientSecret: payment.clientSecret,
      paymentProof: { qrConfirmed: true },
    },
  });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.data.data.membership.status, 'active');
});

test('5. AI Workout, Nutrition, Coach, Progress Analyst, Recommendations & Smart Search', async () => {
  const wk = await api('/api/v1/ai/workouts/generate', {
    method: 'POST',
    body: {
      fitnessGoal: 'muscle_gain',
      experienceLevel: 'beginner',
      availableEquipment: ['bodyweight', 'dumbbell'],
      durationMins: 45,
      daysPerWeek: 3,
      targetMuscles: ['chest'],
    },
  });
  assert.equal(wk.status, 201);
  assert.equal(wk.data.plan.days.length, 3);

  const wlog = await api('/api/v1/workouts/logs', {
    method: 'POST',
    body: { workout_title: 'Chest & Push', muscle_group: 'chest', duration_mins: 45, perceived_effort: 8 },
  });
  assert.equal(wlog.status, 201);

  const nu = await api('/api/v1/ai/nutrition/generate', {
    method: 'POST',
    body: {
      age: 25,
      gender: 'male',
      weightKg: 72,
      heightCm: 176,
      activityLevel: 1.55,
      goal: 'muscle_gain',
      dietaryPreference: 'high_protein',
    },
  });
  assert.equal(nu.status, 201);
  assert.equal(nu.data.plan.meals.length, 4);
  assert.ok(nu.data.plan.disclaimer.includes('not medical advice'));

  const mealId = nu.data.plan.meals[0].id;
  const patchMeal = await api(`/api/v1/nutrition/meals/${mealId}`, {
    method: 'PATCH',
    body: { meal_name: 'Custom Protein Oats' },
  });
  assert.equal(patchMeal.status, 200);
  assert.equal(patchMeal.data.meal.meal_name, 'Custom Protein Oats');

  const plog = await api('/api/v1/progress/logs', {
    method: 'POST',
    body: { weight_kg: 72.4, waist_cm: 81.5, energy_level: 8 },
  });
  assert.equal(plog.status, 201);

  const analysis = await api('/api/v1/ai/progress/analyze');
  assert.equal(analysis.status, 200);
  assert.ok(analysis.data.metrics.workoutsLast7Days >= 1);
  assert.ok(analysis.data.badges.length >= 1);

  const coach = await api('/api/v1/ai/coach/chat', {
    method: 'POST',
    body: { message: 'Give me chest workout tips and protein guidance' },
  });
  assert.equal(coach.status, 200);
  assert.ok(coach.data.reply.length > 20);

  const recs = await api('/api/v1/ai/recommendations/products?q=home');
  assert.equal(recs.status, 200);
  assert.ok(Array.isArray(recs.data.recommendations));

  const search = await api('/api/v1/search?q=Show%20me%20workouts%20for%20building%20chest%20muscles');
  assert.equal(search.status, 200);
  assert.ok(search.data.results.exercises.length > 0);
});

test('6. Persistent Reviews in MySQL', async () => {
  const postRev = await api('/api/v1/reviews', {
    method: 'POST',
    body: { rating: 5, comment: 'Great AI workout builder and fast checkout!' },
  });
  assert.equal(postRev.status, 201);

  const getRev = await api('/api/v1/reviews');
  assert.equal(getRev.status, 200);
  assert.ok(getRev.data.reviews.some((r) => r.user_id === testUser.id));
});
