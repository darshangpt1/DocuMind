import { account, upload, waitReady } from './http.js';
import { writeFile } from 'node:fs/promises';
const a = await account('k6');
const d = await upload(
  a.token,
  'load.txt',
  'Zirconium valve calibration requires pressure testing.'
);
await waitReady(a.token, d.id);
await writeFile('reports/k6-credentials.json', JSON.stringify([a]));
