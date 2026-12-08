import { createHash } from 'node:crypto';
export const hash = (x) => createHash('sha256').update(x).digest('hex');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function fail(status, message) {
  return Object.assign(new Error(message), { status });
}
export function chunkPages(pages, size = 1000, overlap = 150) {
  if (
    !Number.isInteger(size) ||
    !Number.isInteger(overlap) ||
    size < 32 ||
    overlap < 0 ||
    overlap >= size / 2
  )
    throw new Error('Invalid chunk settings');
  const result = [];
  for (const p of pages) {
    const text = p.text.replace(/\r\n/g, '\n').trim();
    let start = 0;
    while (start < text.length) {
      let end = Math.min(start + size, text.length);
      if (end < text.length) {
        const cut = text.lastIndexOf(' ', end);
        if (cut > start + size * 0.65) end = cut;
      }
      const content = text.slice(start, end).trim();
      if (content) result.push({ ordinal: result.length, page: p.page ?? null, text: content });
      if (end === text.length) break;
      start = end - overlap;
    }
  }
  return result;
}
export function rrf(lists, k = 60, top = 10) {
  const scores = new Map();
  for (const list of lists) {
    const seen = new Set();
    list.forEach((row, i) => {
      if (seen.has(row.id)) return;
      seen.add(row.id);
      const prev = scores.get(row.id);
      scores.set(row.id, { ...row, score: (prev?.score ?? 0) + 1 / (k + i + 1) });
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)))
    .slice(0, top);
}
export function cacheKey(kind, config) {
  return `dm:${kind}:${hash(JSON.stringify(config))}`;
}
export function validateVector(v, dim = 768) {
  if (
    !Array.isArray(v) ||
    v.length !== dim ||
    v.some((x) => !Number.isFinite(x)) ||
    !v.some((x) => x !== 0)
  )
    throw new Error('Invalid embedding vector');
  return v;
}
export function vectorLiteral(v) {
  return '[' + validateVector(v).join(',') + ']';
}
export function mockEmbedding(text, dim = 768) {
  const v = Array(dim).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? []) {
    const h = hash(word);
    v[parseInt(h.slice(0, 8), 16) % dim] += 1;
  }
  if (!v.some(Boolean)) v[0] = 1;
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}
export function metrics(ids, relevant, k) {
  const truth = new Set(relevant);
  if (!truth.size) return null;
  const seen = new Set();
  let hits = 0,
    rank = 0;
  ids.slice(0, k).forEach((id, i) => {
    if (truth.has(id) && !seen.has(id)) {
      hits++;
      if (!rank) rank = i + 1;
    }
    seen.add(id);
  });
  return {
    recall: hits / truth.size,
    precision: hits / k,
    hitRate: Number(hits > 0),
    mrr: rank ? 1 / rank : 0,
  };
}
export function stats(values) {
  if (!values.length) return { n: 0 };
  const a = [...values].sort((x, y) => x - y);
  const q = (p) => a[Math.max(0, Math.ceil(p * a.length) - 1)];
  return {
    n: a.length,
    mean: a.reduce((x, y) => x + y, 0) / a.length,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    min: a[0],
    max: a.at(-1),
  };
}
export function citationAnswer(answer, rows) {
  const abstention = {
    answer: 'Insufficient supported evidence in the selected documents.',
    sources: [],
  };
  // A pure refusal is not a factual claim. Do not attach retrieved passages to it.
  // Match the complete refusal, not arbitrary answers that mention insufficient evidence.
  const plain = answer
    .replace(/\[\d+\]/g, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /^insufficient(?: supported)? evidence(?: in the (?:selected|provided) (?:documents|passages))?\s*[.!]?$/i.test(
      plain
    )
  )
    return abstention;
  const ids = [...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  if (!ids.length || ids.some((i) => i < 1 || i > rows.length)) return abstention;
  return { answer, sources: [...new Set(ids)].map((i) => ({ citation: i, ...rows[i - 1] })) };
}
export function searchInput(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw fail(400, 'Invalid request body');
  const {
    query,
    method = 'hybrid',
    topK = 5,
    depth = 30,
    rrfK = 60,
    documentIds = null,
    cache = true,
    exact = false,
    efSearch = 80,
  } = body;
  if (typeof query !== 'string' || !query.trim() || query.length > 2000)
    throw fail(400, 'Query must contain 1–2000 characters');
  if (
    !['semantic', 'keyword', 'hybrid'].includes(method) ||
    !Number.isInteger(topK) ||
    topK < 1 ||
    topK > 20 ||
    !Number.isInteger(depth) ||
    depth < topK ||
    depth > 100 ||
    !Number.isInteger(rrfK) ||
    rrfK < 1 ||
    rrfK > 1000 ||
    !Number.isInteger(efSearch) ||
    efSearch < 40 ||
    efSearch > 1000 ||
    typeof cache !== 'boolean' ||
    typeof exact !== 'boolean'
  )
    throw fail(400, 'Invalid retrieval settings');
  if (
    documentIds !== null &&
    (!Array.isArray(documentIds) ||
      documentIds.length > 100 ||
      documentIds.some(
        (x) =>
          typeof x !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)
      ))
  )
    throw fail(400, 'Invalid document IDs');
  return {
    query: query.trim(),
    method,
    topK,
    depth,
    rrfK,
    documentIds: documentIds === null ? null : [...new Set(documentIds)].sort(),
    cache,
    exact,
    efSearch,
  };
}
export function fileType(name, buffer) {
  const ext = name.toLowerCase().split('.').pop();
  if (!['pdf', 'txt', 'md', 'csv'].includes(ext)) throw fail(415, 'Unsupported file type');
  if (!buffer.length) throw fail(400, 'Empty file');
  if (ext === 'pdf' && buffer.subarray(0, 5).toString() !== '%PDF-')
    throw fail(415, 'Invalid PDF signature');
  if (ext !== 'pdf') {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw fail(415, 'Expected UTF-8 text');
    }
    if (buffer.includes(0)) throw fail(415, 'Binary file not supported');
  }
  return ext;
}
