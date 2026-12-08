const env = process.env;
const num = (k, d) => Number(env[k] ?? d);
export const cfg = {
  port: num('PORT', 3000),
  db: env.DATABASE_URL ?? 'postgresql://documind:documind@localhost:5432/documind',
  redis: env.REDIS_URL ?? 'redis://localhost:6379',
  secret: env.JWT_SECRET ?? 'local-development-only-change-this-secret',
  provider: env.AI_PROVIDER ?? 'mock',
  embedding: env.EMBED_MODEL ?? 'gemini-embedding-001',
  generation: env.GEN_MODEL ?? 'gemini-3.1-flash-lite',
  dim: 768,
  size: num('CHUNK_SIZE', 1000),
  overlap: num('CHUNK_OVERLAP', 150),
  concurrency: num('WORKER_CONCURRENCY', 2),
  ttl: num('CACHE_TTL', 300),
  key: env.GEMINI_API_KEY,
  apiInterval: num('AI_INTERVAL_MS', 1000),
  batch: num('EMBED_BATCH', 8),
  queue: 'documind-ingest',
  context: num('CONTEXT_CHARS', 12000),
};
for (const [name, value, min, max] of [
  ['CHUNK_SIZE', cfg.size, 32, 4000],
  ['CHUNK_OVERLAP', cfg.overlap, 0, Math.ceil(cfg.size / 2) - 1],
  ['WORKER_CONCURRENCY', cfg.concurrency, 1, 20],
  ['EMBED_BATCH', cfg.batch, 1, 32],
  ['CACHE_TTL', cfg.ttl, 1, 3600],
  ['AI_INTERVAL_MS', cfg.apiInterval, 0, 60000],
  ['CONTEXT_CHARS', cfg.context, 100, 50000],
])
  if (!Number.isInteger(value) || value < min || value > max) throw Error('Invalid ' + name);
if (!['mock', 'gemini'].includes(cfg.provider)) throw new Error('Invalid AI_PROVIDER');
if (cfg.provider === 'gemini' && !cfg.key) throw new Error('GEMINI_API_KEY is required');
export const model = cfg.provider === 'mock' ? 'mock-hash-v1-768' : `${cfg.embedding}-768`;
