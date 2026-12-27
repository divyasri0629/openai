import { GeoPoint, RiderLocationSnapshot } from '../types.js';
import { haversineKm } from './eta.js';

export interface NearbyRider {
  rider_id: string;
  lat: number;
  lng: number;
  distance_km: number;
  heading: number | null;
  speed_kmh: number | null;
  last_seen_ms: number;
}

export interface GeoStore {
  upsert(
    riderId: string,
    lat: number,
    lng: number,
    heading: number | null,
    speedKmh: number | null,
    seenMs: number,
  ): RiderLocationSnapshot;
  get(riderId: string): RiderLocationSnapshot | null;
  remove(riderId: string): boolean;
  findNearest(center: GeoPoint, radiusKm: number, limit?: number, excludeIds?: Set<string>): NearbyRider[];
  sweepOffline(thresholdMs: number, nowMs?: number): string[];
  onlineCount(): number;
  allOnlineIds(): string[];
  clear(): void;
}

/**
 * Redis-GEO-inspired in-memory spatial grid index.
 *
 * Uses ~1.1km grid buckets (`0.01` deg latitude/longitude).
 * - Location upserts are O(1) (single Map update + bucket move only when crossing a cell boundary).
 * - Radius queries scan only the bounding-box grid cells around the target point, then rank by exact Haversine distance.
 * - Easily swappable with a Redis GEO adapter implementing the same GeoStore interface in multi-node deployments.
 */
export class GridGeoStore implements GeoStore {
  private readonly cellSizeDeg: number;
  private readonly riders = new Map<string, RiderLocationSnapshot>();
  private readonly riderCell = new Map<string, string>();
  private readonly cells = new Map<string, Set<string>>();

  constructor(cellSizeDeg = 0.01) {
    this.cellSizeDeg = cellSizeDeg;
  }

  private cellCoords(lat: number, lng: number): [number, number] {
    return [Math.floor(lat / this.cellSizeDeg), Math.floor(lng / this.cellSizeDeg)];
  }

  private cellKey(cx: number, cy: number): string {
    return `${cx}:${cy}`;
  }

  public upsert(
    riderId: string,
    lat: number,
    lng: number,
    heading: number | null = null,
    speedKmh: number | null = null,
    seenMs: number = Date.now(),
  ): RiderLocationSnapshot {
    const snap: RiderLocationSnapshot = {
      rider_id: riderId,
      lat,
      lng,
      heading,
      speed_kmh: speedKmh,
      updated_at: new Date(seenMs).toISOString(),
      last_seen_ms: seenMs,
    };

    const [cx, cy] = this.cellCoords(lat, lng);
    const nextKey = this.cellKey(cx, cy);
    const prevKey = this.riderCell.get(riderId);

    if (prevKey && prevKey !== nextKey) {
      const prevSet = this.cells.get(prevKey);
      if (prevSet) {
        prevSet.delete(riderId);
        if (prevSet.size === 0) this.cells.delete(prevKey);
      }
    }

    if (prevKey !== nextKey) {
      let nextSet = this.cells.get(nextKey);
      if (!nextSet) {
        nextSet = new Set<string>();
        this.cells.set(nextKey, nextSet);
      }
      nextSet.add(riderId);
      this.riderCell.set(riderId, nextKey);
    }

    this.riders.set(riderId, snap);
    return snap;
  }

  public get(riderId: string): RiderLocationSnapshot | null {
    return this.riders.get(riderId) ?? null;
  }

  public remove(riderId: string): boolean {
    const key = this.riderCell.get(riderId);
    if (key) {
      const set = this.cells.get(key);
      if (set) {
        set.delete(riderId);
        if (set.size === 0) this.cells.delete(key);
      }
      this.riderCell.delete(riderId);
    }
    return this.riders.delete(riderId);
  }

  public findNearest(
    center: GeoPoint,
    radiusKm: number,
    limit = 50,
    excludeIds?: Set<string>,
  ): NearbyRider[] {
    const latDeltaDeg = radiusKm / 110.574;
    const cosLat = Math.max(0.05, Math.abs(Math.cos((center.lat * Math.PI) / 180)));
    const lngDeltaDeg = radiusKm / (111.32 * cosLat);

    const [minCx, minCy] = this.cellCoords(center.lat - latDeltaDeg, center.lng - lngDeltaDeg);
    const [maxCx, maxCy] = this.cellCoords(center.lat + latDeltaDeg, center.lng + lngDeltaDeg);

    const results: NearbyRider[] = [];

    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const bucket = this.cells.get(this.cellKey(cx, cy));
        if (!bucket) continue;
        for (const riderId of bucket) {
          if (excludeIds?.has(riderId)) continue;
          const snap = this.riders.get(riderId);
          if (!snap) continue;
          const distanceKm = haversineKm(center, snap);
          if (distanceKm <= radiusKm) {
            results.push({
              rider_id: riderId,
              lat: snap.lat,
              lng: snap.lng,
              distance_km: Number(distanceKm.toFixed(4)),
              heading: snap.heading,
              speed_kmh: snap.speed_kmh,
              last_seen_ms: snap.last_seen_ms,
            });
          }
        }
      }
    }

    results.sort((a, b) => a.distance_km - b.distance_km);
    return results.slice(0, limit);
  }

  public sweepOffline(thresholdMs: number, nowMs: number = Date.now()): string[] {
    const cutoff = nowMs - thresholdMs;
    const expired: string[] = [];
    for (const [riderId, snap] of this.riders) {
      if (snap.last_seen_ms <= cutoff) {
        expired.push(riderId);
      }
    }
    for (const riderId of expired) {
      this.remove(riderId);
    }
    return expired;
  }

  public onlineCount(): number {
    return this.riders.size;
  }

  public allOnlineIds(): string[] {
    return Array.from(this.riders.keys());
  }

  public clear(): void {
    this.riders.clear();
    this.riderCell.clear();
    this.cells.clear();
  }
}
