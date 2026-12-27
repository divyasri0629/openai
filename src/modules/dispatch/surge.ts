import { TomatoDatabase } from '../../db/database.js';
import { GeoStore } from '../../geo/geoStore.js';

export interface SurgeSnapshot {
  multiplier: number;
  demand_orders: number;
  available_riders: number;
  demand_to_supply_ratio: number;
  level: 'NORMAL' | 'ELEVATED' | 'HIGH' | 'CRITICAL';
  radius_boost_km: number;
  priority_boost: number;
  computed_at: string;
}

/**
 * Surge-aware pricing & dispatch priority calculator (Bonus feature).
 * Evaluates unassigned active demand vs online rider capacity.
 */
export function computeSurge(tdb: TomatoDatabase, geoStore: GeoStore): SurgeSnapshot {
  const demandRow = tdb.db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM orders
       WHERE status IN ('READY', 'ACCEPTED') AND assigned_rider_id IS NULL`,
    )
    .get() as { cnt: number };
  const demand = Number(demandRow?.cnt ?? 0);

  const ridersRow = tdb.db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(capacity - active_order_count), 0) AS free_slots
       FROM riders
       WHERE is_online = 1 AND active_order_count < capacity`,
    )
    .get() as { cnt: number; free_slots: number };

  const onlineGeo = geoStore.onlineCount();
  const freeSlots = Math.max(0, Number(ridersRow?.free_slots ?? 0));
  const supply = Math.max(1, Math.min(freeSlots, onlineGeo > 0 ? onlineGeo * 2 : freeSlots));
  const ratio = Number((demand / supply).toFixed(2));

  let multiplier = 1.0;
  let level: SurgeSnapshot['level'] = 'NORMAL';
  let radiusBoostKm = 0;
  let priorityBoost = 0;

  if (demand >= 3 && ratio >= 3.0) {
    multiplier = 1.75;
    level = 'CRITICAL';
    radiusBoostKm = 5;
    priorityBoost = 3;
  } else if (demand >= 2 && ratio >= 2.0) {
    multiplier = 1.5;
    level = 'HIGH';
    radiusBoostKm = 3;
    priorityBoost = 2;
  } else if (demand >= 2 && ratio >= 1.2) {
    multiplier = 1.25;
    level = 'ELEVATED';
    radiusBoostKm = 1.5;
    priorityBoost = 1;
  }

  return {
    multiplier,
    demand_orders: demand,
    available_riders: freeSlots,
    demand_to_supply_ratio: ratio,
    level,
    radius_boost_km: radiusBoostKm,
    priority_boost: priorityBoost,
    computed_at: new Date().toISOString(),
  };
}
