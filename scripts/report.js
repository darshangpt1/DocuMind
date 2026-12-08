import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
export const metadata = () => ({
  timestamp: new Date().toISOString(),
  node: process.version,
  platform: os.platform(),
  arch: os.arch(),
  cpu: os.cpus()[0]?.model,
  logicalCpus: os.cpus().length,
  memoryBytes: os.totalmem(),
});
export async function report(name, data) {
  await mkdir('reports', { recursive: true });
  const full = { ...metadata(), ...data };
  await writeFile(`reports/${name}.json`, JSON.stringify(full, null, 2));
  const lines = [
    `# ${name}`,
    `Generated: ${full.timestamp}`,
    `Status: ${full.status ?? 'completed'}`,
  ];
  for (const [k, v] of Object.entries(data)) {
    if (k === 'status') continue;
    lines.push(
      `\n## ${k}`,
      typeof v === 'string' ? v : '```json\n' + JSON.stringify(v, null, 2) + '\n```'
    );
  }
  await writeFile(`reports/${name}.md`, lines.join('\n'));
  console.log(`Report: reports/${name}.json and .md`);
}
