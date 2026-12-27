// Loopback gateway for the emulator's private HTTPS tunnel.
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { timingSafeEqual } from 'node:crypto';
import { createRouteStats } from '../../web/netplay-routes.js';
import { isLost, leftCode, mirrorBufferLimit, mirrorPayloadLimit, orderedPackets, sentPackets, sequenceBytes } from '../../web/netplay-wire.js';

const mirrorPaths = ['separate', 'fallback'];

/**
 * `holdMs` is how long a synchronized guest keeps its place in the room without a main connection, and
 * `unreachableMs` how long it keeps it when no mirror is open either.
 */
export function createPublicGateway({ port = 8005, upstream = 8000, relay = 8004, netplay = null, accessToken = null,
  discMode = 'local', assetPaths = new Set(), maxPayload = 2048, mirrorPort, getMirrorOrigin, pingMs = 1000, holdMs = 60_000,
  unreachableMs = 6000 } = {}) {
  if (!['local', 'shared'].includes(discMode)) throw new Error('Disc mode must be local or shared');
  if (discMode === 'shared' && !/^[a-f0-9]{48}$/.test(accessToken || ''))
    throw new Error('Shared disc mode requires a private access token');
  const accessPath = accessToken ? `/access/${accessToken}` : null;
  // The game data routes (D92) pass in shared mode only, as shapes: the listener checks the archive and the index.
  const gameDataRoute = /^\/game-data\/(?:manifest|[a-f0-9]{64}\/chunks\/(?:0|[1-9][0-9]{0,6}))$/;
  const authorized = (request) => {
    if (!accessToken) return true;
    const value = /(?:^|;\s*)sled_access=([a-f0-9]+)/.exec(request.headers.cookie || '')?.[1];
    return value?.length === accessToken.length && timingSafeEqual(Buffer.from(value), Buffer.from(accessToken));
  };
  const downlinks = new Map();
  // A guest reads the measurements of its own connection by the random key that only its page holds.
  const statsRoute = /^\/netplay-stats\?duplex=([a-f0-9]{48})$/;
  const server = http.createServer((request, response) => {
    response.setHeader('Referrer-Policy', 'no-referrer');
    let path;
    try { path = new URL(request.url, 'http://localhost').pathname; }
    catch { response.writeHead(400).end(); return; }
    if (accessPath && path === accessPath && request.method === 'GET') {
      const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      response.writeHead(302, { location: '/',
        'set-cookie': `sled_access=${accessToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800${secure}` }).end();
      return;
    }
    if (!authorized(request)) { response.writeHead(401).end('Open the private access link supplied by the host.'); return; }
    const measured = request.method === 'GET' && statsRoute.exec(request.url)?.[1];
    if (measured) {
      const report = downlinks.get(measured)?.routes?.report();
      response.setHeader('cache-control', 'no-store');
      if (!report) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(report));
      return;
    }
    // Only in the spelling that URL parsing leaves as it is: a dotted form is refused, not settled (D95).
    const sent = request.url.split('?')[0];
    const gameData = discMode === 'shared' && gameDataRoute.test(path) && sent === path;
    if (!['GET', 'HEAD'].includes(request.method) || !(assetPaths.has(path) || gameData)) {
      response.writeHead(403).end(discMode === 'local'
        ? 'This gateway requires local CUE and BIN files.'
        : 'This gateway only permits runtime assets and the shared disc archive.'); return;
    }
    // The mark tells the listener that a guest asks, so its limit on disc deliveries holds guests only (D94); no
    // header of the guest's is forwarded, so a guest cannot take it off.
    const remote = http.request({ hostname: '127.0.0.1', port: upstream, path,
      method: request.method, headers: { host: `127.0.0.1:${upstream}`, 'x-sled-gateway': '1' } }, (incoming) => {
      const headers = { ...incoming.headers, 'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp', 'cache-control': 'no-store' };
      if ((path === '/disc.zip' || gameData && path !== '/game-data/manifest') && request.method === 'GET' &&
          incoming.statusCode === 200 && headers['content-length'] !== undefined) {
        // Stream archive bytes through the tunnel while keeping the size for download validation. A chunk's size
        // is in the manifest; a fixed length would only make a Quick Tunnel buffer it (docs/verification.md).
        if (path === '/disc.zip') headers['x-sledstorm-disc-size'] = headers['content-length'];
        delete headers['content-length'];
      }
      if (path === '/session-info' && accessPath) headers['x-invite-path'] = accessPath;
      // This gateway refuses the disc, so the page it serves must use the player's own files.
      if (path === '/session-info' && discMode === 'local') headers['x-sled-disc'] = 'local';
      if (path === '/session-info' && netplay) {
        headers['x-sled-netplay-delivery'] = 'mirror-v2';
        const mirrorOrigin = getMirrorOrigin?.();
        if (mirrorOrigin) headers['x-sled-netplay-mirror-origin'] = mirrorOrigin;
      }
      response.writeHead(incoming.statusCode, headers);
      incoming.once('error', () => response.destroy());
      incoming.pipe(response);
    });
    remote.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end('Local runtime server unavailable'); });
    response.on('close', () => remote.destroy());
    remote.end();
  });
  const websockets = new WebSocketServer({ noServer: true, maxPayload: maxPayload + sequenceBytes, perMessageDeflate: false });
  const mirrors = new WebSocketServer({ noServer: true, maxPayload: mirrorPayloadLimit + sequenceBytes, perMessageDeflate: false });
  const deliveryRoute = /^\/netplay(-mirror)?\?(downlink|duplex)=([a-f0-9]{48})$/;
  const resumeRoute = /^\/netplay-resume\?duplex=([a-f0-9]{48})$/;
  const rejectUpgrade = socket => {
    // The caller may be gone already. Without a listener that would end the whole server.
    socket.on('error', () => {});
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  };

  // Browsers answer a ping themselves, so the time does not include a busy page.
  function timeRoute(link, path, socket) {
    const sent = new Map();
    let next = 0;
    link.routes.opened(path);
    const timer = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN || sent.size >= 10) return;
      const id = Buffer.alloc(4);
      id.writeUInt32BE(next);
      sent.set(next, performance.now());
      next = (next + 1) >>> 0;
      socket.ping(id);
    }, pingMs);
    timer.unref();
    socket.on('pong', data => {
      const id = data.length === 4 ? data.readUInt32BE(0) : undefined;
      if (!sent.has(id)) return;
      link.routes.roundTrip(path, performance.now() - sent.get(id));
      sent.delete(id);
    });
    socket.on('close', () => {
      clearInterval(timer);
      // A new main connection may have taken this one's place already.
      if (!link[path] || link[path] === socket) link.routes.closed(path);
    });
  }

  /** Measures from the moment the guest has the game's state: the snapshot before it would distort the times. */
  function startTiming(link) {
    link.routes = createRouteStats();
    for (const path of ['primary', ...mirrorPaths]) if (link[path]) timeRoute(link, path, link[path]);
  }

  function upgradeMirror(link, path, request, socket, head) {
    if (link[path] || (link.duplex && !link.ready)) return rejectUpgrade(socket);
    mirrors.handleUpgrade(request, socket, head, mirror => {
      link[path] = mirror;
      if (link.routes) timeRoute(link, path, mirror);
      mirror.on('error', () => mirror.terminate());
      mirror.on('message', (data, binary) => {
        if (binary) link.routes?.arrived(path, data);
        // A packet that is too far ahead comes again on the main connection.
        if (!link.duplex || !binary || link.inbox.accept(data) === 'damaged') mirror.close(1008, 'Invalid mirrored input');
      });
      mirror.on('close', (code, reason) => {
        link[path] = null;
        link.mirrorClosed(code, reason);
      });
      link.mirrorOpened(mirror);
    });
  }

  /** Lets a guest whose main connection was lost come back on a new one, whichever address still works. */
  function upgradeResume(link, request, socket, head) {
    if (!link?.synchronized) return rejectUpgrade(socket);
    websockets.handleUpgrade(request, socket, head, client => {
      const deadline = setTimeout(() => client.terminate(), unreachableMs);
      client.on('error', () => {});
      client.on('close', () => clearTimeout(deadline));
      client.once('message', (data, binary) => {
        clearTimeout(deadline);
        const next = binary || data.length > 64 ? NaN : Number(/^\{"type":"resume","next":(\d{1,10})\}$/.exec(data)?.[1]);
        if (next <= 0xffffffff) link.resume(client, next);
        else client.close(1008, 'Invalid resume');
      });
    });
  }

  if (netplay && mirrorPort !== undefined) {
    // A separate loopback listener serves only guests who joined through the main one: a mirror, or a new
    // main connection when theirs was lost.
    const mirrorServer = http.createServer((request, response) => response.writeHead(403).end());
    mirrorServer.on('upgrade', (request, socket, head) => {
      const resumed = resumeRoute.exec(request.url)?.[1];
      const route = deliveryRoute.exec(request.url);
      const link = downlinks.get(resumed ?? (route?.[1] && route[2] === 'duplex' ? route[3] : undefined));
      if (!link?.duplex || request.headers.origin !== link.origin || request.headers['x-forwarded-proto'] !== 'https')
        return rejectUpgrade(socket);
      if (resumed) upgradeResume(link, request, socket, head);
      else upgradeMirror(link, 'separate', request, socket, head);
    });
    server.mirrorServer = mirrorServer.listen(mirrorPort, '127.0.0.1');
  }

  server.on('upgrade', (request, socket, head) => {
    let validOrigin = false;
    try { validOrigin = new URL(request.headers.origin).host === request.headers.host; } catch {}
    const reject = () => rejectUpgrade(socket);
    if (!validOrigin || !authorized(request)) return reject();
    const resumed = netplay && resumeRoute.exec(request.url)?.[1];
    if (resumed) return upgradeResume(downlinks.get(resumed), request, socket, head);
    const delivery = netplay && deliveryRoute.exec(request.url);
    const key = delivery?.[3];
    const duplex = delivery?.[2] === 'duplex';
    if (delivery?.[1]) {
      const link = downlinks.get(key);
      if (!link || link.duplex !== duplex) return reject();
      return upgradeMirror(link, 'fallback', request, socket, head);
    }
    const binaryRelay = (request.url === '/netplay' || delivery) && netplay;
    if ((request.url !== '/relay' && !binaryRelay) || downlinks.has(key)) return reject();
    websockets.handleUpgrade(request, socket, head, (client) => {
      const peer = new WebSocket(`ws://127.0.0.1:${binaryRelay || relay}`, { origin: `http://127.0.0.1:${upstream}`, maxPayload, perMessageDeflate: false });
      const link = key ? { primary: null, separate: null, fallback: null, sent: sentPackets(), origin: request.headers.origin, duplex, routes: null } : null;
      if (link) downlinks.set(key, link);
      const pending = [];
      let pendingBytes = 0;
      let current;
      let ended = false;
      // What a resumed guest has to hear again: the latest text of each kind.
      const status = new Map();
      let connection = 0;
      let held = false;
      let holdLimit;
      let unreachable;

      /** Ends the guest's place in the room, with the reason that the room gave, if it gave one. */
      const end = (code, reason) => {
        if (ended) return;
        ended = true;
        clearTimeout(holdLimit);
        clearTimeout(unreachable);
        peer.close();
        current.close(code, reason);
        if (!link) return;
        downlinks.delete(key);
        // Without a main connection the page learns from a mirror that its place is gone.
        for (const path of mirrorPaths) link[path]?.close(1000, reason);
      };
      const giveUp = () => end();
      const forward = (target, data, binary, budget = maxPayload) => {
        if (target.bufferedAmount + data.length > budget) { end(); return; }
        target.send(data, { binary }, error => { if (error) target.terminate(); });
      };
      const fromClient = (data, binary) => {
        if ((binary && !binaryRelay) || data.length > maxPayload) { end(); return; }
        if (peer.readyState === WebSocket.OPEN) forward(peer, data, binary);
        else if (peer.readyState === WebSocket.CONNECTING && pending.length < 8 && pendingBytes + data.length <= maxPayload) {
          pending.push([data, binary]);
          pendingBytes += data.length;
        }
        else end();
      };

      const mirrorsOpen = () => mirrorPaths.some(path => link[path]?.readyState === WebSocket.OPEN);
      const tellLost = mirror => {
        if (mirror?.readyState === WebSocket.OPEN)
          mirror.send(`{"type":"main-lost","connection":${connection}}`, error => { if (error) mirror.terminate(); });
      };
      const watchMirrors = () => {
        clearTimeout(unreachable);
        if (held && !ended && !mirrorsOpen()) unreachable = setTimeout(giveUp, unreachableMs);
      };
      const hold = () => {
        held = true;
        holdLimit = setTimeout(giveUp, holdMs);
        for (const path of mirrorPaths) tellLost(link[path]);
        watchMirrors();
      };
      const attach = next => {
        current = next;
        if (link) link.primary = next;
        next.on('message', (data, binary) => {
          if (current !== next) return;
          if (binary && duplex && link.ready) {
            link.routes?.arrived('primary', data);
            if (link.inbox.accept(data) !== 'taken') end();
            return;
          }
          if (duplex && !binary && !link.synchronized && data.length < 64 && data.toString() === '{"type":"synchronized"}') {
            link.synchronized = true;
            startTiming(link);
          }
          fromClient(data, binary);
        });
        next.on('close', (code, reason) => {
          if (current !== next) return;
          if (link?.synchronized && !ended && isLost(code, reason)) hold();
          else end();
        });
      };
      if (link) {
        link.end = giveUp;
        link.inbox = orderedPackets(data => {
          link.routes?.delivered();
          fromClient(data, true);
        });
        link.mirrorOpened = mirror => {
          if (!held) return;
          tellLost(mirror);
          watchMirrors();
        };
        link.mirrorClosed = (code, reason) => {
          // The close of a tab may reach the host on a mirror only.
          if (code === leftCode || (held && code === 1001 && !isLost(code, reason))) end();
          else watchMirrors();
        };
        link.resume = (next, from) => {
          const missing = ended ? undefined : link.sent.from(from);
          if (!missing) {
            next.close(1008);
            end();
            return;
          }
          const previous = current;
          held = false;
          clearTimeout(holdLimit);
          clearTimeout(unreachable);
          connection++;
          attach(next);
          previous.terminate();
          timeRoute(link, 'primary', next);
          const send = (data, binary) => next.send(data, { binary }, error => { if (error) next.terminate(); });
          send(`{"type":"resumed","next":${link.inbox.next()},"connection":${connection}}`, false);
          for (const packet of missing) send(packet, true);
          for (const text of status.values()) send(text, false);
        };
      }

      client.on('error', () => {});
      attach(client);
      peer.on('error', giveUp);
      peer.on('close', (code, reason) => end(code === 1005 ? 1000 : code === 1006 ? undefined : code, reason));
      peer.on('open', () => { for (const [data, binary] of pending) forward(peer, data, binary); pending.length = 0; });
      peer.on('message', (data, binary) => {
        if (ended) return;
        const open = current.readyState === WebSocket.OPEN;
        if (!link || !binary) {
          const text = duplex && !binary ? data.toString() : '';
          // The creator may upload an unframed save before RetroArch receives its connection.
          if (text.startsWith('{"type":"ready","slot":')) link.ready = true;
          const kind = /^\{"type":"(roster|ownership)"/.exec(text)?.[1];
          if (kind) status.set(kind, text);
          if (open) forward(current, data, binary);
          return;
        }
        const packet = link.sent.add(data);
        if (open) forward(current, packet, true, maxPayload + sequenceBytes);
        // Keep large save-state transfers on the primary connection.
        if (data.length > mirrorPayloadLimit) return;
        for (const path of mirrorPaths) {
          const mirror = link[path];
          if (mirror?.readyState !== WebSocket.OPEN) continue;
          if (mirror.bufferedAmount + packet.length > mirrorBufferLimit) {
            link.routes?.skipped(path);
            mirror.terminate();
          } else mirror.send(packet, { binary: true }, error => { if (error) mirror.terminate(); });
        }
      });
    });
  });
  server.on('close', () => {
    server.mirrorServer?.close();
    for (const link of downlinks.values()) link.end();
    for (const sockets of [websockets, mirrors]) {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    }
  });
  server.listen(port, '127.0.0.1');
  return server;
}
