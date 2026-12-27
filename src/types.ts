export type UserRole = 'customer' | 'restaurant' | 'rider' | 'admin';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';

export type OfferStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REJECTED' | 'SUPERSEDED';

export type DispatchJobStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export type DelayReason =
  | 'ON_TIME'
  | 'AWAITING_PAYMENT'
  | 'RESTAURANT_PREP_DELAY'
  | 'RIDER_SUPPLY_SHORTAGE'
  | 'OFFER_TIMEOUT_REASSIGNMENT'
  | 'PICKUP_DELAY'
  | 'TRANSIT_DELAY'
  | 'SURGE_CONGESTION'
  | 'ORDER_CANCELLED'
  | 'DELIVERED';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface AuthActor {
  sub: string;
  role: UserRole;
  name?: string;
  email?: string;
}

export interface OrderItem {
  name: string;
  quantity: number;
  unit_price: number;
}

export interface OrderEventView {
  id: number;
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  actor_id: string | null;
  actor_role: string;
  reason: string | null;
  created_at: string;
}

export interface RiderLocationSnapshot {
  rider_id: string;
  lat: number;
  lng: number;
  heading: number | null;
  speed_kmh: number | null;
  updated_at: string;
  last_seen_ms: number;
}

export interface EtaEstimate {
  eta_seconds: number | null;
  eta_minutes: number | null;
  distance_km: number | null;
  phase:
    | 'waiting_for_payment'
    | 'preparing'
    | 'finding_rider'
    | 'rider_to_pickup'
    | 'rider_to_dropoff'
    | 'delivered'
    | 'cancelled';
  surge_multiplier: number;
  updated_at: string;
}

export interface OrderView {
  id: string;
  customer_id: string;
  restaurant_id: string;
  assigned_rider_id: string | null;
  batch_id: string | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  payment_id: string | null;
  items: OrderItem[];
  subtotal: number;
  delivery_fee: number;
  surge_multiplier: number;
  total: number;
  pickup: GeoPoint;
  dropoff: GeoPoint;
  delivery_address: string | null;
  cancellation_reason: string | null;
  delay_reason: DelayReason | null;
  version: number;
  eta_seconds: number | null;
  eta: EtaEstimate;
  rider_location: RiderLocationSnapshot | null;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  accepted_at: string | null;
  ready_at: string | null;
  assigned_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  timeline?: OrderEventView[];
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    request_id?: string;
  };
}

export function generateId(prefix: string): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  return `${prefix}_${rand}`;
}

export function centsToDollars(cents: number): number {
  return Math.round(cents) / 100;
}

export function dollarsToCents(dollars: number): number {
  return Math.round(dollars * 100);
}

export function nowIso(ms: number = Date.now()): string {
  return new Date(ms).toISOString();
}
