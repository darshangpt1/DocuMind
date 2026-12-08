import { test, afterAll, expect } from '@jest/globals';
import { experiments } from '../scripts/experiments.js';
import { close } from '../src/db.js';
afterAll(close);
test('real database, Redis, BullMQ and API experiments', async () => {
  const r = await experiments();
  expect(r.failed).toBe(0);
}, 180000);
