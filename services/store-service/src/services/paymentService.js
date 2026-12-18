const crypto = require('crypto');
const Stripe = require('stripe');
const storeRepo = require('../repositories/storeRepo');
const { config } = require('../../../shared/config');
const { callService } = require('../../../shared/httpClient');
const { ValidationError, NotFoundError, ConflictError } = require('../../../shared/errors');

const stripeClient = config.payment.stripeSecretKey ? new Stripe(config.payment.stripeSecretKey) : null;

function getGatewayModeInfo() {
  return {
    stripeEnabled: Boolean(stripeClient),
    publishableKey: config.payment.stripePublishableKey || null,
    supportedMethods: stripeClient
      ? ['stripe', 'sandbox_upi', 'sandbox_card', 'sandbox_qr']
      : ['sandbox_upi', 'sandbox_card', 'sandbox_qr'],
    defaultGateway: stripeClient ? 'stripe' : 'sandbox_upi',
  };
}

function signSandboxIntent(intentId, amount, referenceType, referenceId) {
  return crypto
    .createHmac('sha256', config.security.paymentSigningSecret)
    .update(`${intentId}:${Number(amount).toFixed(2)}:${referenceType}:${referenceId}`)
    .digest('hex');
}

function verifySandboxSignature(intentId, amount, referenceType, referenceId, providedSecret) {
  const expected = signSandboxIntent(intentId, amount, referenceType, referenceId);
  if (!providedSecret) return false;
  const bufA = Buffer.from(expected);
  const bufB = Buffer.from(String(providedSecret));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function createStoreCheckoutIntent({
  user,
  email,
  address,
  items,
  gateway = 'auto',
  idempotencyKey,
}) {
  const key = idempotencyKey || `ord_${user?.id || 'guest'}_${crypto.randomUUID()}`;
  const existingTx = await storeRepo.findPaymentByIdempotency(key);
  if (existingTx) {
    return {
      idempotentReplay: true,
      orderId: existingTx.reference_id,
      paymentIntentId: existingTx.gateway_intent_id,
      gateway: existingTx.gateway,
      amount: Number(existingTx.amount),
      currency: existingTx.currency,
      status: existingTx.status,
      clientSecret: existingTx.signature_hash,
      publishableKey: config.payment.stripePublishableKey || null,
    };
  }

  const chosenGateway =
    gateway === 'auto'
      ? stripeClient
        ? 'stripe'
        : 'sandbox_upi'
      : gateway;

  if (chosenGateway === 'stripe' && !stripeClient) {
    throw new ValidationError('Stripe is not configured on this server (STRIPE_SECRET_KEY missing). Use sandbox_upi, sandbox_card, or sandbox_qr.');
  }

  // Compute authoritative total from MySQL first via pre-check
  const stockCheck = await storeRepo.checkStock(items);
  const missingOrInsufficient = stockCheck.filter((s) => !s.product_id || s.available < s.requested);
  if (missingOrInsufficient.length > 0) {
    throw new ValidationError('Some items are unavailable or out of stock', missingOrInsufficient);
  }
  const serverAmount = Number(
    stockCheck.reduce((sum, s) => sum + s.unit_price * s.requested, 0).toFixed(2)
  );

  let gatewayIntentId;
  let clientSecret;

  if (chosenGateway === 'stripe') {
    const intent = await stripeClient.paymentIntents.create(
      {
        amount: Math.round(serverAmount * 100),
        currency: 'inr',
        receipt_email: email,
        metadata: {
          referenceType: 'store_order',
          userId: String(user?.id || ''),
        },
        automatic_payment_methods: { enabled: true },
      },
      { idempotencyKey: key }
    );
    gatewayIntentId = intent.id;
    clientSecret = intent.client_secret;
  } else {
    gatewayIntentId = `pi_ef_${crypto.randomBytes(12).toString('hex')}`;
    clientSecret = null; // computed once orderId is known
  }

  const { orderId, totalPrice, items: resolvedItems } = await storeRepo.createPendingOrderAndIntent({
    userId: user?.id || null,
    email,
    address,
    items,
    gateway: chosenGateway,
    gatewayIntentId,
    idempotencyKey: key,
    signatureHash: clientSecret,
    metadataJson: { source: 'store_checkout' },
  });

  if (chosenGateway !== 'stripe') {
    clientSecret = signSandboxIntent(gatewayIntentId, totalPrice, 'store_order', orderId);
    await storeRepo.pool.query(
      'UPDATE payment_transactions SET signature_hash = ? WHERE gateway_intent_id = ?',
      [clientSecret, gatewayIntentId]
    );
  }

  return {
    idempotentReplay: false,
    orderId,
    paymentIntentId: gatewayIntentId,
    gateway: chosenGateway,
    amount: totalPrice,
    currency: 'INR',
    status: 'intent_created',
    clientSecret,
    publishableKey: chosenGateway === 'stripe' ? config.payment.stripePublishableKey : null,
    items: resolvedItems,
    upiDeepLink:
      chosenGateway === 'sandbox_upi' || chosenGateway === 'sandbox_qr'
        ? `upi://pay?pa=elitefitness@upi&pn=EliteFitness&am=${totalPrice.toFixed(2)}&cu=INR&tn=${gatewayIntentId}`
        : null,
  };
}

async function createMembershipPaymentIntent({
  user,
  referenceType,
  referenceId,
  amount,
  currency = 'INR',
  description,
  gateway = 'auto',
  idempotencyKey,
}) {
  const key = idempotencyKey || `mem_${user.id}_${referenceId}_${crypto.randomUUID()}`;
  const existing = await storeRepo.findPaymentByIdempotency(key);
  if (existing) {
    return {
      idempotentReplay: true,
      paymentIntentId: existing.gateway_intent_id,
      gateway: existing.gateway,
      amount: Number(existing.amount),
      currency: existing.currency,
      status: existing.status,
      clientSecret: existing.signature_hash,
      publishableKey: config.payment.stripePublishableKey || null,
    };
  }

  const chosenGateway =
    gateway === 'auto'
      ? stripeClient
        ? 'stripe'
        : 'sandbox_upi'
      : gateway;

  if (chosenGateway === 'stripe' && !stripeClient) {
    throw new ValidationError('Stripe is not configured; choose sandbox_upi, sandbox_card, or sandbox_qr');
  }

  let gatewayIntentId;
  let clientSecret;

  if (chosenGateway === 'stripe') {
    const intent = await stripeClient.paymentIntents.create(
      {
        amount: Math.round(Number(amount) * 100),
        currency: currency.toLowerCase(),
        receipt_email: user.email,
        description,
        metadata: { referenceType, referenceId: String(referenceId), userId: String(user.id) },
        automatic_payment_methods: { enabled: true },
      },
      { idempotencyKey: key }
    );
    gatewayIntentId = intent.id;
    clientSecret = intent.client_secret;
  } else {
    gatewayIntentId = `pi_ef_${crypto.randomBytes(12).toString('hex')}`;
    clientSecret = signSandboxIntent(gatewayIntentId, amount, referenceType, referenceId);
  }

  await storeRepo.recordStandalonePaymentIntent({
    idempotencyKey: key,
    referenceType,
    referenceId,
    userId: user.id,
    userEmail: user.email,
    gateway: chosenGateway,
    gatewayIntentId,
    amount,
    currency,
    signatureHash: clientSecret,
    metadataJson: { description },
  });

  return {
    idempotentReplay: false,
    paymentIntentId: gatewayIntentId,
    gateway: chosenGateway,
    amount: Number(amount),
    currency,
    status: 'intent_created',
    clientSecret,
    publishableKey: chosenGateway === 'stripe' ? config.payment.stripePublishableKey : null,
    upiDeepLink:
      chosenGateway === 'sandbox_upi' || chosenGateway === 'sandbox_qr'
        ? `upi://pay?pa=elitefitness@upi&pn=EliteFitness&am=${Number(amount).toFixed(2)}&cu=INR&tn=${gatewayIntentId}`
        : null,
  };
}

async function confirmPayment({ paymentIntentId, clientSecret, paymentProof = {}, requestId }) {
  const tx = await storeRepo.findPaymentByIntentId(paymentIntentId);
  if (!tx) {
    throw new NotFoundError('Payment intent not found');
  }

  if (tx.status === 'succeeded') {
    return {
      alreadyConfirmed: true,
      transaction: tx,
      referenceType: tx.reference_type,
      referenceId: tx.reference_id,
    };
  }

  // Gateway verification
  if (tx.gateway === 'stripe') {
    if (!stripeClient) throw new ValidationError('Stripe client unavailable');
    const stripeIntent = await stripeClient.paymentIntents.retrieve(paymentIntentId);
    if (stripeIntent.status !== 'succeeded') {
      throw new ConflictError(`Stripe payment not completed yet (status: ${stripeIntent.status})`);
    }
  } else {
    // Cryptographically verify HMAC signature so client cannot forge confirmation
    const validSig = verifySandboxSignature(
      tx.gateway_intent_id,
      tx.amount,
      tx.reference_type,
      tx.reference_id,
      clientSecret
    );
    if (!validSig) {
      await storeRepo.markPaymentFailed(paymentIntentId, 'Invalid payment signature');
      throw new ValidationError('Invalid payment authorization signature');
    }

    if (tx.gateway === 'sandbox_upi') {
      const vpa = String(paymentProof.upiId || '').trim();
      if (!vpa || !/^[a-zA-Z0-9.\-_]{2,}@[a-zA-Z0-9]{2,}$/.test(vpa)) {
        throw new ValidationError('Please enter a valid UPI ID (example: alex@okaxis)');
      }
    } else if (tx.gateway === 'sandbox_card') {
      const last4 = String(paymentProof.cardLast4 || '').replace(/\D/g, '');
      if (last4.length !== 4) {
        throw new ValidationError('Card last 4 digits are required');
      }
    }
  }

  const result = await storeRepo.finalizeOrderPayment(paymentIntentId, {
    proofSummary: tx.gateway === 'sandbox_upi'
      ? { upiId: paymentProof.upiId }
      : tx.gateway === 'sandbox_card'
      ? { cardLast4: paymentProof.cardLast4 }
      : { verifiedBy: tx.gateway },
  });

  // If this payment was for a membership, notify Auth Service to activate it
  let membership = null;
  if (tx.reference_type === 'membership') {
    const resp = await callService(
      `${config.services.authUrl}/internal/memberships/${tx.reference_id}/activate`,
      {
        method: 'POST',
        requestId,
        body: { paymentReference: tx.gateway_intent_id },
      }
    );
    membership = resp.data;
  }

  const order = tx.reference_type === 'store_order' ? await storeRepo.getOrderById(tx.reference_id) : null;

  return {
    alreadyConfirmed: result.alreadyProcessed,
    transaction: result.transaction,
    referenceType: tx.reference_type,
    referenceId: tx.reference_id,
    order,
    membership,
  };
}

async function handleStripeWebhook(rawBody, signature, requestId) {
  if (!stripeClient || !config.payment.stripeWebhookSecret) {
    throw new ValidationError('Stripe webhook is not configured');
  }
  const event = stripeClient.webhooks.constructEvent(
    rawBody,
    signature,
    config.payment.stripeWebhookSecret
  );

  if (event.type === 'payment_intent.succeeded') {
    const intent = event.data.object;
    const tx = await storeRepo.findPaymentByIntentId(intent.id);
    if (tx && tx.status !== 'succeeded') {
      await storeRepo.finalizeOrderPayment(intent.id, { stripeEventId: event.id });
      if (tx.reference_type === 'membership') {
        await callService(
          `${config.services.authUrl}/internal/memberships/${tx.reference_id}/activate`,
          {
            method: 'POST',
            requestId,
            body: { paymentReference: intent.id },
          }
        );
      }
    }
  } else if (event.type === 'payment_intent.payment_failed') {
    const intent = event.data.object;
    await storeRepo.markPaymentFailed(intent.id, intent.last_payment_error?.message || 'Stripe failed');
  }

  return { received: true, type: event.type };
}

module.exports = {
  getGatewayModeInfo,
  createStoreCheckoutIntent,
  createMembershipPaymentIntent,
  confirmPayment,
  handleStripeWebhook,
};
