import { test } from '@jest/globals';
import { cases } from './cases.js';
for (const [name, fn] of Object.entries(cases)) test(name, fn);
