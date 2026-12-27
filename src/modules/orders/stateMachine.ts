import { AppError, OrderStatus, UserRole } from '../../types.js';

export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

export const TRANSITION_ROLES: Record<string, UserRole[]> = {
  'PLACED->ACCEPTED': ['restaurant', 'admin'],
  'PLACED->CANCELLED': ['customer', 'restaurant', 'admin'],
  'ACCEPTED->READY': ['restaurant', 'admin'],
  'ACCEPTED->CANCELLED': ['customer', 'restaurant', 'admin'],
  'READY->PICKED_UP': ['rider', 'admin'],
  'READY->CANCELLED': ['restaurant', 'admin'],
  'PICKED_UP->DELIVERED': ['rider', 'admin'],
  'PICKED_UP->CANCELLED': ['admin'],
};

export function validateOrderTransition(
  from: OrderStatus,
  to: OrderStatus,
  actorRole: UserRole | 'payment_webhook',
  paymentStatus: string,
  assignedRiderId: string | null,
): void {
  const allowed = ALLOWED_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw new AppError(
      409,
      'INVALID_TRANSITION',
      `Cannot transition order from ${from} to ${to}`,
      { from, to, allowed_next: allowed },
    );
  }

  if (actorRole !== 'payment_webhook') {
    const key = `${from}->${to}`;
    const roles = TRANSITION_ROLES[key] ?? [];
    if (!roles.includes(actorRole)) {
      throw new AppError(
        403,
        'FORBIDDEN_TRANSITION',
        `Role '${actorRole}' cannot transition order from ${from} to ${to}`,
        { from, to, allowed_roles: roles },
      );
    }
  }

  if (to === 'ACCEPTED' && paymentStatus !== 'PAID') {
    throw new AppError(
      409,
      'PAYMENT_REQUIRED',
      'Order cannot be accepted before payment succeeds',
      { payment_status: paymentStatus },
    );
  }

  if (to === 'PICKED_UP' && !assignedRiderId) {
    throw new AppError(
      409,
      'RIDER_NOT_ASSIGNED',
      'Order cannot be picked up before a rider is assigned',
    );
  }
}

export function isTerminalStatus(status: OrderStatus): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}
