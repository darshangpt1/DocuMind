import { performance } from 'node:perf_hooks';
import { account, call, upload, waitReady } from './http.js';
import { stats, mockEmbedding, vectorLiteral, sleep } from '../src/core.js';
import { pool, queue, close, tx } from '../src/db.js';
import { cfg, model } from '../src/config.js';
import { vectorSearch, keywordSearch } from '../src/retrieval.js';
import { jobId } from '../src/ingest.js';
import { report } from './report.js';
// Pre-fix query retained only for diagnostic comparison; never served to users.
const legacyKeywordSQL = `WITH strict_query AS (SELECT plainto_tsquery('english'::regconfig,$4) AS strict), query_terms AS (SELECT strict,replace(strict::text,' & ',' | ')::tsquery AS broad FROM strict_query)
 SELECT c.id,c.document_id,c.ordinal,c.page,c.text,d.title,ts_rank_cd(to_tsvector('english'::regconfig,c.text),(SELECT broad FROM query_terms)) AS score
 FROM chunks c JOIN documents d ON d.id=c.document_id AND d.generation=c.generation
 WHERE d.owner_id=$1 AND d.status='ready' AND d.model=$2 AND ($3::uuid[] IS NULL OR d.id=ANY($3::uuid[]))
 AND to_tsvector('english'::regconfig,c.text) @@ (SELECT broad FROM query_terms)
 ORDER BY (to_tsvector('english'::regconfig,c.text) @@ (SELECT strict FROM query_terms)) DESC,score DESC,c.id LIMIT $5`;
async function keywordDiagnostics(args) {
  const out = {};
  for (const [label, off] of [
    ['legacy-default-jit', false],
    ['legacy-jit-off', true],
  ]) {
    out[label] = await tx(async (c) => {
      const setting = (await c.query('SHOW jit')).rows[0].jit;
      if (off) await c.query('SET LOCAL jit=off');
      const plan = (
        await c.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + legacyKeywordSQL, args)
      ).rows[0]['QUERY PLAN'];
      return { defaultJit: setting, plan };
    });
  }
  out.optimized = { plan: (await keywordSearch(args, true))[0]['QUERY PLAN'] };
  return out;
}
const count = Number(process.env.BENCH_DOCS ?? 50),
  reps = Number(process.env.BENCH_REPS ?? 30),
  concurrency = Number(process.env.BENCH_CONCURRENCY ?? 10),
topK = Number(process.env.BENCH_TOP_K ?? 10);
let acct;
const results = [];
const timings = [];
const ingestion = [];
const plans = {};
const ensure = () => {
  if (
    process.env.ALLOW_TEST_DB !== 'yes' ||
    cfg.provider !== 'mock' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10000 ||
    !Number.isInteger(reps) ||
    reps < 5 ||
    reps > 1000 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 50 ||
    !Number.isInteger(topK) ||
    topK < 1 ||
    topK > 20
  )
    throw Error(
      'Use isolated mock stack, 1–10000 documents, 5–1000 repetitions, 1–50 concurrent requests'
    );
};
async function measure(label, body, { parallel = 1, warm = false, ask = false } = {}) {
  const path = ask ? '/ask' : '/search';
  body = { ...body, topK };
  const samples = [],
    errors = [];
  const query = (i) => `reactor valve code ITEM-${i % count}`;
  if (warm)
    for (let i = 0; i < Math.min(reps, count); i++)
      await call(path, { token: acct.token, method: 'POST', body: { ...body, query: query(i) } });
  const wall = performance.now();
  for (let i = 0; i < reps; i += parallel)
    await Promise.all(
      Array.from({ length: Math.min(parallel, reps - i) }, async (_, j) => {
        const t = performance.now();
        try {
          const r = await call(path, {
            token: acct.token,
            method: 'POST',
            body: { ...body, query: query(i + j) },
          });
          samples.push({ httpMs: performance.now() - t, ...r.timing });
        } catch (e) {
          errors.push(e.message);
        }
      })
    );
  const seconds = (performance.now() - wall) / 1000;
  const series = (k) => stats(samples.map((s) => s[k]).filter(Number.isFinite));
  const row = {
    label,
    parallel,
    attempts: reps,
    success: samples.length,
    errors: errors.length,
    errorsSample: errors.slice(0, 3),
    requestsPerSecond: samples.length / seconds,
    httpMs: series('httpMs'),
    databaseMs: series('retrievalMs'),
    embeddingMs: series('embeddingMs'),
    generationMs: series('generationMs'),
    cacheHitRate: samples.length ? samples.filter((s) => s.cacheHit).length / samples.length : null,
    embeddingHitRate: samples.filter((s) => s.embeddingHit !== null).length
      ? samples.filter((s) => s.embeddingHit).length /
        samples.filter((s) => s.embeddingHit !== null).length
      : null,
  };
  results.push(row);
  timings.push({ label, samples });
  console.log(label, row.httpMs);
}
try {
  ensure();
  acct = await account('bench');
  const wall = performance.now();
  for (let i = 0; i < count; i += concurrency)
    await Promise.all(
      Array.from({ length: Math.min(concurrency, count - i) }, async (_, j) => {
        const idx = i + j;
        const t = performance.now();
        const d = await upload(
          acct.token,
          `item-${idx}.txt`,
          Array.from(
            { length: 12 },
            (_, k) =>
              `ITEM-${idx} reactor valve section ${k}. ${'Calibration procedures include inspection pressure checks and safety review. '.repeat(5)}`
          ).join('\n')
        );
        const ready = await waitReady(acct.token, d.id);
        let job;
        for (let attempt = 0; attempt < 20; attempt++) {
          job = await queue.getJob(jobId(d.id, ready.generation));
          if (job && (await job.getState()) === 'completed') break;
          await sleep(50);
        }
        ingestion.push({
          id: d.id,
          ms: performance.now() - t,
          chunks: ready.chunk_count,
          worker: job?.returnvalue ?? null,
        });
      })
    );
  const ingestSeconds = (performance.now() - wall) / 1000;
  const {
    rows: [u],
  } = await pool.query('SELECT id FROM users WHERE email=$1', [acct.email]);
  await pool.query('ANALYZE documents');
  await pool.query('ANALYZE chunks');
  const {
    rows: [db],
  } = await pool.query(
    'SELECT count(*)::int AS documents,coalesce(sum(chunk_count),0)::int AS chunks FROM documents WHERE owner_id=$1',
    [u.id]
  );
  const {
    rows: [actual],
  } = await pool.query(
    'SELECT count(*)::int n FROM chunks c JOIN documents d ON d.id=c.document_id WHERE d.owner_id=$1 AND c.generation=d.generation',
    [u.id]
  );
  if (db.documents !== count || db.chunks !== actual.n) throw Error('Database corpus mismatch');
  const args = [u.id, model, null, vectorLiteral(mockEmbedding('reactor valve code ITEM-0')), topK];
  for (const [name, exact] of [
    ['exact', true],
    ['indexed', false],
  ]) {
    plans[name] = (await vectorSearch(args, exact, 80, true))[0]['QUERY PLAN'];
  }
  const keywordPlans = await keywordDiagnostics([
    u.id,
    model,
    null,
    'reactor valve code ITEM-0',
    30,
  ]);
  const usedHnsw = JSON.stringify(plans.indexed).includes('chunks_hnsw');

const exactUsesHnsw = JSON.stringify(plans.exact).includes('chunks_hnsw');

if (!usedHnsw) {
  throw new Error('HNSW index was not used in the indexed query plan');
}

if (exactUsesHnsw) {
  throw new Error('Exact search unexpectedly used the HNSW index');
}
  const overlap = [];
  for (let i = 0; i < Math.min(count, 30); i++) {
    const a = [u.id, model, null, vectorLiteral(mockEmbedding(`reactor valve code ITEM-${i}`)), topK];
    const exact = await vectorSearch(a, true, 80);
    const approx = await vectorSearch(a, false, 80);
    const set = new Set(exact.map((x) => x.id));
    overlap.push(exact.length ? approx.filter((x) => set.has(x.id)).length / exact.length : 0);
  }
  for (const [label, body] of [
    ['semantic-exact', { method: 'semantic', exact: true }],
    ['semantic-indexed-candidate', { method: 'semantic' }],
    ['keyword', { method: 'keyword' }],
    ['hybrid', { method: 'hybrid' }],
  ])
    await measure(label, { ...body, cache: false });
  await measure('hybrid-concurrent', { method: 'hybrid', cache: false }, { parallel: concurrency });
  await measure('mock-answer-cache-disabled', { method: 'hybrid', cache: false }, { ask: true });
  await measure('mock-answer-warm', { method: 'hybrid', cache: true }, { warm: true, ask: true });
const compare = (a, b, metric = 'httpMs') => {
  const x = results.find((r) => r.label === a)?.[metric]?.p95;
  const y = results.find((r) => r.label === b)?.[metric]?.p95;

  const valid =
    Number.isFinite(x) && Number.isFinite(y) && x > 0;

  return {
    baseline: a,
    comparison: b,
    metric,
    baselineP95Ms: x ?? null,
    comparisonP95Ms: y ?? null,
    p95ChangePct: valid ? (100 * (y - x)) / x : null,
    p95ReductionPct: valid ? (100 * (x - y)) / x : null,
  };
};
  const comparisons = [
  compare('semantic-exact', 'semantic-indexed-candidate', 'databaseMs'),
  compare('semantic-exact', 'semantic-indexed-candidate', 'httpMs'),
  compare('mock-answer-cache-disabled', 'mock-answer-warm'),
  compare('hybrid', 'hybrid-concurrent'),
];
  const settings = (
    await pool.query(
      "SELECT name,setting,unit FROM pg_settings WHERE name IN ('shared_buffers','work_mem','effective_cache_size','max_connections')"
    )
  ).rows;
  const version = (
    await pool.query(
      "SELECT version() postgres,(SELECT extversion FROM pg_extension WHERE extname='vector') pgvector"
    )
  ).rows[0];
  const status = results.some((r) => r.errors) ? 'failed' : 'completed';
  await report('benchmark', {
    status,
    provider: 'mock lexical hash; NOT Gemini',
    corpus: 'synthetic',
    documents: db.documents,
    chunks: db.chunks,
    dimensions: 768,
    topK,
    repetitions: reps,
    concurrency,
    dbSettings: settings,
    dbVersion: version,
    workerConcurrency: cfg.concurrency,
    ingestion: {
      elapsedSeconds: ingestSeconds,
      documentsPerSecond: count / ingestSeconds,
      chunksPerSecond: db.chunks / ingestSeconds,
      documentMs: stats(ingestion.map((x) => x.ms)),
      embeddingBatchMs: stats(ingestion.flatMap((x) => x.worker?.embeddingBatchMs ?? [])),
      samples: ingestion,
    },
    hnswPlanConfirmed: usedHnsw,
exactSearchWithoutHnsw: !exactUsesHnsw,
    approximateOverlapWithExact: stats(overlap),
    plans,
    keywordPlans,
    results,
    comparisons,
    rawSamples: timings,
  });
  if (status === 'failed') process.exitCode = 1;
} catch (e) {
  await report('benchmark', { status: 'failed', error: e.stack, results });
  process.exitCode = 1;
} finally {
  if (acct) await pool.query('DELETE FROM users WHERE email=$1', [acct.email]);
  await close();
}
