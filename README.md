# EliteFitness — AI-Powered Intelligent Fitness & E-Commerce Microservices Ecosystem

EliteFitness transforms a traditional gym website into a production-structured **4-service Node.js + Express + MySQL microservices ecosystem** featuring an API Gateway, stateless JWT & RBAC authentication, an idempotent dual-mode Payment Gateway (Stripe + Signed Sandbox UPI/QR/Card), automated membership renewal reminders, inventory alerts, and 6 persistent AI-powered fitness modules.

---

## Architecture Overview

```text
Browser / Client
       │  (Single Origin: http://localhost:5000)
       ▼
┌──────────────────────────────────────────────────────────┐
│  API Gateway (:5000)  [services/gateway]                 │
│  • Static Frontend + OpenAPI (/api/docs)                 │
│  • Helmet Security Headers & CORS                        │
│  • Rate Limiting (Global, Auth, AI)                      │
│  • Edge JWT Verification & Internal Header Stripping     │
│  • Reverse Proxy + Aggregated /health                    │
└──────┬─────────────────────┬─────────────────────┬───────┘
       │ :5001               │ :5002               │ :5003
       ▼                     ▼                     ▼
┌──────────────┐     ┌──────────────┐     ┌──────────────────┐
│ Auth &       │     │ Store, Order │     │ Fitness & AI     │
│ Membership   │◄───►│ & Payment    │◄───►│ Intelligence     │
│ Service      │HTTP │ Gateway      │HTTP │ Service          │
└──────┬───────┘     └──────┬───────┘     └────────┬─────────┘
       │                     │                     │
       ▼                     ▼                     ▼
 user_registration       gym_store          elite_fitness_ai
   (MySQL DB)            (MySQL DB)            (MySQL DB)
```

For deep system design details, see [ARCHITECTURE.md](ARCHITECTURE.md) and [PAYMENT_GATEWAY.md](PAYMENT_GATEWAY.md).

---

## Quick Start

### 1. Prerequisites
- **Node.js** `v20+` (verified on `v22.14.0`)
- **MySQL 8.0** running locally

### 2. Install & Configure
```bash
npm install
copy .env.example .env
```
Edit `.env` and fill in your MySQL `DB_PASSWORD` plus secure random secrets for `JWT_SECRET`, `INTERNAL_SERVICE_KEY`, and `PAYMENT_SIGNING_SECRET`.

Optional integrations in `.env`:
- **LLM AI Mode**: Set `GEMINI_API_KEY` (Google Gemini) or `OPENAI_API_KEY` (OpenAI-compatible). If omitted, the backend transparently runs its deterministic **Algorithmic Fitness Engine** (`generationMode: "algorithmic_engine"`).
- **Stripe Mode**: Set `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, and `STRIPE_WEBHOOK_SECRET`. If omitted, the **Cryptographically Signed Sandbox Gateway** (UPI / QR / Card) activates automatically with full idempotency and HMAC verification.

### 3. Backup, Migrate & Seed MySQL
All existing records in `user_registration` and `gym_store` are preserved in place:
```bash
npm run backup
npm run migrate
npm run seed
```

### 4. Start All 4 Microservices
```bash
npm run dev
```
This boots:
- **API Gateway**: `http://localhost:5000` (Open `http://localhost:5000/index.html` and `http://localhost:5000/api-docs.html`)
- **Auth & Membership Service**: `http://localhost:5001`
- **Store & Payment Gateway Service**: `http://localhost:5002`
- **Fitness & AI Intelligence Service**: `http://localhost:5003`

### 5. Run End-to-End Automated Tests
```bash
npm test
```

---

## Key Features Implemented

### Backend Engineering
- **True Database-per-Service Isolation**: `user_registration` (`:5001`), `gym_store` (`:5002`), and `elite_fitness_ai` (`:5003`)—services communicate strictly via authenticated internal HTTP APIs (`x-internal-key`).
- **Stateless JWT + `httpOnly` Cookie Auth & RBAC**: Role-based access (`user` / `admin`) verified at the Gateway edge and enforced on downstream endpoints.
- **Zod Input Validation & Centralized Error Handling**: Structured `{ success, error: { code, message, details }, requestId }` responses across all services.
- **Transactional Inventory & Payment Integrity**: Server-computed prices from MySQL, `SELECT ... FOR UPDATE` row locking, idempotency keys, HMAC-SHA256 / Stripe signature verification, and automatic `inventory_alerts`.
- **Automated Workflows**: Background membership renewal reminder scheduler (`auth-service`) and OpenAPI 3.0 documentation (`/api/docs`).

### AI & Fitness Modules
1. **AI Personal Fitness Coach** (`ai-coach.html`) — Multi-turn persistent conversations aware of user profile, active plans, workout logs, and live store inventory.
2. **AI Workout Generator** (`workouts.html`) — Custom daily splits by goal, experience, equipment, duration, days/week, and target muscles, grounded in the database exercise catalog.
3. **AI Nutrition Assistant** (`nutrition.html`) — Extends the Mifflin-St Jeor equation into goal-calibrated macro plans and customizable 4-meal schedules with non-medical wellness disclaimers.
4. **AI E-Commerce Recommendations** (`store.html`) — Goal-matched product discovery over live in-stock MySQL inventory with explanations + related products.
5. **AI Progress Analyst & Weekly Reports** (`dashboard.html`) — Interactive Chart.js visualizations, consistency scores, measurement deltas, adaptive adjustments, and achievement badges.
6. **AI Natural-Language Smart Search** (`index.html`) — Parses natural-language queries across exercises, store products, and membership tiers.

---

## Demo Workflow
1. Visit `http://localhost:5000/form.html` to register a user (or log in via `http://localhost:5000/login.html`).
2. Try **Smart Search** on `index.html` (e.g., *"Show me workouts for building chest muscles"*).
3. Update your fitness profile & generate a plan on `workouts.html` and `nutrition.html`.
4. Log a workout & body check-in on `dashboard.html` to view Chart.js analytics and unlock badges.
5. Chat with your context-aware coach on `ai-coach.html`.
6. Subscribe to a membership (`memberships.html`) or purchase in-stock items (`store.html` → `checkout.html`) using the Payment Gateway, then view receipts in `orders.html`.
7. Log in as an `admin` user and visit `admin.html` to inspect KPIs, resolve low-stock alerts, restock products, and trigger membership renewal reminders.
