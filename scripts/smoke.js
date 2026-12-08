import { performance } from 'node:perf_hooks';
import { cfg } from '../src/config.js';
import { embedMany, generate } from '../src/provider.js';
import { citationAnswer } from '../src/core.js';
import { report } from './report.js';
try {
  if (cfg.provider !== 'gemini') throw Error('Set AI_PROVIDER=gemini and GEMINI_API_KEY');
  const text = 'The demonstration reactor requires a 42 minute warmup.';
  const a = performance.now();
  const vectors = await embedMany([text, 'The valve is made of zirconium.']);
  const query = await embedMany(['How long is the warmup?'], 'RETRIEVAL_QUERY');
  const embeddingMs = performance.now() - a;
  const t = performance.now();
  const raw = await generate('How long is the warmup?', [{ id: 'demo', text }]);
  const generationMs = performance.now() - t;
  const result = citationAnswer(raw, [{ id: 'demo', text }]);
  const passed =
    vectors.length === 2 &&
    query[0].length === 768 &&
    result.sources.length === 1 &&
    /42/.test(result.answer);
  await report('gemini-smoke', {
    status: passed ? 'passed' : 'failed',
    provider: 'gemini',
    embedding: cfg.embedding,
    generation: cfg.generation,
    embeddingMs,
    generationMs,
    answer: result.answer,
    sources: result.sources,
  });
  if (!passed) process.exitCode = 1;
} catch (e) {
  await report('gemini-smoke', { status: 'failed', error: e.message });
  process.exitCode = 1;
}
