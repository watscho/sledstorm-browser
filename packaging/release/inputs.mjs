// Read exactly the 16 reviewed files of the release-inputs branch for this version.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readJson, repoRoot } from '../../server/scripts/lib.mjs';
import { assetPaths } from '../windows/private-inputs.mjs';
import { checkPrebuilt, verifyDigest } from '../windows/payload.mjs';

const revision = '1f5deecfc0577773f808b6f6eee661f634a70306';
const inputRoot = 'https://raw.githubusercontent.com/watscho/sledstorm-browser/' + revision + '/inputs/';

export function inputURL(name) {
  if (!/^[\w.-]+(\/[\w.-]+)*$/.test(name) || name.split('/').some(part => part.startsWith('.')))
    throw new Error('Invalid release input name');
  return inputRoot + name;
}

export function acceptInput(name, bytes, expected) {
  verifyDigest(name, createHash('sha256').update(bytes).digest('hex'), expected);
}

export function requireInputs(inputs) {
  const spec = [...inputs].map(([key, value]) => [key, value.sha256]).sort();
  acceptInput('desktop input list', JSON.stringify(spec),
    'f34dbc5474bd2491baa431f4703cc0c2f33622c7bd23f9c4a0945b18740f2019');
}

// Hosted runners share their addresses, so GitHub sometimes refuses a file for a while.
export async function fetchInput(name, get = fetch, wait = pause) {
  const pauses = [5000, 15000, 45000];
  for (;;) {
    let reason;
    try {
      const response = await get(inputURL(name), {redirect: 'error', signal: AbortSignal.timeout(90000)});
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      reason = 'HTTP ' + response.status;
    } catch (error) {
      reason = error.message;
    }
    if (!pauses.length) throw new Error(`Release input unavailable: ${name} (${reason})`);
    await wait(pauses.shift());
  }
}

async function provision() {
  const env = process.env;
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
      env.GITHUB_REPOSITORY !== 'watscho/sledstorm-browser' || env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_ACTOR !== 'watscho' || env.GITHUB_TRIGGERING_ACTOR !== 'watscho')
    throw new Error('Run from the owner desktop release workflow');
  const inputs = await assetPaths();
  requireInputs(inputs);
  const target = join(repoRoot, 'inputs');
  await mkdir(target);
  for (const [name, {sha256}] of inputs) {
    const bytes = await fetchInput(name);
    acceptInput(name, bytes, sha256);
    const file = join(target, name);
    await mkdir(dirname(file), {recursive: true});
    await writeFile(file, bytes, {flag: 'wx'});
  }
  await checkPrebuilt(await readJson(join(target, 'native-build.json')));
  console.log('Verified all 16 release inputs and native patch pins for ' + revision);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await provision();
