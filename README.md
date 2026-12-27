# Tomato — High-Concurrency Food Delivery Backend

Backend API built for **50,000 orders/day** in one city: idempotent order creation, strict order state machine, HMAC-SHA256 payment webhooks, high-frequency rider location ingestion with spatial grid indexing and 60s offline detection, an **asynchronous dispatch queue worker** with atomic double-assignment/capacity guards, real-time **SSE live tracking with dynamic ETA**, and **grounded AI support** with tool calls and ops delay classification.

Interactive OpenAPI docs are served at **`/docs`** (raw spec at **`/openapi.json`**).

## Architecture

```text
HTTP Request (Fastify)
  ├── Auth / Role Guards (HS256 JWT: customer | restaurant | rider | admin)
  ├── Sliding-Window Rate Limiter (separate budgets for location pings vs API)
  ├── Order API
  │     ├── POST /api/orders (Idempotency-Key + SHA-256 request hash)
  │     ├── POST /api/orders/:id/status (strict state machine)
  │     └── On READY -> enqueues dispatch job inside the SAME DB transaction
  ├── Payment Webhook API
  │     └── POST /api/payments/webhook (HMAC-SHA256, ±300s replay guard, idempotent)
  ├── Rider Location API
  │     └── POST /api/riders/:id/location
  │           ├── O(1) upsert into GridGeoStore (Redis-GEO-compatible interface)
  │           ├── Write-behind batched flush to SQLite (every 1s or 100 pings)
  │           └── Immediate ETA recompute & SSE broadcast to active orders
  ├── Async Dispatch Worker (outside HTTP lifecycle)
  │     ├── Claims jobs from persistent SQLite dispatch_jobs table
  │     ├── Sweeps expired offers (30s TTL) & re-offers to next nearest rider
  │     ├── Surge-aware radius expansion & priority boost (Bonus)
  │     └── 2-order route batching for riders with capacity >= 2 (Bonus)
  ├── Realtime SSE Gateway
  │     └── GET /api/orders/:id/track (snapshot, order.status, rider.location + ETA)
  └── Grounded AI Support Agent
        ├── POST /api/support/ask (real read-only tool calls, never invents status)
        └── GET /api/ops/delays (ops delay reason breakdown)
```

### Walkthrough Talking Points

#### 1. How double assignment and over-capacity are prevented
Four layers of defense work together inside a single **`BEGIN IMMEDIATE` SQLite transaction** (atomic, serialized writers across concurrent requests and workers):
1. **At most one live offer per order** — partial unique DB index:
   `CREATE UNIQUE INDEX idx_one_pending_offer_per_order ON offers(order_id) WHERE status = 'PENDING';`
2. **Atomic conditional order claim**:
   `UPDATE orders SET assigned_rider_id = ?, version = version + 1 WHERE id = ? AND assigned_rider_id IS NULL AND status = 'READY'`
3. **Atomic conditional rider capacity claim** + DB `CHECK (active_order_count <= capacity)`:
   `UPDATE riders SET active_order_count = active_order_count + 1 WHERE id = ? AND active_order_count < capacity`
4. If either guard affects `0` rows, the **entire transaction rolls back**, releasing the other claim cleanly and returning `409 Conflict`.

#### 2. What happens when a rider accepts after the 30-second timeout
- Every offer carries `expires_at_ms = created_at + 30_000`.
- The background `DispatchWorker` sweeps expired offers continuously and transitions them to `EXPIRED`, then immediately enqueues a re-dispatch job excluding timed-out riders so the **next nearest available rider** gets offered.
- If the slow rider calls `POST /api/riders/:id/offers/:offerId/accept` after expiry (even before the next sweeper tick!), `acceptOffer` checks `offer.expires_at_ms <= nowMs`, atomically marks it `EXPIRED`, triggers immediate re-dispatch, and rejects the late accept with **`409 Conflict` (`OFFER_EXPIRED`)**.

#### 3. How location writes scale
- Pings hit `GridGeoStore` (in-memory ~1.1 km grid buckets modeled after Redis GEO): **O(1)** upserts, moving a rider between bucket sets only when crossing a cell boundary.
- Database persistence uses a **write-behind batch buffer** flushed inside a single transaction every `1000ms` (or `100` entries), avoiding per-ping disk fsync bottlenecks.
- Active orders get **immediate** ETA recomputation and SSE fanout without waiting for DB flush.
- Scaling horizontally across multiple nodes replaces `GridGeoStore` with Redis GEO, `EventBus` with Redis Pub/Sub, and SQLite with PostgreSQL/PostGIS behind the same module interfaces.

## Quick Start

```bash
npm install
cp .env.example .env
npm run build
npm start
```

Open `http://localhost:3000/docs` for interactive Swagger/OpenAPI docs.

### Docker

```bash
docker compose up --build
```

## Required Contract & Test Hooks

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `POST /api/eval/actors` | None (when `ENABLE_EVAL_HOOKS=true`) | Seeds `riders`, `restaurants`, `customers` near `{lat, lng}` with `rider_capacity` and returns JWT tokens |
| `POST /api/orders` | Customer / Admin | Requires `Idempotency-Key` header; returns `{id, status, total, ...}` |
| `GET /api/orders/:id` | Owner / Assigned Rider / Admin | Full order JSON including `id`, `status`, `total`, `eta`, `rider_location`, `timeline` |
| `POST /api/orders/:id/status` | Role-checked | `PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED` (+ cancellation rules). `ACCEPTED` requires payment |
| `GET /api/orders/:id/track` | Owner / Rider / Admin (Bearer or `?token=`) | SSE stream emitting `snapshot`, `order.status`, `rider.location` (with live `eta_seconds`), `offer.update` |
| `POST /api/riders/:id/location` | Rider / Admin | High-frequency GPS ping; silent >60s marks rider offline |
| `GET /api/riders/:id/offers` | Rider / Admin | Returns `{"offers": [{"offer_id", "order_id", ...}]}` |
| `POST /api/riders/:id/offers/:offerId/accept` | Rider / Admin | Atomic accept with capacity, double-assignment, and timeout guards |
| `POST /api/payments/webhook` | `X-Signature` HMAC-SHA256 | `t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`; secret = `whsec_aiopen_r2_test` |
| `POST /api/support/ask` | Any authenticated actor | Grounded answers via real read-only tool calls + `delay_reason` |
| `GET /api/ops/delays` | Admin / Restaurant | Delay classification breakdown across active orders |
| `GET /api/ops/metrics` | Admin / Restaurant | Live queue depth, surge state, double-assignment & capacity invariants |
| `GET /api/ops/surge` | Public | Current surge multiplier and demand/supply ratio |
| `GET /docs` | Public | Interactive OpenAPI 3.0 documentation |

### Consistent Error Format

All errors return:
```json
{
  "error": {
    "code": "INVALID_TRANSITION",
    "message": "Cannot transition order from PLACED to READY",
    "details": {},
    "request_id": "req-1"
  }
}
```

## Bonus Features Implemented
1. **Route batching**: Automatically offers a second nearby order to an active rider with `capacity >= 2` when pickup/dropoff detour is small, linking both orders via `batch_id`.
2. **Surge-aware assignment**: Dynamically computes city demand-to-supply ratio (`NORMAL` → `ELEVATED` → `HIGH` → `CRITICAL`), expanding dispatch search radius, boosting queue priority, and adjusting delivery fee multiplier.
3. **Sliding-window rate limiting**: Per-identity sliding-window limiter with `X-RateLimit-*` and `Retry-After` headers, separating high-frequency `/location` pings from general API traffic.

## Verification

### Run integration tests (M1–M7 + dispatch races)
```bash
npm test
```

### Run load simulator (200 orders, 100 moving riders — or 300 orders)
Start the server in one terminal, then run:
```bash
npm run simulate -- --url http://localhost:3000 --orders 200 --riders 100
npm run simulate -- --url http://localhost:3000 --orders 300 --riders 100
```

## Environment Variables

See [`.env.example`](.env.example). Key deployment flags:
- `ENABLE_EVAL_HOOKS=true` — enables `POST /api/eval/actors`
- `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test` — HMAC-SHA256 webhook verification secret
- `JWT_SECRET` — secret used to sign/verify Bearer tokens
- `GEMINI_API_KEY` *(optional)* — enhances phrasing for `/api/support/ask` strictly from verified tool outputs; defaults to the built-in zero-hallucination deterministic tool-calling agent when unset
