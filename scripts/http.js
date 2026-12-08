import { randomUUID } from 'node:crypto';
import { sleep } from '../src/core.js';
export const base = process.env.API_URL ?? 'http://api:3000';
export async function call(path, { token, method = 'GET', body, file } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let data;
  if (file) {
    data = new FormData();
    data.append('file', new Blob([file.text]), file.name);
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    data = JSON.stringify(body);
  }
  const r = await fetch(base + '/api' + path, {
    method,
    headers,
    body: data,
    signal: AbortSignal.timeout(120000),
  });
  const out = r.status === 204 ? null : await r.json();
  if (!r.ok) throw Error(`${method} ${path}: ${r.status} ${out?.error ?? ''}`);
  return out;
}
export async function account(prefix) {
  const email = `${prefix}-${randomUUID()}@example.test`;
  const { token } = await call('/auth/register', {
    method: 'POST',
    body: { email, password: 'benchmark-password' },
  });
  return { token, email };
}
export async function upload(token, name, text) {
  return call('/documents', { token, method: 'POST', file: { name, text } });
}
export async function waitReady(token, id) {
  for (let i = 0; i < 1200; i++) {
    const d = await call('/documents/' + id, { token });
    if (d.status === 'ready') return d;
    if (d.status === 'failed') throw Error(d.error);
    await sleep(250);
  }
  throw Error('Ingestion timeout');
}
