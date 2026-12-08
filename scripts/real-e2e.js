import { account, call, upload, waitReady } from './http.js';
import { cfg } from '../src/config.js';
import { pool, close } from '../src/db.js';
import { report } from './report.js';
import { stats } from '../src/core.js';
import { performance } from 'node:perf_hooks';
let a;
const samples = [];
try {
  if (cfg.provider !== 'gemini') throw Error('Real Gemini provider required');
  a = await account('real-e2e');
  const start = performance.now();
  const d = await upload(
    a.token,
    'reactor.txt',
    'The experimental reactor must warm up for 42 minutes before feed is introduced.'
  );
  const ready = await waitReady(a.token, d.id);
  const ingestionMs = performance.now() - start;
  const supported = 'How many minutes must the reactor warm up?';
  async function ask(label, query, cache, expectSupported) {
    const t = performance.now();
    const r = await call('/ask', {
      token: a.token,
      method: 'POST',
      body: { query, documentIds: [d.id], method: 'hybrid', cache },
    });
    const correct = expectSupported
      ? r.sources.some((s) => s.document_id === d.id) && /\b42\b/.test(r.answer)
      : r.sources.length === 0 && /insufficient/i.test(r.answer);
    const passed =
      correct && (label === 'warm' ? r.timing.cacheHit === true : r.timing.cacheHit === false);
    samples.push({
      label,
      query,
      httpMs: performance.now() - t,
      ...r.timing,
      passed,
      answer: r.answer,
      sourceCount: r.sources.length,
    });
  }
  for (let i = 0; i < 3; i++) await ask('uncached', supported, false, true);
  await ask('prime', supported, true, true);
  for (let i = 0; i < 5; i++) await ask('warm', supported, true, true);
  await ask('unsupported', 'What salary does the company pay its employees?', false, false);
  await ask('unsupported', 'What is the capital city of Australia?', false, false);
  const latency = (label) => stats(samples.filter((s) => s.label === label).map((s) => s.httpMs));
  const uncached = latency('uncached'),
    warm = latency('warm');
  const passed = samples.every((s) => s.passed);
  await report('gemini-e2e', {
    status: passed ? 'passed' : 'failed',
    provider: 'gemini',
    embedding: cfg.embedding,
    generation: cfg.generation,
    documents: 1,
    chunks: ready.chunk_count,
    ingestionMs,
    samples,
    uncached,
    warm,
    meanReductionPct: 100 * (1 - warm.mean / uncached.mean),
    note: 'Small repeated-query smoke experiment (3 uncached and 5 warm requests); not a statistically robust latency benchmark. Two unsupported questions test abstention, not general hallucination rate.',
  });
  if (!passed) process.exitCode = 1;
} catch (e) {
  await report('gemini-e2e', { status: 'failed', error: e.stack, samples });
  process.exitCode = 1;
} finally {
  if (a) await pool.query('DELETE FROM users WHERE email=$1', [a.email]);
  await close();
}
