import Redis from 'ioredis';
import { Worker } from 'bullmq';
import { cfg } from './config.js';
import { ingest, recover } from './ingest.js';
import { close, log } from './db.js';
const connection = new Redis(cfg.redis, { maxRetriesPerRequest: null });
const worker = new Worker(cfg.queue, (job) => ingest(job), {
  connection,
  concurrency: cfg.concurrency,
});
worker.on('error', () => log('worker_error'));
worker.on('failed', (job) => log('job_failed', { id: job?.id }));
let busy = false;
const tick = async () => {
  if (busy) return;
  busy = true;
  try {
    await recover();
  } catch {
    log('recovery_error');
  } finally {
    busy = false;
  }
};
await tick();
const timer = setInterval(tick, 3000);
for (const sig of ['SIGTERM', 'SIGINT'])
  process.once(sig, async () => {
    clearInterval(timer);
    await worker.close();
    await connection.quit();
    await close();
    process.exit(0);
  });
