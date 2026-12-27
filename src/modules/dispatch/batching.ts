import { TomatoDatabase } from '../../db/database.js';
import { haversineKm } from '../../geo/eta.js';
import { GeoPoint } from '../../types.js';

export interface BatchCandidate {
  existing_order_id: string;
  pickup_distance_km: number;
  dropoff_distance_km: number;
  detour_score: number;
}

/**
 * Route batching evaluator (Bonus feature).
 * Checks whether an order can be efficiently batched onto a rider who already holds
 * 1 active order (and has capacity >= 2), minimizing added pickup/dropoff detour.
 */
export function findBatchCandidateForRider(
  tdb: TomatoDatabase,
  riderId: string,
  newOrder: { id: string; restaurant_id: string; pickup: GeoPoint; dropoff: GeoPoint },
  maxPickupGapKm = 1.5,
  maxDropoffGapKm = 2.5,
): BatchCandidate | null {
  const activeOrders = tdb.db
    .prepare(
      `SELECT id, restaurant_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, status
       FROM orders
       WHERE assigned_rider_id = ? AND status IN ('READY', 'PICKED_UP') AND id != ?`,
    )
    .all(riderId, newOrder.id) as Array<{
    id: string;
    restaurant_id: string;
    pickup_lat: number;
    pickup_lng: number;
    dropoff_lat: number;
    dropoff_lng: number;
    status: string;
  }>;

  if (activeOrders.length !== 1) return null;

  const existing = activeOrders[0];
  // Don't batch onto an order already picked up unless the new restaurant is very close
  const pickupGap = haversineKm(
    { lat: existing.pickup_lat, lng: existing.pickup_lng },
    newOrder.pickup,
  );
  const dropoffGap = haversineKm(
    { lat: existing.dropoff_lat, lng: existing.dropoff_lng },
    newOrder.dropoff,
  );

  const sameRestaurant = existing.restaurant_id === newOrder.restaurant_id;
  const effectivePickupLimit = existing.status === 'PICKED_UP' ? 0.5 : maxPickupGapKm;

  if (pickupGap <= effectivePickupLimit && dropoffGap <= maxDropoffGapKm) {
    const score = pickupGap * (sameRestaurant ? 0.5 : 1.0) + dropoffGap * 0.6;
    return {
      existing_order_id: existing.id,
      pickup_distance_km: Number(pickupGap.toFixed(2)),
      dropoff_distance_km: Number(dropoffGap.toFixed(2)),
      detour_score: Number(score.toFixed(2)),
    };
  }

  return null;
}
