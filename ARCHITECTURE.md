# EliteFitness System Architecture

## 1. Why Microservices + API Gateway?
The original repository had two independent Node processes (`5000` and `5001`) that suffered from cross-database coupling (`5001` querying `gym_store` directly) and mismatched schemas. We evolved this into a clean **API Gateway + 3 Domain Microservices** architecture:

1. **API Gateway (`:5000`, `services/gateway`)**
   - Single public entry point serving the frontend and proxying `/api/v1/*`.
   - Strips any client-supplied `x-internal-key` / `x-user-*` headers, verifies the `Authorization: Bearer` JWT or `ef_token` `httpOnly` cookie, and injects signed internal headers when proxying downstream.
   - Enforces tiered `express-rate-limit` policies (global API, stricter `/api/v1/auth/*`, stricter `/api/v1/ai/*`).
   - Aggregates downstream `/health` checks and serves OpenAPI 3.0 docs (`/api/openapi.json` & `/api-docs.html`).

2. **Identity & Membership Service (`:5001`, `services/auth-service`, DB: `user_registration`)**
   - Owns `users`, `user_profiles`, `membership_plans`, `user_memberships`, `notifications`, and legacy `payments`.
   - Issues stateless JWTs signed with `JWT_SECRET` and runs a periodic renewal reminder worker for memberships expiring within 7 days.
   - Calls `store-service` over HTTP (`/internal/payments/create-intent`) to initiate membership payments.

3. **Store, Order & Payment Gateway Service (`:5002`, `services/store-service`, DB: `gym_store`)**
   - Owns `store_products`, `manual_orders`, `manual_order_items`, `payment_transactions`, `reviews`, and `inventory_alerts`.
   - Implements full server-side pricing, `SELECT ... FOR UPDATE` row-level inventory locking, idempotency keys, Stripe + Signed Sandbox UPI/QR/Card verification, and automated low-stock alert creation.
   - Notifies `auth-service` (`/internal/memberships/:id/activate`) when a membership payment succeeds.

4. **Fitness & AI Intelligence Service (`:5003`, `services/ai-fitness-service`, DB: `elite_fitness_ai`)**
   - Owns `exercises`, `workout_plans`, `workout_plan_days`, `workout_logs`, `nutrition_plans`, `meal_records`, `progress_logs`, `ai_conversations`, `ai_messages`, `badges`, `user_badges`, `weekly_reports`.
   - Fetches user profile context from `:5001` and live product inventory from `:5002` over authenticated HTTP (`x-internal-key`)—never via cross-schema SQL.
   - Wraps external LLM calls (`GEMINI_API_KEY` or `OPENAI_API_KEY`) with `AbortController` timeouts, Zod output validation, and a transparent `algorithmic_engine` fallback so AI failures never produce fabricated LLM claims.

## 2. Database Preservation Strategy
All migrations in `database/migrate.js` are **strictly additive**:
- `user_registration.users` (38 original rows) and `gym_store.store_products` (7 original rows), `manual_orders` (18 original rows), and `manual_order_items` (49 original rows) remain untouched in place.
- `database/backup.js` writes a JSON snapshot of all schemas prior to migration.
