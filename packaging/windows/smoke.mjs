// Exercise the packaged dedicated-browser transport with local synthetic data.
// A real PAL game and a four-seat state comparison are separate release checks.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows CI only');
const [root, browser, profileRoot] = process.argv.slice(2);
const { launchDedicatedRuntime, roomIdentity } = await import(pathToFileURL(join(root, 'server/src/network.ts')));
const { WORKER_SWITCHES } = await import(pathToFileURL(join(root, 'server/src/dedicated.ts')));
const { loadEmulatorAssets } = await import(pathToFileURL(join(root, 'server/src/emulator-assets.ts')));
const assets = await loadEmulatorAssets(root);
if (!assets.hardwareRenderer) throw new Error('Missing hardware renderer');
const fixture = { ...assets.identity, disc: randomBytes(32).toString('hex'), bios: 'HLE',
  options: { progress: 'all', camera: true, nativeCamera: true } };
const expected = await roomIdentity(fixture);
const module = await readFile(join(root, 'web/room-identity.js'));
const lifetime = new AbortController();
const matched = Promise.withResolvers();
const page = createServer((request, response) => {
  if (request.url === '/') {
    response.setHeader('Content-Type', 'text/html');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.end('<script type="module">import {roomIdentity} from "/room-identity.js";' +
      'if (crossOriginIsolated) await fetch("/check/" + await roomIdentity(window.sledDedicatedWorker));</script>');
  } else if (request.url === '/room-identity.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(module);
  } else if (request.url === '/check/' + expected) {
    response.end('ok');
    matched.resolve();
  } else response.writeHead(404).end();
});
page.listen(0, '127.0.0.1');
await once(page, 'listening');
const timer = setTimeout(() => lifetime.abort(new Error('Edge smoke test timed out')), 45000);
let worker;
try {
  worker = await launchDedicatedRuntime(browser, fixture, lifetime.signal, {
    url: 'http://127.0.0.1:' + page.address().port + '/', args: WORKER_SWITCHES, profileRoot,
  });
  await Promise.race([matched.promise, worker.exited.then(() => { throw new Error('Edge closed before identity check'); })]);
} finally {
  clearTimeout(timer);
  lifetime.abort();
  await worker?.exited;
  page.close();
  page.closeAllConnections();
}
