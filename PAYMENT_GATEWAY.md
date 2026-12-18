# Payment Gateway Architecture & Setup Guide

EliteFitness implements an industry-standard **two-step PaymentIntent state machine** inside `services/store-service/src/services/paymentService.js`, supporting **both Store Orders and Gym Memberships** across two modes:

1. **Live/Test Stripe Mode** (when `STRIPE_SECRET_KEY` is configured in `.env`)
2. **Cryptographically Signed Sandbox Gateway** (UPI / QR / Test Card — active automatically with zero external keys)

---

## How the Payment Flow Works (End-to-End)

```text
Client (checkout.html / memberships.html)
  │
  │ 1. POST /api/v1/payments/create-intent  (items + idempotencyKey)
  ▼
Store Service (:5002)
  │ • Looks up authoritative prices in MySQL (never trusts client total!)
  │ • Checks stock availability
  │ • Inserts pending order + payment_transactions (status = 'intent_created')
  │ • Either creates Stripe PaymentIntent OR signs an HMAC-SHA256 clientSecret
  ▼
Returns { paymentIntentId, clientSecret, amount, gateway, upiDeepLink }
  │
  │ 2. User authorizes payment (UPI VPA / QR / Card / Stripe)
  │    POST /api/v1/payments/confirm { paymentIntentId, clientSecret, paymentProof }
  ▼
Store Service (:5002)
  │ • Verifies Stripe PaymentIntent status OR verifies HMAC-SHA256 signature
  │ • Idempotency guard: if already 'succeeded', returns existing receipt safely
  │ • Opens MySQL transaction with SELECT ... FOR UPDATE row locks
  │ • Decrements store_products.quantity & creates inventory_alerts if low
  │ • Marks order 'paid' & transaction 'succeeded'
  │ • If reference_type === 'membership', calls Auth Service (:5001) to activate plan
  ▼
Returns verified itemized receipt
```

### Security Properties Demonstrated
- **No Client Price Tampering**: Totals are always recomputed from MySQL `store_products.price` or `membership_plans.price_monthly`.
- **Idempotency Keys**: Retrying the same checkout request returns the original intent without creating duplicate orders or double-charging.
- **Cryptographic Verification**: Sandbox intents use `HMAC-SHA256` (`PAYMENT_SIGNING_SECRET`); Stripe webhooks verify `stripe-signature` via `stripe.webhooks.constructEvent`.
- **Concurrency Safety**: Stock checks and decrements execute inside `REPEATABLE READ` / `SELECT ... FOR UPDATE` MySQL transactions to prevent overselling under concurrent checkouts.

---

## Enabling Real Stripe Test Mode (Optional)
1. Create a free Stripe developer account and switch to **Test Mode**.
2. Add your keys to `.env`:
   ```env
   STRIPE_SECRET_KEY=sk_test_...
   STRIPE_PUBLISHABLE_KEY=pk_test_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   ```
3. (Local webhook testing) Run `stripe listen --forward-to localhost:5000/api/v1/payments/webhook`.
4. Restart `npm run dev` — `/api/v1/payments/config` will automatically advertise `stripeEnabled: true`.
