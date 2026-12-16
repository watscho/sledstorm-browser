// PowerShell 5.1 cannot map the lockfile's empty packages[""] key to a property.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, repoRoot } from '../../server/scripts/lib.mjs';

export function verifyWs(lock, approvedSource, bytes) {
  const ws = lock.packages['node_modules/ws'];
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  if (ws.resolved !== 'https://registry.npmjs.org/ws/-/ws-8.23.2.tgz' ||
      ws.resolved !== approvedSource || ws.integrity !== integrity) throw new Error('Unapproved ws archive');
}

if (import.meta.main) {
  const [file, source] = process.argv.slice(2);
  verifyWs(await readJson(join(repoRoot, 'server/package-lock.json')), source, await readFile(file));
}
