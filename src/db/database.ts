import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_SQL } from './schema.js';

export class TomatoDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;
  private txDepth = 0;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
    this.db.exec(SCHEMA_SQL);
  }

  /**
   * Executes a synchronous callback inside an atomic IMMEDIATE SQLite transaction.
   * Nested calls use SAVEPOINTs so composable repository/service methods stay atomic.
   */
  public transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const savepoint = `sp_${this.txDepth}`;
      this.txDepth += 1;
      this.db.exec(`SAVEPOINT ${savepoint}`);
      try {
        const result = fn();
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (err) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        throw err;
      } finally {
        this.txDepth -= 1;
      }
    }

    this.txDepth += 1;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors if connection already rolled back
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  public close(): void {
    this.db.close();
  }
}
