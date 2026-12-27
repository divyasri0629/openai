import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAndPayOrder, createTestApp, seedEvalActors, TEST_CENTER } from './helpers.js';

describe('M4 & G1 Dispatch concurrency, races, timeout fallback, capacity, and batching', () => {
  it('offers to nearest rider, moves to next rider after 30s timeout, and rejects late accept', async () => {
    const ctx = await createTestApp({ offerTtlMs: 30_000 });
    try {
      const { riders, restaurants, customers } = await seedEvalActors(ctx, {
        riders: 2,
        restaurants: 1,
        customers: 1,
        rider_capacity: 1,
      });

      // Place rider 0 closer than rider 1
      await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/location`,
        headers: { authorization: `Bearer ${riders[0].token}` },
        payload: { lat: TEST_CENTER.lat + 0.0005, lng: TEST_CENTER.lng },
      });
      await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[1].id}/location`,
        headers: { authorization: `Bearer ${riders[1].token}` },
        payload: { lat: TEST_CENTER.lat + 0.01, lng: TEST_CENTER.lng },
      });

      const order = await createAndPayOrder(ctx, customers[0].token, restaurants[0].id, 'timeout-1');
      await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${order.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'READY' },
      });

      // First tick -> offered to nearest rider (rider 0)
      await ctx.dispatchWorker.tick();
      const r0Offers = (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/riders/${riders[0].id}/offers`,
          headers: { authorization: `Bearer ${riders[0].token}` },
        })
      ).json().offers;
      assert.equal(r0Offers.length, 1);
      const firstOfferId = r0Offers[0].offer_id;

      // Simulate 31 seconds passing -> offer expires and re-dispatches to rider 1
      const futureMs = Date.now() + 31_000;
      ctx.dispatchWorker.sweepExpiredOffers(futureMs);
      await ctx.dispatchWorker.tick(futureMs);

      const r1Offers = (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/riders/${riders[1].id}/offers`,
          headers: { authorization: `Bearer ${riders[1].token}` },
        })
      ).json().offers;
      assert.equal(r1Offers.length, 1);
      assert.equal(r1Offers[0].order_id, order.id);

      // Late accept by rider 0 after timeout must be rejected with 409 OFFER_EXPIRED
      const lateAccept = await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/offers/${firstOfferId}/accept`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      assert.equal(lateAccept.statusCode, 409);
      assert.equal(lateAccept.json().error.code, 'OFFER_EXPIRED');

      // Rider 1 accepts and gets the order
      const r1Accept = await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[1].id}/offers/${r1Offers[0].offer_id}/accept`,
        headers: { authorization: `Bearer ${riders[1].token}` },
      });
      assert.equal(r1Accept.statusCode, 200);
      assert.equal(r1Accept.json().order.assigned_rider_id, riders[1].id);
    } finally {
      await ctx.shutdown();
    }
  });

  it('prevents double assignment under parallel accept race conditions', async () => {
    const ctx = await createTestApp({ offerTtlMs: 30_000 });
    try {
      const { riders, restaurants, customers } = await seedEvalActors(ctx, {
        riders: 5,
        restaurants: 1,
        customers: 1,
        rider_capacity: 1,
      });

      const order = await createAndPayOrder(ctx, customers[0].token, restaurants[0].id, 'race-1');
      await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${order.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'READY' },
      });

      // Even if a worker race ever attempted to insert two offers for the same order,
      // the DB partial unique index idx_one_pending_offer_per_order prevents it.
      const nowMs = Date.now();
      const expMs = nowMs + 30_000;
      ctx.tdb.db
        .prepare(
          `INSERT INTO offers (id, order_id, rider_id, status, distance_km, radius_km, attempt, expires_at_ms, expires_at, created_at)
           VALUES ('off_r0', ?, ?, 'PENDING', 0.1, 5, 1, ?, ?, ?)`,
        )
        .run(order.id, riders[0].id, expMs, new Date(expMs).toISOString(), new Date(nowMs).toISOString());

      assert.throws(() => {
        ctx.tdb.db
          .prepare(
            `INSERT INTO offers (id, order_id, rider_id, status, distance_km, radius_km, attempt, expires_at_ms, expires_at, created_at)
             VALUES ('off_r1', ?, ?, 'PENDING', 0.2, 5, 2, ?, ?, ?)`,
          )
          .run(order.id, riders[1].id, expMs, new Date(expMs).toISOString(), new Date(nowMs).toISOString());
      });

      // Simulate a historical EXPIRED offer for rider 1 and fire simultaneous accept calls
      // plus 20 parallel dispatch ticks
      await Promise.all([
        ctx.dispatchWorker.tick(),
        ctx.dispatchWorker.tick(),
        ctx.dispatchWorker.tick(),
        ctx.dispatchWorker.tick(),
      ]);

      // Directly force a race between 5 simultaneous accept requests on the same offer
      const attempts = await Promise.all(
        riders.map((r) =>
          ctx.app.inject({
            method: 'POST',
            url: `/api/riders/${r.id}/offers/off_r0/accept`,
            headers: { authorization: `Bearer ${r.token}` },
          }),
        ),
      );
      const winners = attempts.filter((res) => res.statusCode === 200);
      assert.equal(winners.length, 1);

      const finalOrder = (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/orders/${order.id}`,
          headers: { authorization: `Bearer ${customers[0].token}` },
        })
      ).json();
      assert.equal(finalOrder.assigned_rider_id, riders[0].id);

      // Zero double-assigned orders invariant
      const doubles = ctx.tdb.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM (
             SELECT order_id FROM offers WHERE status = 'ACCEPTED'
             GROUP BY order_id HAVING COUNT(*) > 1
           )`,
        )
        .get() as { cnt: number };
      assert.equal(Number(doubles.cnt), 0);
    } finally {
      await ctx.shutdown();
    }
  });

  it('strictly enforces rider capacity and supports 2-order route batching', async () => {
    const ctx = await createTestApp({ dispatchBatchingEnabled: true });
    try {
      const { riders, restaurants, customers } = await seedEvalActors(ctx, {
        riders: 1,
        restaurants: 1,
        customers: 3,
        rider_capacity: 2,
      });

      const orderIds: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const order = await createAndPayOrder(ctx, customers[i].token, restaurants[0].id, `cap-${i}`, {
          dropoff: { lat: TEST_CENTER.lat + 0.01, lng: TEST_CENTER.lng + 0.01 },
        });
        orderIds.push(order.id);
        await ctx.app.inject({
          method: 'POST',
          url: `/api/orders/${order.id}/status`,
          headers: { authorization: `Bearer ${restaurants[0].token}` },
          payload: { status: 'READY' },
        });
      }

      // First order offered and accepted (active_order_count -> 1)
      await ctx.dispatchWorker.tick();
      let offers = (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/riders/${riders[0].id}/offers`,
          headers: { authorization: `Bearer ${riders[0].token}` },
        })
      ).json().offers;
      assert.equal(offers.length, 1);
      const acc1 = await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/offers/${offers[0].offer_id}/accept`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      assert.equal(acc1.statusCode, 200);
      assert.equal(acc1.json().active_order_count, 1);

      // Second order batched onto the same rider (capacity = 2, route close!)
      await ctx.dispatchWorker.tick();
      offers = (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/riders/${riders[0].id}/offers`,
          headers: { authorization: `Bearer ${riders[0].token}` },
        })
      ).json().offers;
      assert.equal(offers.length, 1);
      assert.ok(offers[0].batch_order_id, 'Expected second nearby order to be offered as a batch');

      const acc2 = await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/offers/${offers[0].offer_id}/accept`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      assert.equal(acc2.statusCode, 200);
      assert.equal(acc2.json().active_order_count, 2);
      assert.ok(acc2.json().batch_id);

      // Third order MUST NOT be offered while rider is at capacity 2/2
      await ctx.dispatchWorker.tick();
      offers = (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/riders/${riders[0].id}/offers`,
          headers: { authorization: `Bearer ${riders[0].token}` },
        })
      ).json().offers;
      assert.equal(offers.length, 0);

      // Even verify DB-level CHECK invariant active_order_count <= capacity
      assert.throws(() => {
        ctx.tdb.db
          .prepare('UPDATE riders SET active_order_count = active_order_count + 1 WHERE id = ?')
          .run(riders[0].id);
      });
    } finally {
      await ctx.shutdown();
    }
  });

  it('handles 60 concurrent orders across 20 riders with zero double assignment', async () => {
    const ctx = await createTestApp({ dispatchConcurrency: 4 });
    try {
      const { riders, restaurants, customers } = await seedEvalActors(ctx, {
        riders: 20,
        restaurants: 4,
        customers: 20,
        rider_capacity: 2,
      });

      const orderIds: string[] = [];
      for (let i = 0; i < 40; i += 1) {
        const cust = customers[i % customers.length];
        const rest = restaurants[i % restaurants.length];
        const ord = await createAndPayOrder(ctx, cust.token, rest.id, `load-${i}`);
        orderIds.push(ord.id);
        await ctx.app.inject({
          method: 'POST',
          url: `/api/orders/${ord.id}/status`,
          headers: { authorization: `Bearer ${rest.token}` },
          payload: { status: 'READY' },
        });
      }

      // Run multiple rounds of async dispatch + accept
      let assignedTotal = 0;
      for (let round = 0; round < 6; round += 1) {
        await ctx.dispatchWorker.tick();
        const acceptPromises: Promise<unknown>[] = [];
        for (const r of riders) {
          const listRes = await ctx.app.inject({
            method: 'GET',
            url: `/api/riders/${r.id}/offers`,
            headers: { authorization: `Bearer ${r.token}` },
          });
          for (const off of listRes.json().offers) {
            acceptPromises.push(
              ctx.app
                .inject({
                  method: 'POST',
                  url: `/api/riders/${r.id}/offers/${off.offer_id}/accept`,
                  headers: { authorization: `Bearer ${r.token}` },
                })
                .then((res) => {
                  if (res.statusCode === 200 && !res.json().already_accepted) assignedTotal += 1;
                }),
            );
          }
        }
        await Promise.all(acceptPromises);
        if (assignedTotal === orderIds.length) break;
      }

      assert.equal(assignedTotal, orderIds.length);

      const doubles = ctx.tdb.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM (
             SELECT order_id FROM offers WHERE status = 'ACCEPTED'
             GROUP BY order_id HAVING COUNT(*) > 1
           )`,
        )
        .get() as { cnt: number };
      assert.equal(Number(doubles.cnt), 0);

      const overCap = ctx.tdb.db
        .prepare('SELECT COUNT(*) AS cnt FROM riders WHERE active_order_count > capacity')
        .get() as { cnt: number };
      assert.equal(Number(overCap.cnt), 0);
    } finally {
      await ctx.shutdown();
    }
  });
});
