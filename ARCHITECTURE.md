# Tomato Live — Architecture

## 1. System Diagram

```mermaid
flowchart LR
  Client[Clients / Eval Suite] --> API[Fastify HTTP API]
  API --> Auth[JWT Auth & Role Guards]
  API --> RL[Sliding-Window Rate Limiter]
  API --> Orders[Orders Service]
  API --> Payments[Payment Webhook HMAC]
  API --> Riders[Riders Service]
  API --> Support[Grounded AI Support]
  API --> SSE[SSE Live Tracking Gateway]

  Orders -- "Same BEGIN IMMEDIATE tx" --> DB[(SQLite: node:sqlite)]
  Orders -- "Enqueue DISPATCH_ORDER" --> Queue[(dispatch_jobs table)]
  Payments --> DB
  Riders -- "O(1) upsert" --> Geo[GridGeoStore ~1.1 km cells]
  Riders -- "Write-behind batch flush" --> DB
  Riders -- "ETA recompute" --> Bus[EventBus]

  Queue --> Worker[Async Dispatch Worker]
  Worker --> Geo
  Worker --> DB
  Worker --> Bus

  Bus --> SSE
  Support --> Tools[Read-Only Support Tools]
  Tools --> DB
  Tools --> Geo
```

## 2. Core Modules

| Module | Path | Responsibility |
| --- | --- | --- |
| App bootstrap | `src/app.ts`, `src/server.ts` | Fastify setup, raw body capture for HMAC, CORS, OpenAPI/Swagger at `/docs`, lifecycle & graceful shutdown |
| Config | `src/config.ts` | Typed environment config (`PORT`, `DATABASE_PATH` defaulting to `/tmp/tomato.sqlite` on serverless, `ENABLE_EVAL_HOOKS`, webhook secret, dispatch/rate-limit tuning) |
| Database | `src/db/database.ts`, `src/db/schema.ts` | Built-in `node:sqlite` (`DatabaseSync`), WAL mode, foreign keys, `BEGIN IMMEDIATE` transaction helper with nested savepoints |
| Geo & ETA | `src/geo/geoStore.ts`, `src/geo/eta.ts` | Spatial grid index (`0.01°` ≈ 1.1 km buckets), nearest-rider radius search, Haversine ETA estimation |
| Event bus | `src/events/eventBus.ts` | In-process pub/sub for order status updates, rider location updates, offer updates, and dispatch worker nudges |
| Orders | `src/modules/orders/*` | Idempotent `POST /api/orders` (`Idempotency-Key` + request hash), strict state machine, atomic enqueue on `READY` |
| Dispatch | `src/modules/dispatch/*` | Persistent `dispatch_jobs` queue, async worker loop, 30s offer expiry & re-offer, surge-aware radius expansion, 2-order route batching |
| Riders | `src/modules/riders/*` | 5s GPS ping ingestion, write-behind batched DB flush (1s / 100 pings), 60s offline sweep, atomic offer accept |
| Payments | `src/modules/payments/*` | HMAC-SHA256 `X-Signature` verification, ±300s replay tolerance, event deduplication via `payment_events` |
| Realtime SSE | `src/modules/orders/orders.routes.ts` | `GET /api/orders/:id/track` SSE stream (`snapshot`, `order.status`, `rider.location`, `offer.update`) |
| AI Support & Ops | `src/modules/support/*`, `src/modules/ops/*` | Read-only tool-calling agent (optional Gemini phrasing fallback), delay reason classification, health/readiness/metrics/surge endpoints |

## 3. Data Model (`src/db/schema.ts`)

| Table | Purpose | Key Constraints / Indexes |
| --- | --- | --- |
| `users` | Auth accounts | `email UNIQUE`, role CHECK (`customer`, `restaurant`, `rider`, `admin`) |
| `restaurants` | Pickup locations & prep time | FK `owner_id -> users(id)` |
| `riders` | Rider state, capacity & last GPS | `CHECK (active_order_count >= 0)`, `CHECK (active_order_count <= capacity)`, `idx_riders_online` |
| `rider_locations` | Historical GPS trail (batch-flushed) | `idx_rider_locations_rider_time` |
| `orders` | Order lifecycle & pricing | Status & payment CHECKs, optimistic `version`, `batch_id`, FK to `restaurants` & `riders` |
| `order_events` | Immutable transition audit log | `idx_order_events_order` |
| `idempotency_keys` | Safe order creation retries | Composite PK `(actor_id, idempotency_key)`, SHA-256 `request_hash` |
| `offers` | Dispatch offers to riders | Partial unique index `idx_one_pending_offer_per_order` (`WHERE status = 'PENDING'`), expiry index |
| `dispatch_jobs` | Durable async work queue | Partial unique index `idx_one_active_dispatch_job_per_order`, ready/priority index |
| `payment_events` | Webhook deduplication ledger | PK `event_id` |
| `support_logs` | Grounded AI support audit trail | Stores tool calls, provider, delay classification |

## 4. Concurrency & Safety Invariants

1. **No double assignment:**
   - Partial unique index guarantees at most **one** `PENDING` offer per order.
   - `acceptOffer` runs inside `BEGIN IMMEDIATE` and atomically executes conditional `UPDATE orders ... WHERE id = ? AND assigned_rider_id IS NULL AND status = 'READY'`.
2. **No rider over-capacity:**
   - Conditional `UPDATE riders SET active_order_count = active_order_count + 1 WHERE id = ? AND active_order_count < capacity` paired with SQLite `CHECK (active_order_count <= capacity)`.
   - If either guard updates `0` rows, the entire transaction rolls back and returns `409 Conflict`.
3. **Late accept after 30s timeout:**
   - Offer TTL is enforced both by the background sweeper and synchronously on accept (`expires_at_ms <= nowMs`). Late accepts mark the offer `EXPIRED`, trigger re-dispatch excluding the timed-out rider, and return `409 Conflict`.
4. **Payment integrity:**
   - Raw JSON body captured before JSON parsing so HMAC-SHA256 compares the exact signed payload (`<timestamp>.<rawBody>`), rejecting forged signatures, timestamps outside ±300s, mismatched amounts, and duplicate `event_id`s.

## 5. Key Trade-Offs & Production Scaling Path

| Area | Current Choice | Why | Scale-Out Path (Multi-Node) |
| --- | --- | --- | --- |
| Database | Built-in SQLite (`node:sqlite`, WAL) | Zero external infra, fast single-node `BEGIN IMMEDIATE` serialization, zero native compilation | PostgreSQL + PostGIS with row-level locks (`SELECT ... FOR UPDATE SKIP LOCKED`) |
| Dispatch queue | SQLite `dispatch_jobs` table | Transactional outbox — enqueuing on `READY` commits atomically with the order status update | Redis Streams / BullMQ or SQS with transactional outbox relay |
| Geo index | In-memory `GridGeoStore` | O(1) cell upserts and low-latency radius scans for 5s GPS pings | Redis GEO (`GEOADD` / `GEOSEARCH`) shared across replicas |
| Realtime pub/sub | In-process `EventBus` + SSE | Simple HTTP/1.1+ streaming with Bearer or `?token=` auth and automatic snapshot | Redis Pub/Sub or Kafka fanout across gateway pods |
| Location persistence | Write-behind batch flush (1s / 100 pings) | Eliminates per-ping disk fsync while keeping live ETA updates immediate | Kafka ingestion + TimescaleDB/ClickHouse batch writer |
| Hosting | Docker / Render recommended; serverless supported via `/tmp` SQLite | Persistent container keeps background worker & SSE state warm continuously | Stateless containers + managed Postgres/Redis |
