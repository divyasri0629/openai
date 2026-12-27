import crypto from 'node:crypto';

/**
 * G2 Load & Concurrency Simulator
 *
 * Simulates N moving riders (default 100) pinging every 5s and M orders (default 200; pass --orders 300)
 * flowing through:
 *   POST /api/orders (Idempotency-Key)
 *   POST /api/payments/webhook (HMAC-SHA256 signed)
 *   POST /api/orders/:id/status (READY)
 *   GET  /api/riders/:id/offers
 *   POST /api/riders/:id/offers/:offerId/accept
 *   POST /api/orders/:id/status (PICKED_UP -> DELIVERED)
 *
 * Verifies zero double assignment and zero capacity violations via /api/ops/metrics.
 *
 * Usage:
 *   npx tsx scripts/simulator.ts --url http://localhost:3000 --orders 200 --riders 100
 */

function parseArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const BASE_URL = parseArg('url', process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const ORDER_COUNT = Number.parseInt(parseArg('orders', '200'), 10);
const RIDER_COUNT = Number.parseInt(parseArg('riders', '100'), 10);
const RESTAURANT_COUNT = Number.parseInt(parseArg('restaurants', '10'), 10);
const RIDER_CAPACITY = Number.parseInt(parseArg('capacity', '2'), 10);
const WEBHOOK_SECRET = parseArg('secret', process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test');
const CENTER = { lat: 12.9716, lng: 77.5946 };

function signWebhook(rawBody: string): string {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

async function reqJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data: data as T };
}

async function main() {
  const startedAt = Date.now();
  console.log(
    `[sim] Starting Tomato simulator against ${BASE_URL}: ${ORDER_COUNT} orders, ${RIDER_COUNT} riders, ${RESTAURANT_COUNT} restaurants (cap=${RIDER_CAPACITY})`,
  );

  // 1. Seed actors + admin token
  const actorsRes = await reqJson<{
    riders: Array<{ id: string; token: string; capacity: number }>;
    restaurants: Array<{ id: string; token: string }>;
    customers: Array<{ id: string; token: string }>;
  }>(`${BASE_URL}/api/eval/actors`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      riders: RIDER_COUNT,
      restaurants: RESTAURANT_COUNT,
      customers: Math.min(ORDER_COUNT, 100),
      near: CENTER,
      rider_capacity: RIDER_CAPACITY,
    }),
  });
  if (actorsRes.status !== 201) {
    throw new Error(`Failed to seed actors (${actorsRes.status}): ${JSON.stringify(actorsRes.data)}`);
  }
  const { riders, restaurants, customers } = actorsRes.data;

  const adminRes = await reqJson<{ token: string }>(`${BASE_URL}/api/eval/admin`, { method: 'POST' });
  const adminToken = adminRes.data.token;

  // 2. Track simulated rider positions & move them every 5s
  const riderPositions = riders.map((r, i) => {
    const angle = (i / Math.max(1, riders.length)) * Math.PI * 2;
    const dist = 0.005 + (i % 10) * 0.003;
    return {
      ...r,
      lat: CENTER.lat + Math.sin(angle) * dist,
      lng: CENTER.lng + Math.cos(angle) * dist,
      angle,
    };
  });

  const pingAllRiders = async () => {
    await Promise.all(
      riderPositions.map((rp) => {
        rp.angle += 0.08;
        rp.lat += Math.sin(rp.angle) * 0.0005;
        rp.lng += Math.cos(rp.angle) * 0.0005;
        return fetch(`${BASE_URL}/api/riders/${rp.id}/location`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${rp.token}`,
          },
          body: JSON.stringify({
            lat: rp.lat,
            lng: rp.lng,
            heading: Math.round(((rp.angle * 180) / Math.PI) % 360),
            speed_kmh: 24,
          }),
        }).catch(() => {});
      }),
    );
  };

  await pingAllRiders();
  const pingInterval = setInterval(() => void pingAllRiders(), 5000);

  // 3. Create, pay, and mark READY all orders in parallel batches
  const orderMap = new Map<string, { restToken: string; riderToken?: string; status: string }>();
  let createdCount = 0;
  let readyCount = 0;
  let acceptedOffers = 0;
  let deliveredCount = 0;

  const batchSize = 20;
  for (let i = 0; i < ORDER_COUNT; i += batchSize) {
    const slice = Array.from({ length: Math.min(batchSize, ORDER_COUNT - i) }, (_, k) => i + k);
    await Promise.all(
      slice.map(async (idx) => {
        const cust = customers[idx % customers.length];
        const rest = restaurants[idx % restaurants.length];
        const createRes = await reqJson<{ id: string; total: number }>(`${BASE_URL}/api/orders`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${cust.token}`,
            'idempotency-key': `sim-${startedAt}-${idx}`,
          },
          body: JSON.stringify({
            restaurant_id: rest.id,
            items: [{ name: 'Combo Meal', quantity: 1, unit_price: 12 + (idx % 10) }],
            dropoff: {
              lat: CENTER.lat + ((idx % 20) - 10) * 0.002,
              lng: CENTER.lng + ((Math.floor(idx / 20) % 20) - 10) * 0.002,
            },
          }),
        });
        if (createRes.status !== 201 && createRes.status !== 200) return;
        createdCount += 1;
        const order = createRes.data;

        const rawPay = JSON.stringify({
          id: `evt_sim_${startedAt}_${idx}`,
          type: 'payment.succeeded',
          data: { order_id: order.id, amount: order.total },
        });
        await fetch(`${BASE_URL}/api/payments/webhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-signature': signWebhook(rawPay) },
          body: rawPay,
        });

        const readyRes = await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${rest.token}` },
          body: JSON.stringify({ status: 'READY' }),
        });
        if (readyRes.ok) {
          readyCount += 1;
          orderMap.set(order.id, { restToken: rest.token, status: 'READY' });
        }
      }),
    );
  }

  console.log(`[sim] Created ${createdCount} orders (${readyCount} READY). Polling riders for offers...`);

  // 4. Rider offer acceptance & quick delivery loop until all orders delivered or timeout
  const deadline = Date.now() + 90_000;
  while (deliveredCount < readyCount && Date.now() < deadline) {
    await Promise.all(
      riders.map(async (r) => {
        const listRes = await reqJson<{ offers: Array<{ offer_id: string; order_id: string }> }>(
          `${BASE_URL}/api/riders/${r.id}/offers`,
          { headers: { authorization: `Bearer ${r.token}` } },
        );
        const offers = listRes.data.offers ?? [];
        for (const off of offers) {
          const acc = await reqJson<{ already_accepted?: boolean }>(
            `${BASE_URL}/api/riders/${r.id}/offers/${off.offer_id}/accept`,
            { method: 'POST', headers: { authorization: `Bearer ${r.token}` } },
          );
          if (acc.status === 200 && !acc.data.already_accepted) {
            acceptedOffers += 1;
            const entry = orderMap.get(off.order_id);
            if (entry) {
              entry.riderToken = r.token;
              entry.status = 'ASSIGNED';
              const pu = await fetch(`${BASE_URL}/api/orders/${off.order_id}/status`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${r.token}` },
                body: JSON.stringify({ status: 'PICKED_UP' }),
              });
              if (pu.ok) {
                const del = await fetch(`${BASE_URL}/api/orders/${off.order_id}/status`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', authorization: `Bearer ${r.token}` },
                  body: JSON.stringify({ status: 'DELIVERED' }),
                });
                if (del.ok) {
                  entry.status = 'DELIVERED';
                  deliveredCount += 1;
                }
              }
            }
          }
        }
      }),
    );
    if (deliveredCount < readyCount) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  clearInterval(pingInterval);

  const metricsRes = await reqJson<{
    invariants: { double_assigned_orders: number; over_capacity_riders: number };
    worker_stats: Record<string, number>;
  }>(`${BASE_URL}/api/ops/metrics`, { headers: { authorization: `Bearer ${adminToken}` } });

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log('\n[sim] ===== SIMULATION SUMMARY =====');
  console.log(`Elapsed:               ${elapsedSec}s`);
  console.log(`Orders created/READY:  ${createdCount}/${readyCount}`);
  console.log(`Offers accepted:       ${acceptedOffers}`);
  console.log(`Orders delivered:      ${deliveredCount}`);
  console.log(`Double assignments:    ${metricsRes.data.invariants.double_assigned_orders}`);
  console.log(`Over-capacity riders:  ${metricsRes.data.invariants.over_capacity_riders}`);
  console.log(`Worker stats:          ${JSON.stringify(metricsRes.data.worker_stats)}`);

  if (metricsRes.data.invariants.double_assigned_orders > 0) {
    throw new Error('INVARIANT VIOLATION: double-assigned orders detected!');
  }
  if (metricsRes.data.invariants.over_capacity_riders > 0) {
    throw new Error('INVARIANT VIOLATION: over-capacity riders detected!');
  }
  if (deliveredCount !== readyCount) {
    throw new Error(`Incomplete delivery: ${deliveredCount}/${readyCount}`);
  }
}

main().catch((err) => {
  console.error('[sim] FAILED:', err);
  process.exit(1);
});
