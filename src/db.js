import pg from 'pg';
import Redis from 'ioredis';
import { Queue } from 'bullmq';
import { cfg } from './config.js';
export const pool = new pg.Pool({ connectionString: cfg.db, max: 15 });
export const redis = new Redis(cfg.redis, { maxRetriesPerRequest: 2 });
export const queue = new Queue(cfg.queue, {
  connection: redis,
  defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 1000 } },
});
export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
export async function close() {
  await queue.close();
  await redis.quit();
  await pool.end();
}
export const log = (event, fields = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
