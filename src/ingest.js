import { randomUUID } from 'node:crypto';
import { pool, queue, tx, log } from './db.js';
import { cfg, model } from './config.js';
import { chunkPages, vectorLiteral } from './core.js';
import { parseFile } from './parser.js';
import { embedMany } from './provider.js';
import { performance } from 'node:perf_hooks';
export const jobId = (id, generation) => `${id}-${generation}`;
export async function enqueue(id, generation) {
  await queue.add('index', { id, generation }, { jobId: jobId(id, generation) });
}
export async function recover() {
  const { rows } = await pool.query(
    "SELECT id,generation FROM documents WHERE status IN ('pending','processing') ORDER BY updated_at LIMIT 200"
  );
  for (const d of rows) {
    const job = await queue.getJob(jobId(d.id, d.generation));
    if (!job) await enqueue(d.id, d.generation);
    else if (['failed', 'completed'].includes(await job.getState()))
      await tx(async (c) => {
        const r = await c.query(
          "UPDATE documents SET status='failed',error='Ingestion did not complete; reindex to retry',claim=NULL,updated_at=now() WHERE id=$1 AND generation=$2 AND status IN ('pending','processing') RETURNING owner_id",
          [d.id, d.generation]
        );
        if (r.rowCount)
          await c.query('UPDATE users SET revision=revision+1 WHERE id=$1', [r.rows[0].owner_id]);
      });
  }
}
export async function ingest(job, { embed = embedMany } = {}) {
  const { id, generation } = job.data;
  const claim = randomUUID();
  const start = performance.now();
  const {
    rows: [d],
  } = await pool.query(
    "UPDATE documents SET status='processing',claim=$3,progress=0,error=NULL,updated_at=now() WHERE id=$1 AND generation=$2 AND status IN ('pending','processing') RETURNING *",
    [id, generation, claim]
  );
  if (!d) return { ignored: true };
  try {
    const chunks = chunkPages(await parseFile(d.file_type, d.content), cfg.size, cfg.overlap);
    if (!chunks.length || chunks.length > 10000)
      throw new Error('No chunks or chunk limit exceeded');
    const vectors = [];
    const embeddingTimes = [];
    for (let i = 0; i < chunks.length; i += cfg.batch) {
      const t = performance.now();
      vectors.push(...(await embed(chunks.slice(i, i + cfg.batch).map((c) => c.text))));
      embeddingTimes.push(performance.now() - t);
      const progress = Math.floor((90 * vectors.length) / chunks.length);
      await job.updateProgress(progress);
      await pool.query(
        'UPDATE documents SET progress=$4,updated_at=now() WHERE id=$1 AND generation=$2 AND claim=$3',
        [id, generation, claim, progress]
      );
    }
    if (vectors.length !== chunks.length) throw new Error('Embedding count mismatch');
    const committed = await tx(async (c) => {
      const r = await c.query(
        'SELECT owner_id FROM documents WHERE id=$1 AND generation=$2 AND claim=$3 FOR UPDATE',
        [id, generation, claim]
      );
      if (!r.rowCount) return false;
      await c.query('DELETE FROM chunks WHERE document_id=$1', [id]);
      for (const [i, p] of chunks.entries())
        await c.query(
          'INSERT INTO chunks(document_id,generation,ordinal,page,text,embedding) VALUES($1,$2,$3,$4,$5,$6::vector)',
          [id, generation, p.ordinal, p.page, p.text, vectorLiteral(vectors[i])]
        );
      await c.query(
        "UPDATE documents SET status='ready',claim=NULL,model=$2,progress=100,chunk_count=$3,updated_at=now() WHERE id=$1",
        [id, model, chunks.length]
      );
      await c.query('UPDATE users SET revision=revision+1 WHERE id=$1', [r.rows[0].owner_id]);
      return true;
    });
    const result = {
      committed,
      chunks: chunks.length,
      durationMs: performance.now() - start,
      embeddingBatchMs: embeddingTimes,
    };
    log('ingestion_complete', { id, generation, ...result });
    return result;
  } catch (e) {
    await pool.query(
      "UPDATE documents SET error=$4,status='pending',claim=NULL,updated_at=now() WHERE id=$1 AND generation=$2 AND claim=$3",
      [id, generation, claim, String(e.message).slice(0, 200)]
    );
    log('ingestion_attempt_failed', { id, generation, attempt: job.attemptsMade });
    throw e;
  }
}
