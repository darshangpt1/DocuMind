import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool, queue, close, tx } from '../src/db.js';
import { cfg, model } from '../src/config.js';
import { ingest, recover, jobId } from '../src/ingest.js';
import { embedMany } from '../src/provider.js';
import { sleep } from '../src/core.js';
import { report } from './report.js';
import { performance } from 'node:perf_hooks';
export async function experiments() {
  if (process.env.ALLOW_TEST_DB !== 'yes' || cfg.provider !== 'mock')
    throw Error('Use isolated mock test stack');
  const api = request(createApp());
  const users = [];
  const checks = [];
  const prefix = randomUUID();
  let worker, conn;
  const run = async (name, fn) => {
    const t = performance.now();
    try {
      const detail = await fn();
      checks.push({ name, passed: true, ms: performance.now() - t, detail });
    } catch (e) {
      checks.push({ name, passed: false, ms: performance.now() - t, error: e.stack });
    }
    console.log(`${checks.at(-1).passed ? 'PASS' : 'FAIL'} ${name}`);
  };
  const reg = async (n) => {
    const email = `${prefix}-${n}@example.test`;
    const r = await api
      .post('/api/auth/register')
      .send({ email, password: 'testing-password' })
      .expect(201);
    const {
      rows: [u],
    } = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
    users.push(u.id);
    return { id: u.id, token: r.body.token };
  };
  const auth = (r, u) => r.set('Authorization', `Bearer ${u.token}`);
  const upload = (u, text, name = 'manual.txt') =>
    auth(api.post('/api/documents'), u).attach('file', Buffer.from(text), name);
  const search = (u, body, ask = false) =>
    auth(api.post(ask ? '/api/ask' : '/api/search'), u).send(body);
  const dbCount = async (id) =>
    (await pool.query('SELECT count(*)::int AS n FROM chunks WHERE document_id=$1', [id])).rows[0]
      .n;
  const wait = async (u, id, status = 'ready') => {
    for (let i = 0; i < 300; i++) {
      const r = await auth(api.get(`/api/documents/${id}`), u).expect(200);
      if (r.body.status === status) return r.body;
      if (r.body.status === 'failed' && status !== 'failed') throw Error(r.body.error);
      await sleep(200);
    }
    throw Error(`Timed out waiting for ${status}`);
  };
  try {
    let a, b, d, other, failed;
    let failureCalls = 0;
    const text =
      'The ALPHA-748 reactor uses a zirconium valve. Calibration requires a 42 minute warmup.';
    await run('health and auth', async () => {
      await api.get('/api/health').expect(200);
      await api.get('/api/documents').expect(401);
      a = await reg('a');
      b = await reg('b');
      await api
        .post('/api/auth/login')
        .send({ email: `${prefix}-a@example.test`, password: 'wrong-password' })
        .expect(401);
      await api
        .post('/api/auth/login')
        .send({ email: `${prefix}-a@example.test`, password: 'testing-password' })
        .expect(200);
    });
    await run('invalid uploads and input', async () => {
      await upload(a, 'bad', 'x.exe').expect(415);
      await upload(a, 'bad', 'x.pdf').expect(415);
      await search(a, { query: '', topK: 0 }).expect(400);
    });
    await run('24 simultaneous same-owner uploads, one document and job', async () => {
      const r = await Promise.all(Array.from({ length: 24 }, () => upload(a, text)));
      assert(r.every((x) => [200, 202].includes(x.status)));
      assert.equal(r.filter((x) => x.status === 202).length, 1);
      assert.equal(new Set(r.map((x) => x.body.id)).size, 1);
      d = r[0].body.id;
      assert.equal(
        (await pool.query('SELECT count(*)::int n FROM documents WHERE owner_id=$1', [a.id]))
          .rows[0].n,
        1
      );
      assert(await queue.getJob(jobId(d, 1)));
      assert.equal(await dbCount(d), 0);
      return { requests: r.length, created: 1, documents: 1 };
    });
    await run('identical file across users remains private', async () => {
      other = (await upload(b, text).expect(202)).body.id;
      assert.notEqual(d, other);
      await auth(api.get(`/api/documents/${d}`), b).expect(404);
      await search(b, { query: 'reactor', documentIds: [d] }).expect(404);
      await auth(api.delete(`/api/documents/${d}`), b).expect(404);
      await auth(api.post(`/api/documents/${d}/reindex`), b).expect(404);
    });
    await run('recover missing queue job and pending invisibility', async () => {
      await (await queue.getJob(jobId(d, 1))).remove();
      await recover();
      assert(await queue.getJob(jobId(d, 1)));
      assert.equal(
        (await search(a, { query: 'reactor', cache: false }).expect(200)).body.results.length,
        0
      );
    });
    conn = new Redis(cfg.redis, { maxRetriesPerRequest: null });
    worker = new Worker(
      cfg.queue,
      (job) =>
        ingest(job, {
          embed: async (texts) => {
            if (texts.some((t) => t.includes('FAILPERMANENT'))) throw Error('Injected failure');
            if (texts.some((t) => t.includes('FAILONCE')) && failureCalls++ === 0)
              throw Error('Injected transient failure');
            return embedMany(texts);
          },
        }),
      { connection: conn, concurrency: 4 }
    );
    worker.on('error', (e) => console.error('Worker error', e.message));
    await run('worker ingestion, vector dimension and database state', async () => {
      const r = await wait(a, d);
      await wait(b, other);
      assert.equal(r.model, model);
      assert.equal(r.chunk_count, await dbCount(d));
      const v = await pool.query(
        'SELECT vector_dims(embedding) dim FROM chunks WHERE document_id=$1',
        [d]
      );
      assert(v.rows.every((x) => x.dim === 768));
      return { chunks: r.chunk_count, dimensions: 768 };
    });
    await run('semantic exact, keyword, hybrid, filtering and citations', async () => {
      for (const method of ['semantic', 'keyword', 'hybrid']) {
        const r = await search(a, {
          query: 'zirconium valve',
          method,
          exact: true,
          cache: false,
        }).expect(200);
        assert(r.body.results.length);
        assert(r.body.results.every((x) => x.document_id === d));
      }
      assert.equal(
        (await search(a, { query: 'valve', documentIds: [] }).expect(200)).body.results.length,
        0
      );
      const r = await search(a, { query: 'valve' }, true).expect(200);
      assert.equal(r.body.sources[0].document_id, d);
    });
    await run('natural-language keyword retrieval and empty-query guard', async () => {
      for (const query of [
        'What is the warmup duration for the reactor?',
        'How are valves calibrated?',
        'Which document describes ALPHA-748?',
      ]) {
        const r = await search(a, { query, method: 'keyword', cache: false }).expect(200);
        assert(
          r.body.results.some((x) => x.document_id === d),
          query
        );
        assert(r.body.results.every((x) => x.document_id === d));
      }
      for (const query of ['the and is', 'qzxvnonexistent']) {
        const r = await search(a, { query, method: 'keyword', cache: false }).expect(200);
        assert.equal(r.body.results.length, 0, query);
      }
    });
    await run('cache hit, owner isolation and reindex invalidation', async () => {
      const q = { query: 'zirconium valve', method: 'keyword' };
      assert.equal((await search(a, q).expect(200)).body.timing.cacheHit, false);
      assert.equal((await search(a, q).expect(200)).body.timing.cacheHit, true);
      const cross = await search(b, q).expect(200);
      assert.equal(cross.body.timing.cacheHit, false);
      assert(cross.body.results.every((x) => x.document_id === other));
      await auth(api.post(`/api/documents/${d}/reindex`), a).expect(202);
      const r = await wait(a, d);
      assert.equal(r.generation, 2);
      assert.equal(r.chunk_count, await dbCount(d));
      assert.equal((await search(a, q).expect(200)).body.timing.cacheHit, false);
      const old = await pool.query(
        'SELECT count(*)::int n FROM chunks WHERE document_id=$1 AND generation<>2',
        [d]
      );
      assert.equal(old.rows[0].n, 0);
    });
    await run('repeated completed ingestion is ignored', async () => {
      const before = await dbCount(d);
      assert.equal((await ingest({ data: { id: d, generation: 2 } })).ignored, true);
      assert.equal(await dbCount(d), before);
    });
    await run('transient embedding failure retries and succeeds', async () => {
      const id = (await upload(a, 'FAILONCE reactor calibration').expect(202)).body.id;
      await wait(a, id);
      assert(failureCalls >= 2);
      assert.equal(await dbCount(id), 1);
    });
    await run('partial embedding failure never exposes chunks; terminal recovery', async () => {
      const good = 'ordinary words '.repeat(900);
      failed = (await upload(a, good + ' FAILPERMANENT').expect(202)).body.id;
      for (let i = 0; i < 150; i++) {
        const j = await queue.getJob(jobId(failed, 1));
        if (j && (await j.getState()) === 'failed') break;
        await sleep(200);
      }
      await recover();
      await wait(a, failed, 'failed');
      assert.equal(await dbCount(failed), 0);
      assert.equal(
        (await search(a, { query: 'ordinary', documentIds: [failed], cache: false }).expect(200))
          .body.results.length,
        0
      );
    });
    await run('database transaction rollback', async () => {
      await assert.rejects(
        tx(async (c) => {
          await c.query('UPDATE documents SET title=$2 WHERE id=$1', [d, 'rollback marker']);
          throw Error('rollback');
        })
      );
      assert.notEqual(
        (await pool.query('SELECT title FROM documents WHERE id=$1', [d])).rows[0].title,
        'rollback marker'
      );
    });
    await run('delete cascades chunks and invalidates cache', async () => {
      const q = { query: 'zirconium valve', documentIds: [d] };
      await search(a, q).expect(200);
      assert.equal((await search(a, q).expect(200)).body.timing.cacheHit, true);
      await auth(api.delete(`/api/documents/${d}`), a).expect(204);
      assert.equal(await dbCount(d), 0);
      await search(a, q).expect(404);
    });
  } finally {
    if (worker) await worker.close();
    if (conn) await conn.quit();
    if (users.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
  }
  const result = {
    status: checks.every((x) => x.passed) ? 'passed' : 'failed',
    provider: cfg.provider,
    checks,
    passed: checks.filter((x) => x.passed).length,
    failed: checks.filter((x) => !x.passed).length,
  };
  await report('experiments', result);
  return result;
}
if (process.argv[1]?.endsWith('experiments.js')) {
  try {
    const result = await experiments();
    if (result.failed) process.exitCode = 1;
  } catch (e) {
    await report('experiments', { status: 'failed', error: e.stack });
    process.exitCode = 1;
  } finally {
    await close();
  }
}
