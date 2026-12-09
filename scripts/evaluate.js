import { readFile } from 'node:fs/promises';
import { account, upload, waitReady, call } from './http.js';
import { metrics, stats } from '../src/core.js';
import { pool, close } from '../src/db.js';
import { cfg } from '../src/config.js';
import { report } from './report.js';
import { performance } from 'node:perf_hooks';
let acct;
const output = [];
try {
  const corpus = JSON.parse(await readFile('fixtures/corpus.json', 'utf8'));
  acct = await account('eval');
  const docs = new Map();
  for (const item of corpus) {
    const d = await upload(acct.token, item.title + '.txt', item.text);
    const ready = await waitReady(acct.token, d.id);
    if (ready.chunk_count !== 1)
      throw Error('Evaluation labels assume one chunk per fixture; restore default chunk settings');
    const {
      rows: [c],
    } = await pool.query('SELECT id FROM chunks WHERE document_id=$1 AND generation=$2', [
      d.id,
      ready.generation,
    ]);
    docs.set(item.id, c.id);
  }
  const questions = corpus
    .flatMap((d) =>
      d.questions.map((query, i) => ({
        query,
        relevant: [docs.get(d.id)],
        split: i === 0 ? 'development' : 'holdout',
      }))
    )
    .concat([
      { query: 'What is the capital of Australia?', relevant: [], split: 'unsupported' },
      { query: 'Who won the 1986 FIFA World Cup?', relevant: [], split: 'unsupported' },
    ]);
  for (const [method, exact] of [
    ['semantic', true],
    ['semantic', false],
    ['keyword', false],
    ['hybrid', false],
  ]) {
    const records = [];
    for (const q of questions) {
      const t = performance.now();
      const r = await call('/search', {
        token: acct.token,
        method: 'POST',
        body: { query: q.query, method, exact, topK: 5, cache: false },
      });
      const ids = r.results.map((x) => x.id);
      records.push({
        ...q,
        ids,
        metrics: metrics(ids, q.relevant, 5),
        httpMs: performance.now() - t,
        databaseMs: r.timing.retrievalMs,
      });
    }
    const summarize = (rows) => {
  const mean = (k) =>
    rows.reduce((a, b) => a + b.metrics[k], 0) / rows.length;

  return {
    n: rows.length,
    recallAt5: mean('recall'),
    precisionAt5: mean('precision'),
    hitRateAt5: mean('hitRate'),
    mrr: mean('mrr'),
    httpMs: stats(rows.map((r) => r.httpMs)),
    databaseMs: stats(rows.map((r) => r.databaseMs)),
  };
};

output.push({
  method,
  exact,
  allLabeled: summarize(
    records.filter((r) => r.split !== 'unsupported')
  ),
  development: summarize(
    records.filter((r) => r.split === 'development')
  ),
  holdout: summarize(
    records.filter((r) => r.split === 'holdout')
  ),
      unsupported: records
        .filter((r) => r.split === 'unsupported')
        .map((r) => ({ query: r.query, returned: r.ids.length })),
      records,
    });
  }
  await report('evaluation', {
    status: 'completed',
    provider: cfg.provider,
    embeddingModel: cfg.embedding,
    corpus: 'self-authored controlled fixtures; labels not independently reviewed',
    questions: questions.length,
labeledQuestions: questions.filter(
  (q) => q.split !== 'unsupported'
).length,
developmentQuestions: questions.filter(
  (q) => q.split === 'development'
).length,
holdoutQuestions: questions.filter(
  (q) => q.split === 'holdout'
).length,
unsupportedQuestions: questions.filter(
  (q) => q.split === 'unsupported'
).length,
documents: corpus.length,
    methods: output,
    comparisons: output.map((r) => ({
      method: r.method,
      exact: r.exact,
      recallDelta: r.holdout.recallAt5 - output[0].holdout.recallAt5,
      mrrDelta: r.holdout.mrr - output[0].holdout.mrr,
    })),
  });
} catch (e) {
  await report('evaluation', { status: 'failed', error: e.stack, methods: output });
  process.exitCode = 1;
} finally {
  if (acct) await pool.query('DELETE FROM users WHERE email=$1', [acct.email]);
  await close();
}
