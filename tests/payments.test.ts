import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTestApp, seedEvalActors, signWebhook, TEST_WEBHOOK_SECRET } from './helpers.js';

describe('M6 Payment webhook HMAC verification, replay protection & idempotency', () => {
  it('accepts valid signed webhook, rejects forged/replayed/wrong-amount, deduplicates repeats', async () => {
    const ctx = await createTestApp({ webhookToleranceSeconds: 300 });
    try {
      const { customers, restaurants } = await seedEvalActors(ctx, {
        riders: 1,
        restaurants: 1,
        customers: 1,
      });

      const orderRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${customers[0].token}`, 'idempotency-key': 'pay-test-1' },
        payload: {
          restaurant_id: restaurants[0].id,
          items: [{ name: 'Sushi Box', quantity: 1, unit_price: 25 }],
        },
      });
      const order = orderRes.json();

      const rawBody = JSON.stringify({
        id: 'evt_pay_001',
        type: 'payment.succeeded',
        data: { order_id: order.id, amount: order.total },
      });

      // 1. Missing signature -> 401
      const noSig = await ctx.app.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: { 'content-type': 'application/json' },
        payload: rawBody,
      });
      assert.equal(noSig.statusCode, 401);

      // 2. Forged signature (wrong secret) -> 401
      const forged = await ctx.app.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: {
          'content-type': 'application/json',
          'x-signature': signWebhook(rawBody, 'wrong_secret'),
        },
        payload: rawBody,
      });
      assert.equal(forged.statusCode, 401);
      assert.equal(forged.json().error.code, 'INVALID_SIGNATURE');

      // 3. Stale timestamp replay (10 minutes old) -> 401
      const staleTs = Math.floor(Date.now() / 1000) - 600;
      const replayed = await ctx.app.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: {
          'content-type': 'application/json',
          'x-signature': signWebhook(rawBody, TEST_WEBHOOK_SECRET, staleTs),
        },
        payload: rawBody,
      });
      assert.equal(replayed.statusCode, 401);
      assert.equal(replayed.json().error.code, 'WEBHOOK_TIMESTAMP_EXPIRED');

      // 4. Amount mismatch -> 400 (order stays PLACED / PENDING)
      const badAmountBody = JSON.stringify({
        id: 'evt_bad_amt',
        type: 'payment.succeeded',
        data: { order_id: order.id, amount: 1.0 },
      });
      const badAmt = await ctx.app.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: {
          'content-type': 'application/json',
          'x-signature': signWebhook(badAmountBody),
        },
        payload: badAmountBody,
      });
      assert.equal(badAmt.statusCode, 400);
      assert.equal(badAmt.json().error.code, 'PAYMENT_AMOUNT_MISMATCH');

      // 5. Valid webhook -> 200, order transitions PLACED -> ACCEPTED & PAID
      const valid = await ctx.app.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: {
          'content-type': 'application/json',
          'x-signature': signWebhook(rawBody),
        },
        payload: rawBody,
      });
      assert.equal(valid.statusCode, 200);
      assert.equal(valid.json().duplicate, false);
      assert.equal(valid.json().order_status, 'ACCEPTED');
      assert.equal(valid.json().payment_status, 'PAID');

      // 6. Duplicate webhook delivery (same event id) -> 200 idempotent duplicate: true
      const dup = await ctx.app.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: {
          'content-type': 'application/json',
          'x-signature': signWebhook(rawBody),
        },
        payload: rawBody,
      });
      assert.equal(dup.statusCode, 200);
      assert.equal(dup.json().duplicate, true);
    } finally {
      await ctx.shutdown();
    }
  });
});
