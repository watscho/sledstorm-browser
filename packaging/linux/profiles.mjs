import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exerciseProfiles } from '../windows/profiles.mjs';

const [root, browser, profileRoot] = process.argv.slice(2);
const { launchDedicatedRuntime } = await import(pathToFileURL(join(root, 'research/network/dedicated-runtime.mjs')));
const { WORKER_SWITCHES } = await import(pathToFileURL(join(root, 'server/src/dedicated.ts')));
const result = await exerciseProfiles(root, (config, signal) =>
  launchDedicatedRuntime(browser, config, signal, { url: config.origin + '/', args: WORKER_SWITCHES, profileRoot }));
assert.deepEqual(result, { seats: 4, rejoined: 4, blocked: true, restored: true });
console.log('Four Chrome profiles, four seat returns, multiplayer refusal and exact synthetic solo restore passed');
