import { readFile, unlink } from 'node:fs/promises';
import { pool, close } from '../src/db.js';
try {
  const a = JSON.parse(await readFile('reports/k6-credentials.json', 'utf8'));
  await pool.query('DELETE FROM users WHERE email=$1', [a[0].email]);
  await unlink('reports/k6-credentials.json');
} finally {
  await close();
}
