import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
let n = 0;
for (const dir of ['src', 'scripts', 'tests'])
  for (const f of await readdir(dir)) {
    if (!f.endsWith('.js')) continue;
    const r = spawnSync(process.execPath, ['--check', `${dir}/${f}`], { stdio: 'inherit' });
    if (r.status !== 0) process.exitCode = 1;
    n++;
  }
console.log(`Syntax-checked ${n} JavaScript files`);
