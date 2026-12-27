import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTestApp, seedEvalActors, TEST_CENTER } from './helpers.js';

describe('M3 Rider locations, GeoStore nearest queries & 60s offline detection', () => {
  it('stores high-frequency pings efficiently and ranks nearest riders accurately', async () => {
    const ctx = await createTestApp();
    try {
      const { riders } = await seedEvalActors(ctx, { riders: 3, restaurants: 1, customers: 1 });

      // Place rider 0 very close (~0.1 km), rider 1 medium (~1.5 km), rider 2 far (~8 km)
      const pings = [
        { rider: riders[0], lat: TEST_CENTER.lat + 0.001, lng: TEST_CENTER.lng },
        { rider: riders[1], lat: TEST_CENTER.lat + 0.013, lng: TEST_CENTER.lng },
        { rider: riders[2], lat: TEST_CENTER.lat + 0.072, lng: TEST_CENTER.lng },
      ];

      for (const p of pings) {
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/riders/${p.rider.id}/location`,
          headers: { authorization: `Bearer ${p.rider.token}` },
          payload: { lat: p.lat, lng: p.lng, heading: 90, speed_kmh: 28 },
        });
        assert.equal(res.statusCode, 200);
        assert.equal(res.json().is_online, true);
      }

      const within5km = ctx.geoStore.findNearest(TEST_CENTER, 5, 10);
      assert.equal(within5km.length, 2);
      assert.equal(within5km[0].rider_id, riders[0].id);
      assert.equal(within5km[1].rider_id, riders[1].id);

      // Flushes buffered location writes into SQLite history
      const flushed = ctx.ridersService.flushLocations();
      assert.equal(flushed, 3);
      const histCount = ctx.tdb.db
        .prepare('SELECT COUNT(*) AS cnt FROM rider_locations')
        .get() as { cnt: number };
      assert.equal(Number(histCount.cnt), 3);
    } finally {
      await ctx.shutdown();
    }
  });

  it('marks riders offline after 60 seconds of silence', async () => {
    const ctx = await createTestApp({ riderOfflineThresholdMs: 60_000 });
    try {
      const { riders } = await seedEvalActors(ctx, { riders: 2, restaurants: 1, customers: 1 });
      const baseNow = Date.now();

      // Rider 0 last pinged 65s ago (should go offline); rider 1 pinged 10s ago (stays online)
      await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/location`,
        headers: { authorization: `Bearer ${riders[0].token}` },
        payload: { lat: TEST_CENTER.lat, lng: TEST_CENTER.lng, timestamp: baseNow - 65_000 },
      });
      await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[1].id}/location`,
        headers: { authorization: `Bearer ${riders[1].token}` },
        payload: { lat: TEST_CENTER.lat, lng: TEST_CENTER.lng, timestamp: baseNow - 10_000 },
      });

      const expired = ctx.ridersService.sweepOfflineRiders(baseNow);
      assert.deepEqual(expired, [riders[0].id]);

      const r0 = await ctx.app.inject({
        method: 'GET',
        url: `/api/riders/${riders[0].id}`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      assert.equal(r0.json().is_online, false);

      const r1 = await ctx.app.inject({
        method: 'GET',
        url: `/api/riders/${riders[1].id}`,
        headers: { authorization: `Bearer ${riders[1].token}` },
      });
      assert.equal(r1.json().is_online, true);
      assert.equal(ctx.geoStore.get(riders[0].id), null);
      assert.ok(ctx.geoStore.get(riders[1].id));
    } finally {
      await ctx.shutdown();
    }
  });
});
