import assert from 'node:assert/strict';
import {
  chunkPages,
  hash,
  rrf,
  cacheKey,
  metrics,
  stats,
  citationAnswer,
  searchInput,
  fileType,
  mockEmbedding,
  validateVector,
} from '../src/core.js';
import { parseFile } from '../src/parser.js';
export const cases = {
  'SHA-256 known vector': () =>
    assert.equal(hash('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
  'chunk overlap and bounded length': () => {
    const t = '0123456789'.repeat(20);
    const c = chunkPages([{ page: 2, text: t }], 50, 10);
    assert.equal(c[0].text.slice(-10), c[1].text.slice(0, 10));
    assert(c.every((x) => x.text.length <= 50 && x.page === 2));
    assert.equal(c.map((x) => x.text).join('').length, 240);
  },
  'empty pages and invalid configuration': () => {
    assert.deepEqual(chunkPages([{ text: ' ' }]), []);
    assert.throws(() => chunkPages([{ text: 'abc' }], 50, 50));
  },
  'RRF ranks shared candidate first': () => {
    const a = { id: 'a' },
      b = { id: 'b' },
      c = { id: 'c' };
    assert.equal(
      rrf([
        [a, b],
        [c, b],
      ])[0].id,
      'b'
    );
    assert.equal(rrf([[a, a]])[0].score, 1 / 61);
  },
  'cache keys isolate scope and revisions': () => {
    assert.notEqual(cacheKey('a', ['u', 1]), cacheKey('a', ['u', 2]));
    assert.notEqual(cacheKey('a', ['u', 1]), cacheKey('a', ['v', 1]));
  },
  'retrieval metric multiple relevance': () => {
    assert.deepEqual(metrics(['x', 'a', 'z'], ['a', 'b'], 3), {
      recall: 0.5,
      precision: 1 / 3,
      hitRate: 1,
      mrr: 0.5,
    });
    assert.equal(metrics(['a'], [], 1), null);
  },
  'duplicate retrieval IDs preserve true first-hit rank': () => {
    assert.equal(metrics(['x', 'x', 'a'], ['a'], 3).mrr, 1 / 3);
    assert.equal(metrics(['a', 'a', 'b'], ['a', 'b'], 3).recall, 1);
  },
  'percentiles nearest rank': () => {
    assert.deepEqual(stats([3, 1, 2]), { n: 3, mean: 2, p50: 2, p95: 3, p99: 3, min: 1, max: 3 });
  },
  'citation IDs bounded and unique': () => {
    assert.equal(citationAnswer('a [1] [1]', [{ id: 'x' }]).sources.length, 1);
    assert.equal(citationAnswer('a [2]', [{ id: 'x' }]).sources.length, 0);
  },
  'pure abstention removes spurious citations': () => {
    const rows = [{ id: 'x', text: 'Reactor warmup is 42 minutes.' }];
    const expected = {
      answer: 'Insufficient supported evidence in the selected documents.',
      sources: [],
    };
    for (const text of [
      'Insufficient evidence [1].',
      'Insufficient evidence.',
      '**Insufficient evidence** [1].',
      'Insufficient evidence in the provided passages [1].',
    ])
      assert.deepEqual(citationAnswer(text, rows), expected);
  },
  'supported claim about insufficient evidence retains citation': () => {
    const rows = [{ id: 'x', text: 'The committee found insufficient evidence.' }];
    assert.deepEqual(citationAnswer('The committee found insufficient evidence [1].', rows), {
      answer: 'The committee found insufficient evidence [1].',
      sources: [{ citation: 1, ...rows[0] }],
    });
  },
  'input validation and canonical scope': () => {
    assert.throws(() => searchInput(null));
    assert.throws(() => searchInput({ query: '', topK: 1 }));
    assert.throws(() => searchInput({ query: 'a', topK: 21 }));
    assert.throws(() => searchInput({ query: 'a', documentIds: ['bad'] }));
    assert.deepEqual(searchInput({ query: ' a ', documentIds: [] }).documentIds, []);
  },
  'file checks reject binary and spoofed PDF': () => {
    assert.equal(fileType('a.MD', Buffer.from('ok')), 'md');
    assert.throws(() => fileType('a.pdf', Buffer.from('wrong')));
    assert.throws(() => fileType('a.txt', Buffer.from([0])));
  },
  'text parsing preserves text': async () => {
    assert.deepEqual(await parseFile('txt', Buffer.from('hello')), [{ page: null, text: 'hello' }]);
    await assert.rejects(() => parseFile('txt', Buffer.from(' ')));
  },
  'mock vectors deterministic and nonzero': () => {
    const a = mockEmbedding('hello world');
    assert.deepEqual(a, mockEmbedding('world hello'));
    assert.equal(a.length, 768);
    assert(Math.abs(Math.hypot(...a) - 1) < 1e-9);
    assert.throws(() => validateVector([1]));
  },
};
