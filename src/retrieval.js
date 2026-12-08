import { pool, redis, tx, log } from './db.js';
import { cfg, model } from './config.js';
import { cacheKey, rrf, vectorLiteral, fail, citationAnswer } from './core.js';
import { queryEmbedding, generate } from './provider.js';
import { performance } from 'node:perf_hooks';
const select = `SELECT c.id,c.document_id,c.ordinal,c.page,c.text,d.title`;
const scope = ` FROM chunks c JOIN documents d ON d.id=c.document_id AND d.generation=c.generation WHERE d.owner_id=$1 AND d.status='ready' AND d.model=$2 AND ($3::uuid[] IS NULL OR d.id=ANY($3::uuid[]))`;
export const vectorSQL =
  select +
  `,1-(c.embedding <=> $4::vector) AS score` +
  scope +
  ` ORDER BY c.embedding <=> $4::vector LIMIT $5`;
// Stored lexemes avoid reparsing chunk text at query time. Rank partial matches
// using term frequency rather than cover density; prefer all-term matches.
export const keywordSQL =
  `WITH strict_query AS (
 SELECT plainto_tsquery('english'::regconfig,$4) AS strict
), query_terms AS (
 SELECT strict,replace(strict::text,' & ',' | ')::tsquery AS broad FROM strict_query
) ` +
  select +
  `,ts_rank(c.search_text_english,(SELECT broad FROM query_terms)) AS score` +
  scope +
  ` AND c.search_text_english @@ (SELECT broad FROM query_terms)
 ORDER BY (c.search_text_english @@ (SELECT strict FROM query_terms)) DESC,score DESC,c.id LIMIT $5`;
export async function keywordSearch(args, explain = false) {
  return tx(async (c) => {
    await c.query('SET LOCAL jit=off');
    return (
      await c.query((explain ? 'EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' : '') + keywordSQL, args)
    ).rows;
  });
}
export async function vectorSearch(args, exact, efSearch, explain = false) {
  return tx(async (c) => {
    if (exact) {
      await c.query('SET LOCAL enable_indexscan=off');
      await c.query('SET LOCAL enable_bitmapscan=off');
      await c.query('SET LOCAL enable_indexonlyscan=off');
    } else {
      await c.query('SET LOCAL enable_seqscan=off');
      await c.query("SELECT set_config('hnsw.ef_search',$1,true)", [String(efSearch)]);
      await c.query("SET LOCAL hnsw.iterative_scan='strict_order'");
    }
    return (
      await c.query((explain ? 'EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' : '') + vectorSQL, args)
    ).rows;
  });
}
async function revision(user) {
  const {
    rows: [r],
  } = await pool.query('SELECT revision FROM users WHERE id=$1', [user]);
  if (!r) throw fail(401, 'Invalid account');
  return r.revision;
}
async function assertScope(user, ids) {
  if (ids !== null) {
    const r = await pool.query(
      'SELECT id FROM documents WHERE owner_id=$1 AND id=ANY($2::uuid[])',
      [user, ids]
    );
    if (r.rowCount !== ids.length) throw fail(404, 'Document not found');
  }
}
export async function retrieve(user, input, { answer = false } = {}) {
  const start = performance.now();
  const rev = await revision(user);
  await assertScope(user, input.documentIds);
  const key = cacheKey(answer ? 'answer' : 'retrieval', [
    answer ? 'answer-v4' : 'retrieval-v3',
    user,
    rev,
    model,
    cfg.generation,
    cfg.context,
    input,
  ]);
  const checked = async (value) => {
    if ((await revision(user)) !== rev) throw fail(409, 'Document collection changed; retry query');
    return value;
  };
  if (input.cache) {
    const cached = await redis.get(key);
    if (cached) {
      const value = JSON.parse(cached);
      return checked({
        ...value,
        timing: {
          totalMs: performance.now() - start,
          embeddingMs: null,
          retrievalMs: null,
          generationMs: null,
          cacheHit: true,
          embeddingHit: null,
        },
      });
    }
  }
  const timings = {
    embeddingMs: null,
    retrievalMs: null,
    generationMs: null,
    cacheHit: false,
    embeddingHit: null,
  };
  const base = [user, model, input.documentIds];
  let vectors = [],
    keywords = [];
  const depth = input.method === 'hybrid' ? input.depth : input.topK;
  let v;
  if (input.method !== 'keyword') {
    const t = await queryEmbedding(input.query, redis, input.cache, user);
    v = t.vector;
    timings.embeddingMs = t.ms;
    timings.embeddingHit = t.hit;
  }
  const dbStart = performance.now();
  await Promise.all([
    input.method === 'keyword'
      ? null
      : vectorSearch([...base, vectorLiteral(v), depth], input.exact, input.efSearch).then(
          (r) => (vectors = r)
        ),
    input.method === 'semantic'
      ? null
      : keywordSearch([...base, input.query, depth]).then((r) => (keywords = r)),
  ]);
  timings.retrievalMs = performance.now() - dbStart;
  const rows =
    input.method === 'hybrid'
      ? rrf([vectors, keywords], input.rrfK, input.topK)
      : input.method === 'semantic'
        ? vectors
        : keywords;
  let result = { results: rows, method: input.method, provider: cfg.provider };
  if (answer) {
    let remaining = cfg.context;
    const context = [];
    for (const row of rows) {
      if (remaining <= 0) break;
      const text = row.text.slice(0, remaining);
      context.push({ ...row, text });
      remaining -= text.length;
    }
    const t = performance.now();
    const generated = await generate(input.query, context);
    timings.generationMs = performance.now() - t;
    result = { ...result, ...citationAnswer(generated, context) };
  }
  await checked(result);
  if (input.cache) await redis.set(key, JSON.stringify(result), 'EX', cfg.ttl);
  timings.totalMs = performance.now() - start;
  log('retrieval', { method: input.method, provider: cfg.provider, ...timings });
  return checked({ ...result, timing: timings });
}
