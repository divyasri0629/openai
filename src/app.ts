import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { AppConfig, loadConfig } from './config.js';
import { TomatoDatabase } from './db/database.js';
import { OPENAPI_SPEC } from './docs/openapi.js';
import { EventBus } from './events/eventBus.js';
import { GridGeoStore } from './geo/geoStore.js';
import { registerErrorHandlers } from './middleware/errors.js';
import { registerRateLimiter } from './middleware/rateLimit.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { DispatchQueue } from './modules/dispatch/queue.js';
import { DispatchWorker } from './modules/dispatch/worker.js';
import { registerEvalRoutes } from './modules/eval/eval.routes.js';
import { registerOpsRoutes } from './modules/ops/ops.routes.js';
import { registerOrderRoutes } from './modules/orders/orders.routes.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { registerPaymentRoutes } from './modules/payments/payments.routes.js';
import { PaymentsService } from './modules/payments/webhook.js';
import { registerRiderRoutes } from './modules/riders/riders.routes.js';
import { RidersService } from './modules/riders/riders.service.js';
import { SupportAgent } from './modules/support/agent.js';
import { registerSupportRoutes } from './modules/support/support.routes.js';
import { SupportTools } from './modules/support/tools.js';
import { AppError } from './types.js';

export interface TomatoAppContext {
  app: FastifyInstance;
  config: AppConfig;
  tdb: TomatoDatabase;
  geoStore: GridGeoStore;
  eventBus: EventBus;
  dispatchQueue: DispatchQueue;
  dispatchWorker: DispatchWorker;
  ordersService: OrdersService;
  ridersService: RidersService;
  paymentsService: PaymentsService;
  supportTools: SupportTools;
  supportAgent: SupportAgent;
  startWorkers: () => void;
  shutdown: () => Promise<void>;
}

export async function buildApp(configOverrides: Partial<AppConfig> = {}): Promise<TomatoAppContext> {
  const config = loadConfig(configOverrides);
  const tdb = new TomatoDatabase(config.databasePath);
  const geoStore = new GridGeoStore(0.01);
  const eventBus = new EventBus();
  const dispatchQueue = new DispatchQueue(tdb);
  const dispatchWorker = new DispatchWorker(tdb, geoStore, eventBus, dispatchQueue, config);
  const ordersService = new OrdersService(tdb, geoStore, eventBus, dispatchQueue, config);
  const ridersService = new RidersService(tdb, geoStore, eventBus, dispatchQueue, ordersService, config);
  const paymentsService = new PaymentsService(tdb, ordersService, eventBus, config);
  const supportTools = new SupportTools(tdb, geoStore, ordersService);
  const supportAgent = new SupportAgent(tdb, supportTools, config);

  const app = Fastify({
    logger: config.nodeEnv === 'test' ? false : { level: config.logLevel },
    bodyLimit: 2 * 1024 * 1024,
  });

  // Preserve exact raw JSON string for HMAC-SHA256 webhook verification
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    (req as { rawBody?: string }).rawBody = raw;
    if (!raw || raw.trim() === '') {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch {
      done(new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON'));
    }
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  // Serve raw OpenAPI spec
  app.get('/openapi.json', async () => OPENAPI_SPEC);

  // Interactive OpenAPI docs at /docs
  await app.register(swagger, {
    openapi: OPENAPI_SPEC as never,
  });
  await app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
    },
    transformSpecification: () => OPENAPI_SPEC as never,
  });

  registerErrorHandlers(app);
  registerRateLimiter(app, config);

  // Register modular routes
  registerOpsRoutes(app, tdb, geoStore, dispatchQueue, dispatchWorker, config);
  registerAuthRoutes(app, tdb, config);
  registerEvalRoutes(app, tdb, geoStore, config);
  registerOrderRoutes(app, ordersService, eventBus, config);
  registerRiderRoutes(app, ridersService, config);
  registerPaymentRoutes(app, paymentsService, ordersService, tdb, config);
  registerSupportRoutes(app, supportAgent, supportTools, tdb, config);

  // On serverless platforms (e.g. Vercel), background setInterval timers may pause
  // between requests. Drain pending queue jobs before offer/ops inspection reads
  // while keeping order write requests strictly decoupled from dispatch.
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    app.addHook('onRequest', async (req) => {
      const url = req.url.split('?')[0];
      if (
        (req.method === 'GET' && /\/api\/riders\/[^/]+\/offers$/.test(url)) ||
        url === '/ready' ||
        url === '/api/ops/metrics'
      ) {
        await dispatchWorker.tick();
      }
    });
  }

  // Restore online riders into GeoStore from SQLite on startup
  ridersService.hydrateGeoStore();

  const startWorkers = () => {
    ridersService.startBackgroundTasks();
    dispatchWorker.start();
  };

  const shutdown = async () => {
    dispatchWorker.stop();
    ridersService.stopBackgroundTasks();
    await app.close();
    tdb.close();
  };

  return {
    app,
    config,
    tdb,
    geoStore,
    eventBus,
    dispatchQueue,
    dispatchWorker,
    ordersService,
    ridersService,
    paymentsService,
    supportTools,
    supportAgent,
    startWorkers,
    shutdown,
  };
}
