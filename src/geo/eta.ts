import { EtaEstimate, GeoPoint, OrderStatus, PaymentStatus, RiderLocationSnapshot } from '../types.js';

const EARTH_RADIUS_KM = 6371.0088;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Estimates real city travel distance (straight-line haversine * road detour factor).
 */
export function estimateRoadDistanceKm(a: GeoPoint, b: GeoPoint): number {
  return haversineKm(a, b) * 1.25;
}

export function travelSeconds(
  from: GeoPoint,
  to: GeoPoint,
  speedKmh: number,
  surgeMultiplier: number,
): number {
  const roadKm = estimateRoadDistanceKm(from, to);
  const effectiveSpeed = Math.max(8, speedKmh / Math.max(1, Math.min(1.5, 1 + (surgeMultiplier - 1) * 0.4)));
  const rawSeconds = (roadKm / effectiveSpeed) * 3600;
  return Math.max(30, Math.round(rawSeconds));
}

export interface ComputeEtaInput {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  pickup: GeoPoint;
  dropoff: GeoPoint;
  riderLocation: RiderLocationSnapshot | null;
  avgRiderSpeedKmh: number;
  surgeMultiplier: number;
  prepSecondsRemaining?: number;
  nowMs?: number;
}

export function computeEta(input: ComputeEtaInput): EtaEstimate {
  const updatedAt = new Date(input.nowMs ?? Date.now()).toISOString();
  const baseSpeed =
    input.riderLocation?.speed_kmh && input.riderLocation.speed_kmh >= 5
      ? Math.min(60, input.riderLocation.speed_kmh)
      : input.avgRiderSpeedKmh;

  if (input.status === 'DELIVERED') {
    return {
      eta_seconds: 0,
      eta_minutes: 0,
      distance_km: 0,
      phase: 'delivered',
      surge_multiplier: input.surgeMultiplier,
      updated_at: updatedAt,
    };
  }

  if (input.status === 'CANCELLED') {
    return {
      eta_seconds: null,
      eta_minutes: null,
      distance_km: null,
      phase: 'cancelled',
      surge_multiplier: input.surgeMultiplier,
      updated_at: updatedAt,
    };
  }

  if (input.status === 'PLACED') {
    const legKm = Number(haversineKm(input.pickup, input.dropoff).toFixed(2));
    const est = (input.prepSecondsRemaining ?? 600) + 180 + travelSeconds(input.pickup, input.dropoff, input.avgRiderSpeedKmh, input.surgeMultiplier);
    return {
      eta_seconds: est,
      eta_minutes: Math.max(1, Math.ceil(est / 60)),
      distance_km: legKm,
      phase: input.paymentStatus === 'PAID' ? 'preparing' : 'waiting_for_payment',
      surge_multiplier: input.surgeMultiplier,
      updated_at: updatedAt,
    };
  }

  if (input.status === 'ACCEPTED') {
    const legKm = Number(haversineKm(input.pickup, input.dropoff).toFixed(2));
    const est = (input.prepSecondsRemaining ?? 480) + 180 + travelSeconds(input.pickup, input.dropoff, input.avgRiderSpeedKmh, input.surgeMultiplier);
    return {
      eta_seconds: est,
      eta_minutes: Math.max(1, Math.ceil(est / 60)),
      distance_km: legKm,
      phase: 'preparing',
      surge_multiplier: input.surgeMultiplier,
      updated_at: updatedAt,
    };
  }

  if (input.status === 'READY' && !input.riderLocation) {
    const legKm = Number(haversineKm(input.pickup, input.dropoff).toFixed(2));
    const est = 180 + travelSeconds(input.pickup, input.dropoff, input.avgRiderSpeedKmh, input.surgeMultiplier);
    return {
      eta_seconds: est,
      eta_minutes: Math.max(1, Math.ceil(est / 60)),
      distance_km: legKm,
      phase: 'finding_rider',
      surge_multiplier: input.surgeMultiplier,
      updated_at: updatedAt,
    };
  }

  if (input.status === 'READY' && input.riderLocation) {
    const toPickupKm = haversineKm(input.riderLocation, input.pickup);
    const toDropoffKm = haversineKm(input.pickup, input.dropoff);
    const toPickupSec = travelSeconds(input.riderLocation, input.pickup, baseSpeed, input.surgeMultiplier);
    const pickupHandoffSec = 60;
    const toDropoffSec = travelSeconds(input.pickup, input.dropoff, input.avgRiderSpeedKmh, input.surgeMultiplier);
    const total = toPickupSec + pickupHandoffSec + toDropoffSec;
    return {
      eta_seconds: total,
      eta_minutes: Math.max(1, Math.ceil(total / 60)),
      distance_km: Number((toPickupKm + toDropoffKm).toFixed(2)),
      phase: 'rider_to_pickup',
      surge_multiplier: input.surgeMultiplier,
      updated_at: updatedAt,
    };
  }

  // PICKED_UP
  const currentPos = input.riderLocation ?? input.pickup;
  const remainingKm = haversineKm(currentPos, input.dropoff);
  const remainingSec = remainingKm < 0.05 ? 15 : travelSeconds(currentPos, input.dropoff, baseSpeed, input.surgeMultiplier);
  return {
    eta_seconds: remainingSec,
    eta_minutes: Math.max(1, Math.ceil(remainingSec / 60)),
    distance_km: Number(remainingKm.toFixed(2)),
    phase: 'rider_to_dropoff',
    surge_multiplier: input.surgeMultiplier,
    updated_at: updatedAt,
  };
}
