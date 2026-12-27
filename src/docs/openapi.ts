export const OPENAPI_SPEC = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Delivery Backend API',
    version: '1.0.0',
    description:
      'High-concurrency food delivery backend supporting 50,000 orders/day with async dispatch queue, Redis-GEO-style spatial rider index, live SSE tracking with dynamic ETA, HMAC-SHA256 payment webhooks, and grounded AI support.',
  },
  servers: [{ url: '/', description: 'Current server' }],
  tags: [
    { name: 'Orders', description: 'Order lifecycle, idempotency, state machine, and live SSE tracking' },
    { name: 'Riders', description: 'High-frequency location ingestion, dispatch offers, and atomic acceptance' },
    { name: 'Payments', description: 'Signed HMAC-SHA256 webhook ingestion and idempotent processing' },
    { name: 'Support', description: 'Grounded AI support agent with tool calls and ops delay classification' },
    { name: 'Auth', description: 'JWT registration, login, and profile endpoints' },
    { name: 'Eval', description: 'Automated evaluation test hooks (gated by ENABLE_EVAL_HOOKS)' },
    { name: 'Ops', description: 'Health, readiness, surge pricing, and dispatch invariant metrics' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorEnvelope: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'INVALID_TRANSITION' },
              message: { type: 'string', example: 'Cannot transition order from PLACED to READY' },
              details: { type: 'object' },
              request_id: { type: 'string' },
            },
          },
        },
      },
      GeoPoint: {
        type: 'object',
        required: ['lat', 'lng'],
        properties: {
          lat: { type: 'number', example: 12.9716 },
          lng: { type: 'number', example: 77.5946 },
        },
      },
      OrderItem: {
        type: 'object',
        required: ['name', 'quantity', 'unit_price'],
        properties: {
          name: { type: 'string', example: 'Margherita Pizza' },
          quantity: { type: 'integer', minimum: 1, example: 2 },
          unit_price: { type: 'number', minimum: 0, example: 14.5 },
        },
      },
      Order: {
        type: 'object',
        required: ['id', 'status', 'total'],
        properties: {
          id: { type: 'string', example: 'ord_a1b2c3d4e5f6' },
          customer_id: { type: 'string' },
          restaurant_id: { type: 'string' },
          assigned_rider_id: { type: 'string', nullable: true },
          batch_id: { type: 'string', nullable: true },
          status: {
            type: 'string',
            enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
          },
          payment_status: { type: 'string', enum: ['PENDING', 'PAID', 'FAILED', 'REFUNDED'] },
          total: { type: 'number', example: 32.0 },
          subtotal: { type: 'number', example: 29.0 },
          delivery_fee: { type: 'number', example: 3.0 },
          surge_multiplier: { type: 'number', example: 1.0 },
          eta_seconds: { type: 'integer', nullable: true, example: 780 },
          pickup: { $ref: '#/components/schemas/GeoPoint' },
          dropoff: { $ref: '#/components/schemas/GeoPoint' },
          rider_location: { type: 'object', nullable: true },
          delay_reason: { type: 'string', nullable: true },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['Ops'],
        summary: 'Liveness probe',
        responses: { '200': { description: 'Service is healthy' } },
      },
    },
    '/ready': {
      get: {
        tags: ['Ops'],
        summary: 'Readiness probe with online rider count and dispatch queue depth',
        responses: { '200': { description: 'Service is ready' } },
      },
    },
    '/api/ops/surge': {
      get: {
        tags: ['Ops'],
        summary: 'Current surge multiplier and demand/supply ratio',
        responses: { '200': { description: 'Surge snapshot' } },
      },
    },
    '/api/ops/metrics': {
      get: {
        tags: ['Ops'],
        summary: 'Dispatch invariants, worker stats, and order/rider counts',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Ops metrics' } },
      },
    },
    '/api/ops/delays': {
      get: {
        tags: ['Support'],
        summary: 'Classify delay reasons across all active orders for ops',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Delay breakdown' } },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a customer, restaurant, rider, or admin',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password', 'name', 'role'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 6 },
                  name: { type: 'string' },
                  role: { type: 'string', enum: ['customer', 'restaurant', 'rider', 'admin'] },
                  lat: { type: 'number' },
                  lng: { type: 'number' },
                  capacity: { type: 'integer', minimum: 1 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'User created with JWT token' },
          '409': { description: 'Email already exists' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate and receive a JWT bearer token',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Authenticated with JWT' },
          '401': { description: 'Invalid credentials' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        tags: ['Eval'],
        summary: 'Seed test riders, restaurants, and customers near a coordinate (ENABLE_EVAL_HOOKS=true)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['near'],
                properties: {
                  riders: { type: 'integer', example: 5 },
                  restaurants: { type: 'integer', example: 1 },
                  customers: { type: 'integer', example: 2 },
                  near: { $ref: '#/components/schemas/GeoPoint' },
                  rider_capacity: { type: 'integer', example: 2 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Created actors with signed JWT tokens',
          },
        },
      },
    },
    '/api/orders': {
      post: {
        tags: ['Orders'],
        summary: 'Create an order idempotently (requires Idempotency-Key header)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string' },
            description: 'Unique client-generated key ensuring duplicate POSTs return the same order',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurant_id', 'items'],
                properties: {
                  restaurant_id: { type: 'string' },
                  items: { type: 'array', items: { $ref: '#/components/schemas/OrderItem' } },
                  dropoff: { $ref: '#/components/schemas/GeoPoint' },
                  delivery_address: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Order created',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
          },
          '200': { description: 'Idempotent replay of previously created order' },
          '400': { description: 'Validation error or missing Idempotency-Key' },
          '409': { description: 'Idempotency key reused with a different payload' },
        },
      },
      get: {
        tags: ['Orders'],
        summary: 'List orders scoped to caller role',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Order list' } },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        summary: 'Get full order details including timeline, ETA, and rider location',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Order details',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
          },
          '404': { description: 'Order not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        summary: 'Transition order state (PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED or CANCELLED)',
        description:
          'When transitioning ACCEPTED -> READY, an async dispatch job is enqueued in the same DB transaction (never run inside the HTTP request). Accepting before payment succeeds is rejected with 409 PAYMENT_REQUIRED.',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                  },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Transition succeeded' },
          '403': { description: 'Caller role not permitted for this transition' },
          '409': { description: 'Illegal state transition or payment required' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Orders'],
        summary: 'Server-Sent Events (SSE) realtime order tracking stream with live rider location and ETA',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          {
            name: 'token',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Optional JWT query param for browser EventSource clients',
          },
        ],
        responses: {
          '200': {
            description: 'text/event-stream emitting snapshot, order.status, rider.location, and offer.update events',
          },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Ingest rider GPS ping (every 5s), updates GeoStore and streams live ETA to active orders',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['lat', 'lng'],
                properties: {
                  lat: { type: 'number', example: 12.9716 },
                  lng: { type: 'number', example: 77.5946 },
                  heading: { type: 'number', example: 90 },
                  speed_kmh: { type: 'number', example: 25 },
                },
              },
            },
          },
        },
        responses: { '200': { description: 'Location ingested' } },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        summary: 'List active non-expired dispatch offers for a rider',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Active offers',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    offers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['offer_id', 'order_id'],
                        properties: {
                          offer_id: { type: 'string' },
                          order_id: { type: 'string' },
                          status: { type: 'string' },
                          distance_km: { type: 'number' },
                          expires_at: { type: 'string' },
                          batch_order_id: { type: 'string', nullable: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        summary: 'Atomically accept a dispatch offer (guards against double assignment, over-capacity, and expiry)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Offer accepted and order assigned atomically' },
          '409': { description: 'Offer expired, already assigned, or rider at capacity' },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'],
        summary: 'Signed HMAC-SHA256 payment webhook (idempotent, replay-protected)',
        parameters: [
          {
            name: 'X-Signature',
            in: 'header',
            required: true,
            schema: { type: 'string' },
            description: 'Format: t=<unix_seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'type', 'data'],
                properties: {
                  id: { type: 'string', example: 'evt_pay_001' },
                  type: { type: 'string', enum: ['payment.succeeded', 'payment.failed', 'payment.refunded'] },
                  data: {
                    type: 'object',
                    required: ['order_id'],
                    properties: {
                      order_id: { type: 'string' },
                      amount: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Webhook processed (or deduplicated if already seen)' },
          '400': { description: 'Amount mismatch or malformed payload' },
          '401': { description: 'Missing, forged, or expired HMAC signature' },
        },
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['Support'],
        summary: 'Grounded AI support assistant answering order status and delay questions via real tool calls',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['question'],
                properties: {
                  question: { type: 'string', example: 'Where is my order ord_123 and why is it late?' },
                  order_id: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { '200': { description: 'Grounded answer with full tool_calls trace and delay_reason' } },
      },
    },
  },
};
