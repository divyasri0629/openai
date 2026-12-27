export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  password_hash TEXT,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  address TEXT,
  avg_prep_seconds INTEGER NOT NULL DEFAULT 600,
  is_open INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS riders (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  name TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 2 CHECK (capacity >= 1),
  active_order_count INTEGER NOT NULL DEFAULT 0 CHECK (active_order_count >= 0),
  is_online INTEGER NOT NULL DEFAULT 0,
  lat REAL,
  lng REAL,
  heading REAL,
  speed_kmh REAL,
  last_seen_ms INTEGER,
  updated_at TEXT NOT NULL,
  CHECK (active_order_count <= capacity),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_riders_online ON riders(is_online, active_order_count, last_seen_ms);

CREATE TABLE IF NOT EXISTS rider_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  heading REAL,
  speed_kmh REAL,
  recorded_at_ms INTEGER NOT NULL,
  FOREIGN KEY (rider_id) REFERENCES riders(id)
);

CREATE INDEX IF NOT EXISTS idx_rider_locations_rider_time ON rider_locations(rider_id, recorded_at_ms DESC);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  assigned_rider_id TEXT,
  batch_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED')),
  payment_id TEXT,
  items_json TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  delivery_fee_cents INTEGER NOT NULL CHECK (delivery_fee_cents >= 0),
  surge_multiplier REAL NOT NULL DEFAULT 1.0,
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  pickup_lat REAL NOT NULL,
  pickup_lng REAL NOT NULL,
  dropoff_lat REAL NOT NULL,
  dropoff_lng REAL NOT NULL,
  delivery_address TEXT,
  cancellation_reason TEXT,
  delay_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT,
  accepted_at TEXT,
  ready_at TEXT,
  assigned_at TEXT,
  picked_up_at TEXT,
  delivered_at TEXT,
  cancelled_at TEXT,
  FOREIGN KEY (restaurant_id) REFERENCES restaurants(id),
  FOREIGN KEY (assigned_rider_id) REFERENCES riders(id)
);

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, assigned_rider_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant ON orders(restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_rider ON orders(assigned_rider_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_batch ON orders(batch_id);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id TEXT,
  actor_role TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id, id ASC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  order_id TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS offers (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  rider_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'REJECTED', 'SUPERSEDED')),
  distance_km REAL NOT NULL,
  surge_multiplier REAL NOT NULL DEFAULT 1.0,
  batch_order_id TEXT,
  radius_km REAL NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  expires_at_ms INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  responded_at TEXT,
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (rider_id) REFERENCES riders(id)
);

-- Hard DB-level invariant: at most one PENDING offer per order at any time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_pending_offer_per_order
  ON offers(order_id) WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_offers_rider_pending
  ON offers(rider_id, status, expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_offers_pending_expiry
  ON offers(status, expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_offers_order ON offers(order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dispatch_jobs (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'DISPATCH_ORDER',
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 30,
  radius_km REAL NOT NULL DEFAULT 5.0,
  priority INTEGER NOT NULL DEFAULT 0,
  next_run_at_ms INTEGER NOT NULL,
  locked_by TEXT,
  locked_until_ms INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE INDEX IF NOT EXISTS idx_dispatch_jobs_ready
  ON dispatch_jobs(status, next_run_at_ms, priority DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_dispatch_job_per_order
  ON dispatch_jobs(order_id) WHERE status IN ('PENDING', 'PROCESSING');

CREATE TABLE IF NOT EXISTS payment_events (
  event_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  type TEXT NOT NULL,
  amount_cents INTEGER,
  payload_json TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_events(order_id);

CREATE TABLE IF NOT EXISTS support_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  order_id TEXT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  delay_reason TEXT,
  tool_calls_json TEXT NOT NULL,
  provider TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;
