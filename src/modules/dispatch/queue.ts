import { TomatoDatabase } from '../../db/database.js';
import { generateId, nowIso } from '../../types.js';

export interface DispatchJobRow {
  id: string;
  order_id: string;
  type: string;
  status: string;
  attempts: number;
  max_attempts: number;
  radius_km: number;
  priority: number;
  next_run_at_ms: number;
  locked_by: string | null;
  locked_until_ms: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Persistent SQLite-backed dispatch job queue (transactional outbox pattern).
 *
 * Jobs are enqueued inside the exact same DB transaction that marks an order READY,
 * so the HTTP request never runs dispatch inline and no job is lost on crash.
 */
export class DispatchQueue {
  private readonly tdb: TomatoDatabase;

  constructor(tdb: TomatoDatabase) {
    this.tdb = tdb;
  }

  public enqueue(
    orderId: string,
    radiusKm: number,
    options: { delayMs?: number; priority?: number; resetAttempts?: boolean } = {},
  ): string {
    const nowMs = Date.now();
    const runAtMs = nowMs + (options.delayMs ?? 0);
    const ts = nowIso(nowMs);
    const priority = options.priority ?? 0;

    const existing = this.tdb.db
      .prepare(
        `SELECT id, status FROM dispatch_jobs WHERE order_id = ? AND status IN ('PENDING', 'PROCESSING') LIMIT 1`,
      )
      .get(orderId) as { id: string; status: string } | undefined;

    if (existing) {
      this.tdb.db
        .prepare(
          `UPDATE dispatch_jobs
           SET next_run_at_ms = MIN(next_run_at_ms, ?),
               priority = MAX(priority, ?),
               radius_km = MAX(radius_km, ?),
               updated_at = ?
           WHERE id = ?`,
        )
        .run(runAtMs, priority, radiusKm, ts, existing.id);
      return existing.id;
    }

    const id = generateId('job');
    this.tdb.db
      .prepare(
        `INSERT INTO dispatch_jobs (id, order_id, type, status, attempts, max_attempts, radius_km, priority, next_run_at_ms, created_at, updated_at)
         VALUES (?, ?, 'DISPATCH_ORDER', 'PENDING', 0, 50, ?, ?, ?, ?, ?)`,
      )
      .run(id, orderId, radiusKm, priority, runAtMs, ts, ts);
    return id;
  }

  public claimNext(workerId: string, leaseMs = 10_000, nowMs = Date.now()): DispatchJobRow | null {
    return this.tdb.transaction(() => {
      // Reclaim jobs whose worker lease expired
      this.tdb.db
        .prepare(
          `UPDATE dispatch_jobs
           SET status = 'PENDING', locked_by = NULL, locked_until_ms = NULL, updated_at = ?
           WHERE status = 'PROCESSING' AND locked_until_ms IS NOT NULL AND locked_until_ms <= ?`,
        )
        .run(nowIso(nowMs), nowMs);

      const row = this.tdb.db
        .prepare(
          `SELECT * FROM dispatch_jobs
           WHERE status = 'PENDING' AND next_run_at_ms <= ?
           ORDER BY priority DESC, next_run_at_ms ASC, created_at ASC
           LIMIT 1`,
        )
        .get(nowMs) as DispatchJobRow | undefined;

      if (!row) return null;

      const updated = this.tdb.db
        .prepare(
          `UPDATE dispatch_jobs
           SET status = 'PROCESSING',
               attempts = attempts + 1,
               locked_by = ?,
               locked_until_ms = ?,
               updated_at = ?
           WHERE id = ? AND status = 'PENDING'`,
        )
        .run(workerId, nowMs + leaseMs, nowIso(nowMs), row.id);

      if (Number(updated.changes) === 0) return null;

      return {
        ...row,
        status: 'PROCESSING',
        attempts: row.attempts + 1,
        locked_by: workerId,
        locked_until_ms: nowMs + leaseMs,
      };
    });
  }

  public complete(jobId: string): void {
    this.tdb.db
      .prepare(
        `UPDATE dispatch_jobs
         SET status = 'COMPLETED', locked_by = NULL, locked_until_ms = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(nowIso(), jobId);
  }

  public completeByOrder(orderId: string): void {
    this.tdb.db
      .prepare(
        `UPDATE dispatch_jobs
         SET status = 'COMPLETED', locked_by = NULL, locked_until_ms = NULL, updated_at = ?
         WHERE order_id = ? AND status IN ('PENDING', 'PROCESSING')`,
      )
      .run(nowIso(), orderId);
  }

  public rescheduleWaiting(jobId: string, delayMs: number, nextRadiusKm: number, reason?: string): void {
    const nowMs = Date.now();
    this.tdb.db
      .prepare(
        `UPDATE dispatch_jobs
         SET status = 'PENDING',
             next_run_at_ms = ?,
             radius_km = ?,
             locked_by = NULL,
             locked_until_ms = NULL,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(nowMs + delayMs, nextRadiusKm, reason ?? null, nowIso(nowMs), jobId);
  }

  public reschedule(jobId: string, delayMs: number, nextRadiusKm: number, error?: string): void {
    const nowMs = Date.now();
    this.tdb.db
      .prepare(
        `UPDATE dispatch_jobs
         SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
             next_run_at_ms = ?,
             radius_km = ?,
             locked_by = NULL,
             locked_until_ms = NULL,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(nowMs + delayMs, nextRadiusKm, error ?? null, nowIso(nowMs), jobId);
  }

  public wakeWaitingJobs(nowMs = Date.now()): void {
    this.tdb.db
      .prepare(
        `UPDATE dispatch_jobs
         SET next_run_at_ms = MIN(next_run_at_ms, ?), updated_at = ?
         WHERE status = 'PENDING'
           AND last_error = 'No free eligible rider in radius'`,
      )
      .run(nowMs, nowIso(nowMs));
  }

  public pendingCount(): number {
    const row = this.tdb.db
      .prepare(`SELECT COUNT(*) AS cnt FROM dispatch_jobs WHERE status IN ('PENDING', 'PROCESSING')`)
      .get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }
}
