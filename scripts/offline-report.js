import { cases } from '../tests/cases.js';
import { report } from './report.js';
import { performance } from 'node:perf_hooks';
const checks = [];
for (const [name, fn] of Object.entries(cases)) {
  const t = performance.now();
  try {
    await fn();
    checks.push({ name, passed: true, ms: performance.now() - t });
  } catch (e) {
    checks.push({ name, passed: false, ms: performance.now() - t, error: e.message });
  }
}
const failed = checks.filter((c) => !c.passed).length;
await report('offline-validation', {
  status: failed ? 'failed' : 'passed',
  runner: 'dependency-free shared assertions (also used by Jest)',
  passed: checks.length - failed,
  failed,
  checks,
  notRun: [
    'Jest and Supertest (npm registry DNS unavailable)',
    'PostgreSQL/pgvector, Redis, BullMQ (services unavailable)',
    'Frontend Vite build (dependencies unavailable)',
    'k6 and database benchmarks',
    'Gemini API (no API key)',
  ],
});
if (failed) process.exitCode = 1;
