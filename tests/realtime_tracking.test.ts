import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAndPayOrder, createTestApp, seedEvalActors, TEST_CENTER } from './helpers.js';

describe('M5 Live SSE tracking and dynamic ETA updates', () => {
  it('streams snapshot, order.status, and rider.location with decreasing ETA over SSE', async () => {
    const ctx = await createTestApp();
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const address = ctx.app.server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const { riders, restaurants, customers } = await seedEvalActors(ctx, {
        riders: 1,
        restaurants: 1,
        customers: 1,
      });

      const dropoff = { lat: TEST_CENTER.lat + 0.03, lng: TEST_CENTER.lng + 0.03 };
      const order = await createAndPayOrder(ctx, customers[0].token, restaurants[0].id, 'sse-1', {
        dropoff,
      });

      // Open live SSE connection using AbortController
      const controller = new AbortController();
      const response = await fetch(`${baseUrl}/api/orders/${order.id}/track`, {
        headers: { authorization: `Bearer ${customers[0].token}` },
        signal: controller.signal,
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') || '', /text\/event-stream/);

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const events: Array<{ event: string; data: Record<string, unknown> }> = [];

      const readPromise = (async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() ?? '';
            for (const block of blocks) {
              const lines = block.split('\n').filter((l) => !l.startsWith(':'));
              const eventLine = lines.find((l) => l.startsWith('event: '));
              const dataLine = lines.find((l) => l.startsWith('data: '));
              if (eventLine && dataLine) {
                events.push({
                  event: eventLine.slice(7).trim(),
                  data: JSON.parse(dataLine.slice(6).trim()),
                });
              }
            }
          }
        } catch {
          // Expected abort on teardown
        }
      })();

      // Wait briefly for initial snapshot event
      await new Promise((r) => setTimeout(r, 100));

      // Mark READY, dispatch, accept, pick up, and move rider closer twice
      await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${order.id}/status`,
        headers: { authorization: `Bearer ${restaurants[0].token}` },
        payload: { status: 'READY' },
      });
      await ctx.dispatchWorker.tick();
      const off = (
        await ctx.app.inject({
          method: 'GET',
          url: `/api/riders/${riders[0].id}/offers`,
          headers: { authorization: `Bearer ${riders[0].token}` },
        })
      ).json().offers[0];
      await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/offers/${off.offer_id}/accept`,
        headers: { authorization: `Bearer ${riders[0].token}` },
      });
      await ctx.app.inject({
        method: 'POST',
        url: `/api/orders/${order.id}/status`,
        headers: { authorization: `Bearer ${riders[0].token}` },
        payload: { status: 'PICKED_UP' },
      });

      // Ping far from dropoff, then much closer to dropoff
      await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/location`,
        headers: { authorization: `Bearer ${riders[0].token}` },
        payload: { lat: TEST_CENTER.lat + 0.005, lng: TEST_CENTER.lng + 0.005, speed_kmh: 25 },
      });
      await ctx.app.inject({
        method: 'POST',
        url: `/api/riders/${riders[0].id}/location`,
        headers: { authorization: `Bearer ${riders[0].token}` },
        payload: { lat: TEST_CENTER.lat + 0.028, lng: TEST_CENTER.lng + 0.028, speed_kmh: 25 },
      });

      await new Promise((r) => setTimeout(r, 150));
      controller.abort();
      await readPromise;

      assert.ok(events.some((e) => e.event === 'snapshot'), 'Should emit initial snapshot');
      assert.ok(events.some((e) => e.event === 'order.status'), 'Should emit order.status events');

      const locEvents = events.filter((e) => e.event === 'rider.location');
      assert.ok(locEvents.length >= 2, `Expected >=2 rider.location events, got ${locEvents.length}`);
      const firstEta = Number(locEvents[0].data.eta_seconds);
      const lastEta = Number(locEvents[locEvents.length - 1].data.eta_seconds);
      assert.ok(lastEta < firstEta, `Expected ETA to decrease as rider nears dropoff (${firstEta} -> ${lastEta})`);
    } finally {
      await ctx.shutdown();
    }
  });
});
