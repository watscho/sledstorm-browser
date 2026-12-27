// Explicit check of the main route takeover with real Quick Tunnels and a real browser:
//
//   node test/live-takeover.mjs <resource folder with bin/cloudflared> <Chromium program>
//
// Two guests run the page's own Netplay modules against the gateway and the relay. A stand-in plays the
// room's emulator, so no game file is needed. It says what the host sees when a tab closes, reloads or
// crashes, and what a frozen or killed tunnel costs a guest in play. Never print an address or a key.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPublicGateway, createRetroArchRelay } from '../src/network.ts';
import { shippedTunnelProgram } from '../src/host-service.ts';
import { createTunnel } from '../src/tunnel.ts';
import { publicProbe } from '../src/tunnel-probe.ts';

const repo = new URL('../../', import.meta.url);
// The gateway's own copy of the library, so that the codes it sees can be recorded here.
const { WebSocket, WebSocketServer } = createRequire(new URL('research/network/package.json', repo))('ws');
const hex = n => randomBytes(n).toString('hex');
const accessToken = hex(24);
const invitation = { v: 8, room: hex(12), token: hex(32) };
const identity = hex(32);
const began = Date.now();
const say = (...text) => console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s`, ...text);
const signal = AbortSignal.timeout(240_000);

const seen = [];
const { handleUpgrade } = WebSocketServer.prototype;
WebSocketServer.prototype.handleUpgrade = function (request, socket, head, accept) {
  const name = { '/netplay': 'main', '/netplay-mirror': 'mirror', '/netplay-resume': 'resumed' }[request.url.split('?')[0]];
  const route = name && `${name} on the ${request.headers.host === new URL(main?.origin() ?? 'http://none').host ? 'main' : 'backup'} address`;
  return handleUpgrade.call(this, request, socket, head, client => {
    if (route) client.on('close', (code, reason) => seen.push({ route, code: reason.length ? `${code} "${reason}"` : code, at: Date.now() }));
    accept(client);
  });
};

const page = `<!doctype html><title>Takeover check</title><script type="module">
import { prepareNetplay } from '/retroarch-netplay.js';
const info = await fetch('/session-info', { cache: 'no-store' });
const { invitation, identity } = await info.json();
const state = window.state = { slot: undefined, closed: undefined, received: 0, next: 0, wrong: 0, gap: 0, heard: undefined };
const began = performance.now();
let stream;
try {
  const room = await prepareNetplay({ gameManager: {}, Module: { _sled_netplay_status() {}, FS: { readFile: () => '', writeFile() {} },
    sledInstallNetplay(role, socket) { stream = socket; } } }, { invitation, identity, options: {}, dedicated: true,
    netplayDelivery: info.headers.get('X-Sled-Netplay-Delivery'), mirrorOrigin: info.headers.get('X-Sled-Netplay-Mirror-Origin'),
    onInvite() {}, onRoster() {}, onClose(reason) { state.closed = reason; } });
  window.addEventListener('pagehide', () => room.socket.close());
  stream.onmessage = ({ data }) => {
    const now = performance.now(), number = new DataView(data).getUint32(0);
    if (state.received && number !== state.next) state.wrong++;
    state.next = number + 1;
    if (state.received++) state.gap = Math.max(state.gap, now - state.heard);
    state.heard = now;
  };
  room.markSynchronized();
  state.joinMs = Math.round(performance.now() - began);
  state.slot = room.slot;
  window.measure = () => room.measureRoutes();
  let count = 0;
  setInterval(() => {
    const pad = new Uint8Array(12);
    new DataView(pad.buffer).setUint32(0, count++);
    if (!state.closed) stream.send(pad);
  }, 20);
} catch (error) { state.closed = error.message; }
</script>`;

let relay, gateway, main, backup, browser, profile, upstream;
const local = [];
const streams = new Map();
try {
  const web = new URL('web/', repo);
  const modules = (await readdir(web)).filter(name => name.endsWith('.js'));
  const files = new Map(await Promise.all(modules.map(async name => [`/${name}`, await readFile(new URL(name, web))])));
  upstream = createServer((request, response) => {
    if (request.url === '/') response.setHeader('content-type', 'text/html').end(page);
    else if (request.url === '/session-info') response.end(JSON.stringify({ invitation, identity }));
    else if (files.has(request.url)) response.setHeader('content-type', 'text/javascript').end(files.get(request.url));
    else response.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const { port } = upstream.address();
  const relayOrigin = `http://127.0.0.1:${port}`;
  let workerKey;
  relay = createRetroArchRelay({ port: 0, origins: [relayOrigin], ownsRooms: true,
    startDedicated: async setup => { workerKey = setup.workerKey; return { exited: new Promise(() => {}) }; } });
  await once(relay, 'listening');
  const connect = async fields => {
    const socket = new WebSocket(`ws://127.0.0.1:${relay.address().port}/`, { origin: relayOrigin });
    local.push(socket);
    socket.on('error', () => {});
    await once(socket, 'open');
    socket.send(JSON.stringify({ room: invitation.room, ...fields }));
    return socket;
  };
  const room = relay.createRoom({ ...invitation, identity, progress: 'all', camera: true, nativeCamera: true });
  await delay(20);
  const worker = await connect({ role: 'worker', token: workerKey });
  await once(worker, 'message');
  // The room sends every guest 50 small packets a second. One that no mirror carries, such as a state for
  // a player who joins, has to wait for the next main connection. Play itself has none.
  let large = true;
  worker.on('message', async ticket => {
    const stream = await connect({ role: 'accept', ticket: String(ticket) });
    const log = { received: 0, wrong: 0, gap: 0, heard: 0 };
    let count = 0;
    const timer = setInterval(() => {
      const packet = Buffer.alloc(large && count % 50 === 49 ? 2000 : 32);
      packet.writeUInt32BE(count++);
      stream.send(packet);
    }, 20);
    stream.on('message', data => {
      const now = performance.now();
      if (data.readUInt32BE(0) !== log.received++) log.wrong++;
      if (log.received > 1) log.gap = Math.max(log.gap, now - log.heard);
      log.heard = now;
    });
    streams.set(stream, log);
    stream.on('close', () => { clearInterval(timer); streams.delete(stream); });
  });
  worker.send('listening');
  await room.ready;

  gateway = createPublicGateway({ port: 0, mirrorPort: 0, upstream: port, netplay: relay.address().port, accessToken,
    maxPayload: 8 * 1024 * 1024, assetPaths: new Set(['/', '/session-info', ...files.keys()]), getMirrorOrigin: () => backup?.origin() ?? undefined });
  await Promise.all([once(gateway, 'listening'), once(gateway.mirrorServer, 'listening')]);
  const command = { command: shippedTunnelProgram({ resourceRoot: resolve(process.argv[2]) }), args: [] };
  // A tunnel that ends here stays down. The address of its successor would not reach a guest yet.
  const timing = { restartDelaysMs: [], lostMs: 120_000, probeMs: 90_000 };
  main = createTunnel({ name: 'main', command, port: gateway.address().port, protocol: 'auto', homeRoot: tmpdir(), timing,
    probe: publicProbe(accessToken), log() {} });
  backup = createTunnel({ name: 'backup', command, port: gateway.mirrorServer.address().port, protocol: 'http2', homeRoot: tmpdir(), timing, log() {} });
  main.start();
  backup.start();
  while (!main.origin() || !backup.origin()) {
    for (const tunnel of [main, backup]) if (tunnel.state() === 'failed') throw new Error(tunnel.failure());
    await delay(200, undefined, { signal });
  }
  // The backup has no probe, and this computer remembers for a minute that a new name was not there yet.
  await delay(10_000, undefined, { signal });
  say('Both tunnels are online.');
  const program = tunnel => {
    const { port: target } = (tunnel === main ? gateway : gateway.mirrorServer).address();
    return Number(execFileSync('pgrep', ['-f', `cloudflared.*127\\.0\\.0\\.1:${target}`], { encoding: 'utf8' }).trim().split('\n')[0]);
  };

  profile = await mkdtemp(join(tmpdir(), 'sled-takeover-'));
  browser = spawn(process.argv[3], ['--headless=new', '--no-first-run', '--use-mock-keychain', '--disable-background-networking',
    '--disable-component-update', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: 'ignore', env: { ...process.env, BREAKPAD_DUMP_LOCATION: join(profile, 'crash') } });
  let devtools;
  while (!devtools) {
    devtools = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => undefined);
    await delay(100, undefined, { signal });
  }
  const [debugPort, path] = devtools.split('\n');
  const control = new WebSocket(`ws://127.0.0.1:${debugPort}${path}`);
  await once(control, 'open');
  const answers = new Map();
  let asked = 0;
  control.on('message', data => {
    const { id, result, error } = JSON.parse(data);
    answers.get(id)?.(error ? { error } : result);
    answers.delete(id);
  });
  const ask = (method, params = {}, sessionId) => new Promise(resolve => {
    answers.set(++asked, resolve);
    control.send(JSON.stringify({ id: asked, method, params, sessionId }));
  });
  /** Opens the invitation in a browser profile of its own. */
  async function guest() {
    const { browserContextId } = await ask('Target.createBrowserContext');
    const { targetId } = await ask('Target.createTarget', { url: `${main.origin()}/access/${accessToken}`, browserContextId });
    const { sessionId } = await ask('Target.attachToTarget', { targetId, flatten: true });
    const read = async expression => (await ask('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)).result?.value;
    const joined = async () => {
      for (const end = Date.now() + 30_000; ;) {
        if (Date.now() > end) throw new Error(`The guest did not join: ${JSON.stringify(await read('[document.title, document.body?.innerText.slice(0, 80), window.state]'))}`);
        const state = await read('window.state');
        if (state?.closed) throw new Error(`The guest could not join: ${state.closed}`);
        if (state?.received > 20) return state;
        await delay(100, undefined, { signal });
      }
    };
    await joined();
    return { joined, state: () => read('window.state'), measure: () => read('window.measure()'),
      reset: () => read('window.state.gap = 0, window.state.closed'),
      close: () => ask('Target.closeTarget', { targetId }), reload: () => ask('Page.reload', {}, sessionId),
      crash: () => { void ask('Page.crash', {}, sessionId); } };
  }
  const players = () => relay.roomStatus(invitation.room).players;

  // What the host sees when a guest goes, and how long the controller stays taken.
  for (const way of ['close', 'reload', 'crash']) {
    const player = await guest();
    await delay(1000);
    seen.length = 0;
    const stream = [...streams.keys()].at(-1);
    const gone = Date.now();
    await player[way]();
    if (stream.readyState === WebSocket.OPEN) await once(stream, 'close', { signal });
    const freed = Date.now() - gone;
    const back = way === 'reload' ? await player.joined() : undefined;
    await delay(1000);
    say(`${way}: the place was free after ${freed} ms.`,
      seen.map(({ route, code, at }) => `${route}: ${code} after ${at - gone} ms`).join('; '),
      back ? `The page was back on controller ${back.slot + 1} after ${back.joinMs} ms.` : '');
    if (way === 'reload') await player.close();
    for (let i = 0; players() && i < 100; i++) await delay(100, undefined, { signal });
    assert.equal(players(), 0);
  }

  // Two guests in a race.
  let guests = [await guest(), await guest()];
  worker.send('race');
  const play = async (what, action, ms) => {
    for (const player of guests) await player.reset();
    for (const log of streams.values()) log.gap = 0;
    seen.length = 0;
    const start = Date.now();
    await action();
    await delay(ms, undefined, { signal });
    const states = await Promise.all(guests.map(player => player.state()));
    say(`${what}:`, states.map((state, index) => `guest ${index + 1} ${state.closed ?? 'plays'}, longest gap ${Math.round(state.gap)} ms, out of order ${state.wrong}`).join('; '));
    say('  at the host:', [...streams.values()].map(log => `longest gap ${Math.round(log.gap)} ms, out of order ${log.wrong}`).join('; ') || 'nobody',
      '|', seen.map(({ route, code, at }) => `${route}: ${code} after ${at - start} ms`).join('; ') || 'no connection closed');
    return states;
  };
  const goesOn = states => {
    assert.deepEqual(states.map(state => [state.closed, state.wrong]), Array(2).fill([undefined, 0]));
    assert.equal(streams.size, 2);
    assert.deepEqual([...streams.values()].map(log => log.wrong), [0, 0]);
  };
  goesOn(await play('Nothing happens for 4 s', () => {}, 4000));
  const primary = program(main);
  large = false;
  goesOn(await play('The main tunnel is frozen for 6 s', async () => {
    process.kill(primary, 'SIGSTOP');
    await delay(6000);
    process.kill(primary, 'SIGCONT');
  }, 2000));
  const connections = async () => (await Promise.all(guests.map(player => player.measure())))
    .map(({ guest: { routes } }) => routes.primary.opened);
  assert.deepEqual(await connections(), [2, 2]);
  large = true;
  goesOn(await play('Large packets on the new main connection', () => {}, 2000));

  // The next two come over the main tunnel again, once it has found its way back.
  worker.send('lobby');
  for (const player of guests) await player.close();
  while (players()) await delay(100, undefined, { signal });
  const back = async () => (await fetch(`${main.origin()}/session-info`, { headers: { cookie: `sled_access=${accessToken}` },
    signal: AbortSignal.timeout(5000) }).catch(() => undefined))?.ok;
  while (!await back()) await delay(500, undefined, { signal });
  say('The main tunnel works again.');
  guests = [await guest(), await guest()];
  worker.send('race');
  large = false;
  goesOn(await play('The main tunnel is killed', () => process.kill(primary, 'SIGKILL'), 8000));
  assert.deepEqual(await connections(), [2, 2]);
  const lost = await play('The backup is killed as well', () => process.kill(program(backup), 'SIGKILL'), 8000);
  assert.deepEqual(lost.map(state => state.closed), Array(2).fill('Disconnected from the room. Open the invitation again to rejoin.'));
  assert.deepEqual(relay.roomStatus(invitation.room).seats.map(seat => seat.status), ['reserved', 'reserved', 'empty', 'empty']);
  say('Both controllers are reserved. Passed.');
} catch (error) {
  console.error('Takeover check failed:', error.code ?? error.name, error.code === 'ERR_ASSERTION' || error.name === 'Error' ? error.message : '');
  process.exitCode = 1;
} finally {
  if (browser?.exitCode === null) {
    browser.kill();
    await Promise.race([once(browser, 'exit'), delay(5000)]);
  }
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  await Promise.all([main?.stop(), backup?.stop()]);
  for (const socket of [...local, ...(relay?.clients ?? [])]) socket.terminate();
  gateway?.close();
  relay?.close();
  upstream?.close();
  setTimeout(() => process.exit(), 1000).unref();
}
