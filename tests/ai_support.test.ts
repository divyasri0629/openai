import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAndPayOrder, createTestApp, seedEvalActors } from './helpers.js';

describe('M7 Grounded AI support agent & ops delay classifier', () => {
  it('answers using real tool calls and accurately classifies delay reasons', async () => {
    const ctx = await createTestApp();
    try {
      const { riders, restaurants, customers } = await seedEvalActors(ctx, {
        riders: 1,
        restaurants: 1,
        customers: 2,
      });

      const order = await createAndPayOrder(ctx, customers[0].token, restaurants[0].id, 'sup-1');

      // 1. Ask while ACCEPTED -> grounded answer cites ACCEPTED and invokes real tool calls
      const acceptedAsk = await ctx.app.inject({
        method: 'POST',
        url: '/api/support/ask',
        headers: { authorization: `Bearer ${customers[0].token}` },
        payload: { question: `Where is my order ${order.id}?` },
      });
      assert.equal(acceptedAsk.statusCode, 200);
      const body1 = acceptedAsk.json();
      assert.equal(body1.grounded_status, 'ACCEPTED');
      assert.match(body1.answer, /ACCEPTED/);
      assert.ok(body1.tool_calls.some((t: { tool: string }) => t.tool === 'get_order_status'));
      assert.ok(body1.tool_calls.some((t: { tool: string }) => t.tool === 'classify_delay_reason'));

      // 2. Move to READY, simulate an expired offer -> delay classified as OFFER_TIMEOUT_REASSIGNMENT
      await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${order.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'READY' },
      });
      await ctx.dispatchWorker.tick();
      ctx.dispatchWorker.sweepExpiredOffers(Date.now() + 35_000);

      const delayAsk = await ctx.app.inject({
        method: 'POST',
        url: '/api/support/ask',
        headers: { authorization: `Bearer ${customers[0].token}` },
        payload: { question: 'Why is it late?', order_id: order.id },
      });
      assert.equal(delayAsk.statusCode, 200);
      const body2 = delayAsk.json();
      assert.equal(body2.grounded_status, 'READY');
      assert.equal(body2.delay_reason, 'OFFER_TIMEOUT_REASSIGNMENT');
      assert.equal(body2.is_delayed, true);
      assert.match(body2.answer, /timed out/i);

      // 3. Another customer cannot inspect someone else's order via AI support
      const crossAccess = await ctx.app.inject({
        method: 'POST',
        url: '/api/support/ask',
        headers: { authorization: `Bearer ${customers[1].token}` },
        payload: { question: `Where is ${order.id}?` },
      });
      assert.equal(crossAccess.statusCode, 403);

      // 4. Non-existent order ID -> never invents a status
      const unknown = await ctx.app.inject({
        method: 'POST',
        url: '/api/support/ask',
        headers: { authorization: `Bearer ${customers[0].token}` },
        payload: { question: 'Where is order ord_doesnotexist999?' },
      });
      assert.equal(unknown.statusCode, 200);
      assert.equal(unknown.json().grounded_status, null);
      assert.equal(unknown.json().confidence, 'no_order_found');

      // 5. Ops delay endpoint classifies active orders
      const opsDelays = await ctx.app.inject({
        method: 'GET',
        url: '/api/ops/delays',
        headers: { authorization: `Bearer ${restaurants[0].token}` },
      });
      assert.equal(opsDelays.statusCode, 200);
      assert.equal(opsDelays.json().delayed_orders, 1);
      assert.equal(opsDelays.json().reason_counts.OFFER_TIMEOUT_REASSIGNMENT, 1);

      void riders;
    } finally {
      await ctx.shutdown();
    }
  });
});
