import 'dotenv/config';

function clean(value: string | undefined, fallback = ''): string {
  if (value === undefined) return fallback;
  return value.trim().replace(/^["']+|["']+$/g, '').trim();
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  const c = clean(value);
  if (!c) return fallback;
  return c.toLowerCase() === 'true' || c === '1';
}

export const env = {
  nodeEnv: clean(process.env.NODE_ENV, 'development'),
  port: Number(clean(process.env.PORT, '4000')) || 4000,
  appUrl: clean(process.env.APP_URL, 'http://localhost:3000'),
  corsOrigin: clean(process.env.CORS_ORIGIN, 'http://localhost:3000'),

  databaseUrl: clean(
    process.env.DATABASE_URL,
    'postgresql://app_user:app_password@localhost:5432/knowledge_saas',
  ),
  databaseAdminUrl: clean(
    process.env.DATABASE_ADMIN_URL,
    'postgresql://postgres:postgres@localhost:5432/knowledge_saas',
  ),

  redisUrl: clean(process.env.REDIS_URL, 'redis://localhost:6379'),
  ingestStreamKey: clean(process.env.INGEST_STREAM_KEY, 'ingest:documents'),

  jwtAccessSecret: clean(
    process.env.JWT_ACCESS_SECRET,
    'dev-only-change-me-access-secret-32-chars',
  ),
  jwtAccessTtl: clean(process.env.JWT_ACCESS_TTL, '15m'),
  refreshTokenTtlDays: Number(clean(process.env.REFRESH_TOKEN_TTL_DAYS, '14')) || 14,
  cookieSecure: parseBool(process.env.COOKIE_SECURE, false),
  cookieSameSite: clean(process.env.COOKIE_SAME_SITE, 'lax').toLowerCase() as
    | 'lax'
    | 'strict'
    | 'none',
  cookieDomain: clean(process.env.COOKIE_DOMAIN) || undefined,

  storageProvider: clean(process.env.STORAGE_PROVIDER, 'postgres').toLowerCase(),
  s3Endpoint: clean(process.env.S3_ENDPOINT) || undefined,
  s3PublicEndpoint:
    clean(process.env.S3_PUBLIC_ENDPOINT) ||
    clean(process.env.S3_ENDPOINT) ||
    undefined,
  s3Region: clean(process.env.S3_REGION, 'us-east-1'),
  s3Bucket: clean(process.env.S3_BUCKET, 'knowledge-docs'),
  s3AccessKeyId: clean(process.env.S3_ACCESS_KEY_ID, 'minioadmin'),
  s3SecretAccessKey: clean(process.env.S3_SECRET_ACCESS_KEY, 'minioadmin'),
  s3ForcePathStyle: parseBool(process.env.S3_FORCE_PATH_STYLE, true),

  llmProvider: clean(process.env.LLM_PROVIDER, 'mock').toLowerCase(),
  openaiApiKey: clean(process.env.OPENAI_API_KEY),
  openaiBaseUrl: clean(
    process.env.OPENAI_BASE_URL,
    'https://api.openai.com/v1',
  ).replace(/\/$/, ''),
  chatModel: clean(process.env.CHAT_MODEL, 'gpt-4o-mini'),
  embeddingModel: clean(process.env.EMBEDDING_MODEL, 'text-embedding-3-small'),
  embeddingDim: Number(clean(process.env.EMBEDDING_DIM, '1536')) || 1536,

  stripeSecretKey: clean(process.env.STRIPE_SECRET_KEY),
  stripeWebhookSecret: clean(process.env.STRIPE_WEBHOOK_SECRET),
};
