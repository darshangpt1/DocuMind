import { readFile } from 'node:fs/promises';
import { pool, close, tx } from './db.js';
try {
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(70412001)');
    await c.query(await readFile(new URL('../db/001.sql', import.meta.url), 'utf8'));
  });
  console.log('Migration complete');
} finally {
  await close();
}
