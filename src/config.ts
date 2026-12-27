export interface AppConfig {
  port: number;
  host: string;
  nodeEnv: string;
  logLevel: string;
  databasePath: string;
  jwtSecret: string;
  jwtExpiresInSeconds: number;
  paymentWebhookSecret: string;
  webhookToleranceSeconds: number;
  enableEvalHooks: boolean;
  riderOfflineThresholdMs: number;
  offlineSweepIntervalMs: number;
  locationFlushIntervalMs: number;
  locationFlushBatchSize: number;
  offerTtlMs: number;
  dispatchPollIntervalMs: number;
  dispatchInitialRadiusKm: number;
  dispatchMaxRadiusKm: number;
  dispatchRadiusStepKm: number;
  dispatchConcurrency: number;
  dispatchBatchingEnabled: boolean;
  rateLimitEnabled: boolean;
  rateLimitDefaultPerMin: number;
  rateLimitLocationPerMin: number;
  baseDeliveryFeeCents: number;
  avgRiderSpeedKmh: number;
  geminiApiKey?: string;
  openaiApiKey?: string;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === 'true' || value === '1';
}

function parseIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseFloatEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const defaults: AppConfig = {
    port: parseIntEnv(process.env.PORT, 3000),
    host: process.env.HOST || '0.0.0.0',
    nodeEnv: process.env.NODE_ENV || 'development',
    logLevel: process.env.LOG_LEVEL || 'info',
    databasePath:
      process.env.DATABASE_PATH ||
      (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
        ? '/tmp/tomato.sqlite'
        : './data/tomato.sqlite'),
    jwtSecret: process.env.JWT_SECRET || 'tomato_dev_jwt_secret_change_in_prod',
    jwtExpiresInSeconds: parseIntEnv(process.env.JWT_EXPIRES_IN_SECONDS, 86400),
    paymentWebhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test',
    webhookToleranceSeconds: parseIntEnv(process.env.WEBHOOK_TOLERANCE_SECONDS, 300),
    enableEvalHooks: parseBool(process.env.ENABLE_EVAL_HOOKS, true),
    riderOfflineThresholdMs: parseIntEnv(process.env.RIDER_OFFLINE_THRESHOLD_MS, 60_000),
    offlineSweepIntervalMs: parseIntEnv(process.env.OFFLINE_SWEEP_INTERVAL_MS, 5_000),
    locationFlushIntervalMs: parseIntEnv(process.env.LOCATION_FLUSH_INTERVAL_MS, 1_000),
    locationFlushBatchSize: parseIntEnv(process.env.LOCATION_FLUSH_BATCH_SIZE, 100),
    offerTtlMs: parseIntEnv(process.env.OFFER_TTL_MS, 30_000),
    dispatchPollIntervalMs: parseIntEnv(process.env.DISPATCH_POLL_INTERVAL_MS, 100),
    dispatchInitialRadiusKm: parseFloatEnv(process.env.DISPATCH_INITIAL_RADIUS_KM, 5),
    dispatchMaxRadiusKm: parseFloatEnv(process.env.DISPATCH_MAX_RADIUS_KM, 15),
    dispatchRadiusStepKm: parseFloatEnv(process.env.DISPATCH_RADIUS_STEP_KM, 3),
    dispatchConcurrency: parseIntEnv(process.env.DISPATCH_CONCURRENCY, 4),
    dispatchBatchingEnabled: parseBool(process.env.DISPATCH_BATCHING_ENABLED, true),
    rateLimitEnabled: parseBool(process.env.RATE_LIMIT_ENABLED, true),
    rateLimitDefaultPerMin: parseIntEnv(process.env.RATE_LIMIT_DEFAULT_PER_MIN, 600),
    rateLimitLocationPerMin: parseIntEnv(process.env.RATE_LIMIT_LOCATION_PER_MIN, 1200),
    baseDeliveryFeeCents: parseIntEnv(process.env.BASE_DELIVERY_FEE_CENTS, 300),
    avgRiderSpeedKmh: parseFloatEnv(process.env.AVG_RIDER_SPEED_KMH, 24),
    geminiApiKey: process.env.GEMINI_API_KEY || undefined,
    openaiApiKey: process.env.OPENAI_API_KEY || undefined,
  };
  return { ...defaults, ...overrides };
}
