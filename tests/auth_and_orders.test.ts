import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAndPayOrder, createTestApp, seedEvalActors } from './helpers.js';

describe('M1 Auth, validation, error envelope & M2 State machine + idempotency', () => {
  it('registers users, enforces JWT roles, and returns consistent error envelope', async () => {
    const ctx = await createTestApp();
    try {
      // Unauthenticated request -> 401 consistent error format
      const unauth = await ctx.app.inject({ method: 'GET', url: '/api/orders' });
      assert.equal(unauth.statusCode, 401);
      const unauthBody = unauth.json();
      assert.equal(unauthBody.error.code, 'UNAUTHORIZED');
      assert.equal(typeof unauthBody.error.message, 'string');

      // Register customer & restaurant
      const custReg = await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: 'alice@test.io', password: 'password123', name: 'Alice', role: 'customer' },
      });
      assert.equal(custReg.statusCode, 201);
      const cust = custReg.json();
      assert.ok(cust.token);

      const restReg = await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          email: 'bistro@test.io',
          password: 'password123',
          name: 'Bistro',
          role: 'restaurant',
          lat: 12.97,
          lng: 77.59,
        },
      });
      assert.equal(restReg.statusCode, 201);
      const rest = restReg.json();

      // Restaurant cannot create a customer order (403 FORBIDDEN)
      const forbidden = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${rest.token}`, 'idempotency-key': 'k-forbid' },
        payload: { restaurant_id: rest.id, items: [{ name: 'Pizza', quantity: 1, unit_price: 10 }] },
      });
      assert.equal(forbidden.statusCode, 403);
      assert.equal(forbidden.json().error.code, 'FORBIDDEN');

      // Validation error uses consistent envelope
      const badOrder = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${cust.token}`, 'idempotency-key': 'k-bad' },
        payload: { restaurant_id: rest.id, items: [] },
      });
      assert.equal(badOrder.statusCode, 400);
      assert.equal(badOrder.json().error.code, 'VALIDATION_ERROR');
      assert.ok(Array.isArray(badOrder.json().error.details.issues));

      // Login works with correct password and fails with wrong password
      const badLogin = await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'alice@test.io', password: 'wrong' },
      });
      assert.equal(badLogin.statusCode, 401);

      const goodLogin = await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'alice@test.io', password: 'password123' },
      });
      assert.equal(goodLogin.statusCode, 200);
      assert.ok(goodLogin.json().token);
    } finally {
      await ctx.shutdown();
    }
  });

  it('creates orders idempotently and rejects key reuse with different payload', async () => {
    const ctx = await createTestApp();
    try {
      const { customers, restaurants } = await seedEvalActors(ctx, {
        riders: 1,
        restaurants: 1,
        customers: 1,
      });
      const payload = {
        restaurant_id: restaurants[0].id,
        items: [{ name: 'Biryani', quantity: 2, unit_price: 15 }],
      };

      const first = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${customers[0].token}`, 'idempotency-key': 'idem-1' },
        payload,
      });
      assert.equal(first.statusCode, 201);
      const order1 = first.json();
      assert.ok(order1.id);
      assert.equal(order1.status, 'PLACED');
      assert.equal(typeof order1.total, 'number');

      const replay = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${customers[0].token}`, 'idempotency-key': 'idem-1' },
        payload,
      });
      assert.equal(replay.statusCode, 200);
      assert.equal(replay.headers['idempotency-replayed'], 'true');
      assert.equal(replay.json().id, order1.id);

      const conflict = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${customers[0].token}`, 'idempotency-key': 'idem-1' },
        payload: {
          restaurant_id: restaurants[0].id,
          items: [{ name: 'Burger', quantity: 1, unit_price: 8 }],
        },
      });
      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.json().error.code, 'IDEMPOTENCY_KEY_CONFLICT');

      // Missing Idempotency-Key -> 400
      const missingKey = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${customers[0].token}` },
        payload,
      });
      assert.equal(missingKey.statusCode, 400);
      assert.equal(missingKey.json().error.code, 'IDEMPOTENCY_KEY_REQUIRED');
    } finally {
      await ctx.shutdown();
    }
  });

  it('enforces strict state machine transitions and cancellation rules', async () => {
    const ctx = await createTestApp();
    try {
      const { customers, restaurants, riders } = await seedEvalActors(ctx, {
        riders: 1,
        restaurants: 1,
        customers: 1,
      });

      // Create unpaid order
      const createRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${customers[0].token}`, 'idempotency-key': 'sm-1' },
        payload: {
          restaurant_id: restaurants[0].id,
          items: [{ name: 'Paneer Tikka', quantity: 1, unit_price: 14 }],
        },
      });
      const unpaid = createRes.json();

      // Cannot accept before payment
      const acceptUnpaid = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${unpaid.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'ACCEPTED' },
      });
      assert.equal(acceptUnpaid.statusCode, 409);
      assert.equal(acceptUnpaid.json().error.code, 'PAYMENT_REQUIRED');

      // Cannot jump PLACED -> READY or PLACED -> DELIVERED
      const skipReady = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${unpaid.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'READY' },
      });
      assert.equal(skipReady.statusCode, 409);
      assert.equal(skipReady.json().error.code, 'INVALID_TRANSITION');

      // Customer can cancel a PLACED order
      const cancelRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${unpaid.id}/status`,
        headers: { authorization: `Bearer ${customers[0].token}` },
        payload: { status: 'CANCELLED', reason: 'Changed my mind' },
      });
      assert.equal(cancelRes.statusCode, 200);
      assert.equal(cancelRes.json().status, 'CANCELLED');

      // Terminal CANCELLED cannot transition to anything
      const revive = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${unpaid.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'ACCEPTED' },
      });
      assert.equal(revive.statusCode, 409);
      assert.equal(revive.json().error.code, 'INVALID_TRANSITION');

      // Full happy path: PLACED -> (webhook) ACCEPTED -> READY -> offer -> accept -> PICKED_UP -> DELIVERED
      const paid = await createAndPayOrder(ctx, customers[0].token, restaurants[0].id, 'sm-happy');
      const readyRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${paid.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'READY' },
      });
      assert.equal(readyRes.statusCode, 200);

      // Run async worker tick
      await ctx.dispatchWorker.tick();

      const offersRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/riders/${riders[0].id}/offers`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      const offers = offersRes.json().offers;
      assert.equal(offers.length, 1);
      assert.equal(offers[0].order_id, paid.id);

      const acceptOffer = await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/offers/${offers[0].offer_id}/accept`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      assert.equal(acceptOffer.statusCode, 200);

      const pickupRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${paid.id}/status`,
        headers: { authorization: `Bearer ${riders[0].token}` },
        payload: { status: 'PICKED_UP' },
      });
      assert.equal(pickupRes.statusCode, 200);
      assert.equal(pickupRes.json().status, 'PICKED_UP');

      // Customer cannot cancel once PICKED_UP
      const cancelPicked = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${paid.id}/status`,
        headers: { authorization: `Bearer ${customers[0].token}` },
        payload: { status: 'CANCELLED' },
      });
      assert.equal(cancelPicked.statusCode, 403);

      const deliverRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${paid.id}/status`,
        headers: { authorization: `Bearer ${riders[0].token}` },
        payload: { status: 'DELIVERED' },
      });
      assert.equal(deliverRes.statusCode, 200);
      assert.equal(deliverRes.json().status, 'DELIVERED');

      // Terminal DELIVERED cannot be cancelled
      const cancelDelivered = await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${paid.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'CANCELLED' },
      });
      assert.equal(cancelDelivered.statusCode, 409);

      // Rider capacity should be freed back to 0
      const profile = await ctx.app.inject({
        method: 'GET',
        url: `/api/riders/${riders[0].id}`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      assert.equal(profile.json().active_order_count, 0);
    } finally {
      await ctx.shutdown();
    }
  });
});
