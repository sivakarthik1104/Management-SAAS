import 'dotenv/config';

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === 'true' || value === '1';
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 4000),
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',

  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://app_user:app_password@localhost:5432/knowledge_saas',
  databaseAdminUrl:
    process.env.DATABASE_ADMIN_URL ??
    'postgresql://postgres:postgres@localhost:5432/knowledge_saas',

  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  ingestStreamKey: process.env.INGEST_STREAM_KEY ?? 'ingest:documents',

  jwtAccessSecret:
    process.env.JWT_ACCESS_SECRET ?? 'dev-only-change-me-access-secret-32-chars',
  jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
  refreshTokenTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 14),
  cookieSecure: parseBool(process.env.COOKIE_SECURE, false),
  cookieSameSite: (process.env.COOKIE_SAME_SITE ?? 'lax').toLowerCase() as
    | 'lax'
    | 'strict'
    | 'none',
  cookieDomain: process.env.COOKIE_DOMAIN || undefined,

  s3Endpoint: process.env.S3_ENDPOINT || undefined,
  s3PublicEndpoint:
    process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || undefined,
  s3Region: process.env.S3_REGION ?? 'us-east-1',
  s3Bucket: process.env.S3_BUCKET ?? 'knowledge-docs',
  s3AccessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'minioadmin',
  s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'minioadmin',
  s3ForcePathStyle: parseBool(process.env.S3_FORCE_PATH_STYLE, true),

  llmProvider: (process.env.LLM_PROVIDER ?? 'mock').toLowerCase(),
  openaiApiKey: process.env.OPENAI_API_KEY ?? '',
  openaiBaseUrl: (
    process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1'
  ).replace(/\/$/, ''),
  chatModel: process.env.CHAT_MODEL ?? 'gpt-4o-mini',
  embeddingModel: process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
  embeddingDim: Number(process.env.EMBEDDING_DIM ?? 1536),

  stripeSecretKey: process.env.STRIPE_SECRET_KEY ?? '',
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
};
