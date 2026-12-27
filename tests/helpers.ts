import { buildApp, TomatoAppContext } from '../src/app.js';
import { AppConfig } from '../src/config.js';
import { computeWebhookHmac } from '../src/modules/payments/webhook.js';

export const TEST_WEBHOOK_SECRET = 'whsec_aiopen_r2_test';
export const TEST_CENTER = { lat: 12.9716, lng: 77.5946 };

export async function createTestApp(overrides: Partial<AppConfig> = {}): Promise<TomatoAppContext> {
  return buildApp({
    databasePath: ':memory:',
    nodeEnv: 'test',
    jwtSecret: 'test_jwt_secret_for_tomato',
    paymentWebhookSecret: TEST_WEBHOOK_SECRET,
    enableEvalHooks: true,
    rateLimitEnabled: false,
    offerTtlMs: 30_000,
    ...overrides,
  });
}

export interface EvalActorsResponse {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}

export async function seedEvalActors(
  ctx: TomatoAppContext,
  opts: { riders: number; restaurants: number; customers: number; rider_capacity?: number; near?: { lat: number; lng: number } },
): Promise<EvalActorsResponse> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/eval/actors',
    payload: {
      riders: opts.riders,
      restaurants: opts.restaurants,
      customers: opts.customers,
      near: opts.near ?? TEST_CENTER,
      rider_capacity: opts.rider_capacity ?? 2,
    },
  });
  if (res.statusCode !== 201) {
    throw new Error(`seedEvalActors failed (${res.statusCode}): ${res.body}`);
  }
  return res.json() as EvalActorsResponse;
}

export function signWebhook(
  rawBody: string,
  secret: string = TEST_WEBHOOK_SECRET,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const v1 = computeWebhookHmac(secret, timestampSeconds, rawBody);
  return `t=${timestampSeconds},v1=${v1}`;
}

export async function createAndPayOrder(
  ctx: TomatoAppContext,
  customerToken: string,
  restaurantId: string,
  idempotencyKey: string,
  opts: { unit_price?: number; quantity?: number; dropoff?: { lat: number; lng: number } } = {},
) {
  const createRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: {
      authorization: `Bearer ${customerToken}`,
      'idempotency-key': idempotencyKey,
    },
    payload: {
      restaurant_id: restaurantId,
      items: [{ name: 'Masala Dosa', quantity: opts.quantity ?? 1, unit_price: opts.unit_price ?? 12.5 }],
      dropoff: opts.dropoff ?? { lat: TEST_CENTER.lat + 0.015, lng: TEST_CENTER.lng + 0.012 },
    },
  });
  if (createRes.statusCode !== 201 && createRes.statusCode !== 200) {
    throw new Error(`Order create failed (${createRes.statusCode}): ${createRes.body}`);
  }
  const order = createRes.json() as { id: string; status: string; total: number };

  const payBody = JSON.stringify({
    id: `evt_${idempotencyKey}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  const payRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/payments/webhook',
    headers: {
      'content-type': 'application/json',
      'x-signature': signWebhook(payBody),
    },
    payload: payBody,
  });
  if (payRes.statusCode !== 200) {
    throw new Error(`Payment webhook failed (${payRes.statusCode}): ${payRes.body}`);
  }
  return order;
}
