// Export the same individually verified emulator files and a Linux-only source list.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from '../../server/scripts/lib.mjs';
import { files, native } from '../windows/payload.mjs';
import { copyInput, inventoryFor } from '../windows/private-inputs.mjs';

export function linuxSources() {
  return [
    ...files(), ...native, '.github/workflows/linux.yml', 'docs/linux.md',
    ...['launcher.py', 'test_launcher.py', 'inputs.mjs', 'payload.mjs', 'build.sh', 'profiles.mjs',
      'AppRun', 'sled-storm.desktop', 'draft.py', 'test_draft.py'].map(name => 'packaging/linux/' + name),
    ...['payload.mjs', 'private-inputs.mjs', 'verify-ws.mjs', 'profiles.mjs',
      'profile-client.mjs'].map(name => 'packaging/windows/' + name),
    'packaging/macos/AppIcon.icns', 'packaging/macos/notices.lock.json', 'emulator.lock.json',
    'server/package-lock.json', 'server/scripts/lib.mjs', 'server/scripts/stage-resources.mjs',
    'server/scripts/fetch-chromium.mjs', 'server/scripts/fetch-cloudflared.mjs',
    'server/test/fixtures.ts', 'server/test/windows-launcher.test.ts', 'server/test/linux-package.test.mjs',
    'research/network/retroarch-relay.test.mjs', 'research/network/fake-browser.mjs',
    'research/emulator/retroarch-socket.js',
    'web/launch-mode.test.mjs', 'web/room-restore.test.mjs', 'web/retroarch-pacing.test.mjs',
    'web/retroarch-netplay.test.mjs',
  ];
}

if (import.meta.main) {
  const entries = await inventoryFor(linuxSources());
  if (new Set(entries.map(entry => entry.name)).size !== entries.length) throw new Error('Duplicate Linux input');
  if (process.argv.length === 2) console.log(JSON.stringify(entries, null, 2));
  else if (process.argv.length === 3 && process.argv[2] === '--snapshot') {
    const destination = await mkdtemp(join(tmpdir(), 'l4-sources-'));
    for (const entry of entries) await copyInput(repoRoot, destination, entry);
    console.log(destination);
  } else throw new Error('Usage: node packaging/linux/inputs.mjs [--snapshot]');
}
