import { createRouteStats } from './netplay-routes.js';
import { isLost, leftCode, mirrorBufferLimit, mirrorPayloadLimit, orderedPackets, retryCode, sentPackets } from './netplay-wire.js';

const mirrorPaths = ['separate', 'fallback'];
/** How long a place without a main connection is worth waiting for: in all, and when no mirror is open. */
const holdMs = 60_000;
const unreachableMs = 6000;
const isOpen = socket => socket?.readyState === WebSocket.OPEN;
// The host never says 1001 itself, so something in between did.
const wasLost = code => code === 1001 || isLost(code);

/**
 * Makes one connection out of a main WebSocket and its mirrors. RetroArch sees one ordered stream, and
 * either WebSocket can deliver a packet. After `startMirror` a `duplex` stream also outlives its main
 * WebSocket: it stays open while a new one is found, and closes only when the place in the room is gone.
 */
export function mirrorNetplayDownlink(first, mirrorUrl, { duplex = false, separateUrl, discoverMirror } = {}) {
  const sent = sentPackets();
  const mirrors = { fallback: null, separate: null };
  let primary;
  let retry;
  let discovery;
  let routes;
  let leaving = false;
  let ended = false;

  // The search for a new main connection.
  const attempts = new Map();
  let resuming = false;
  let connection = 0;
  let asking;
  let nextAttempt;
  let holdLimit;
  let unreachable;

  /** Takes the place of the WebSocket in the page and in the emulator. Text and `close` come as events. */
  const stream = new class extends EventTarget {
    CONNECTING = WebSocket.CONNECTING;
    OPEN = WebSocket.OPEN;
    CLOSING = WebSocket.CLOSING;
    CLOSED = WebSocket.CLOSED;
    get readyState() {
      if (ended) return WebSocket.CLOSED;
      if (leaving) return WebSocket.CLOSING;
      return resuming ? WebSocket.OPEN : primary.readyState;
    }
    send(data) {
      if (!duplex || typeof data === 'string') { primary?.send(data); return; }
      const packet = sent.add(data);
      primary?.send(packet);
      if (data.byteLength > mirrorPayloadLimit) return;
      for (const path of mirrorPaths) {
        const mirror = mirrors[path];
        if (!isOpen(mirror)) continue;
        if (mirror.bufferedAmount + packet.length <= mirrorBufferLimit) mirror.send(packet);
        else routes?.skipped(path);
      }
    }
    close() {
      if (leaving || ended) return;
      leaving = true;
      for (const path of mirrorPaths) mirrors[path]?.close(leftCode);
      if (primary) primary.close();
      else queueMicrotask(() => finish(1005, ''));
    }
  }();

  const inbox = orderedPackets(payload => {
    routes?.delivered();
    stream.onmessage?.({ data: payload.slice().buffer });
  });

  function attach(socket) {
    primary = socket;
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', ({ data }) => {
      if (primary !== socket || ended) return;
      if (typeof data === 'string') {
        // Text that the page has used is not part of the game's stream.
        if (stream.dispatchEvent(new MessageEvent('message', { data, cancelable: true }))) stream.onmessage?.({ data });
        return;
      }
      routes?.arrived('primary', data);
      if (inbox.accept(data) !== 'taken') socket.close(4002, 'Invalid netplay packet');
    });
    socket.addEventListener('error', event => {
      // A connection that can be replaced is no error to the emulator.
      if (primary === socket && !(duplex && routes)) stream.onerror?.(event);
    });
    socket.addEventListener('close', ({ code, reason }) => {
      if (primary !== socket || ended) return;
      if (duplex && routes && !leaving && wasLost(code)) resume();
      else finish(code, reason);
    }, { once: true });
  }
  attach(first);

  function finish(code, reason) {
    if (ended) return;
    ended = true;
    stopSearch(leftCode);
    clearTimeout(retry);
    discovery?.abort();
    for (const socket of [primary, mirrors.separate, mirrors.fallback]) socket?.close(leftCode);
    const event = new CloseEvent('close', { code, reason });
    stream.onclose?.(event);
    stream.dispatchEvent(event);
  }

  function stopSearch(code) {
    clearTimeout(nextAttempt);
    clearTimeout(holdLimit);
    clearTimeout(unreachable);
    resuming = false;
    for (const attempt of attempts.values()) attempt.end(code);
  }

  /** The main connection is gone. The host keeps the place for a while, and the mirrors still carry the pads. */
  function resume() {
    const lost = primary;
    primary = undefined;
    resuming = true;
    lost.close(retryCode);
    routes.closed('primary');
    holdLimit = setTimeout(() => finish(1006, ''), holdMs);
    watchMirrors();
    const addresses = mirrorPaths.map(path => ({ path, url: path === 'separate' ? separateUrl : mirrorUrl }))
      .filter(({ url }) => url).sort((a, b) => isOpen(mirrors[b.path]) - isOpen(mirrors[a.path]));
    let turn = 0;
    const search = () => {
      nextAttempt = setTimeout(search, 500);
      const { path, url } = addresses[turn++ % addresses.length];
      if (!attempts.has(path)) attempt(path, url);
    };
    search();
  }

  function watchMirrors() {
    clearTimeout(unreachable);
    if (resuming && !mirrorPaths.some(path => isOpen(mirrors[path])))
      unreachable = setTimeout(() => finish(1006, ''), unreachableMs);
  }

  function attempt(path, url) {
    const address = new URL(url);
    address.pathname = '/netplay-resume';
    const socket = new WebSocket(address);
    socket.binaryType = 'arraybuffer';
    // A dead route may take long to confirm a close. This side does not wait for that.
    const release = () => {
      clearTimeout(deadline);
      if (attempts.get(path)?.socket === socket) attempts.delete(path);
      if (asking === socket) asking = undefined;
    };
    const end = code => {
      release();
      socket.close(code);
    };
    let deadline = setTimeout(end, 4000, retryCode);
    attempts.set(path, { socket, end });
    const current = () => attempts.get(path)?.socket === socket;
    socket.addEventListener('open', () => {
      if (!current()) return;
      // The host moves to every connection that asks, so only one may ask at a time.
      if (asking) { end(retryCode); return; }
      asking = socket;
      clearTimeout(deadline);
      deadline = setTimeout(end, 2000, retryCode);
      socket.send(JSON.stringify({ type: 'resume', next: inbox.next() }));
    }, { once: true });
    socket.addEventListener('message', ({ data }) => {
      if (!current()) return;
      let answer;
      try { answer = JSON.parse(data); } catch { /* Not an answer. */ }
      if (answer?.type !== 'resumed' || !Number.isInteger(answer.next)) { end(retryCode); return; }
      const missing = sent.from(answer.next);
      if (!missing) { finish(1006, ''); return; }
      release();
      stopSearch(retryCode);
      connection = answer.connection;
      attach(socket);
      routes.opened('primary');
      for (const packet of missing) socket.send(packet);
      scheduleRecovery();
    }, { once: true });
    socket.addEventListener('close', ({ code, reason }) => {
      if (!current()) return;
      release();
      if (!wasLost(code)) finish(code, reason);
    }, { once: true });
  }

  function scheduleRecovery() {
    if (!duplex || !isOpen(primary) || mirrors.separate || retry || discovery || (!discoverMirror && mirrors.fallback)) return;
    retry = setTimeout(async () => {
      retry = undefined;
      if (!isOpen(primary) || mirrors.separate) return;
      connectMirror(mirrorUrl, 'fallback');
      if (!discoverMirror) return;
      const controller = new AbortController();
      discovery = controller;
      const deadline = setTimeout(() => controller.abort(), 3000);
      try {
        const url = await discoverMirror(controller.signal);
        if (url && isOpen(primary)) {
          separateUrl = url;
          connectMirror(url, 'separate');
        }
      } catch { /* Keep playing while the separate route is unavailable. */ }
      finally {
        clearTimeout(deadline);
        discovery = undefined;
        scheduleRecovery();
      }
    }, 3000);
  }

  function connectMirror(url, path) {
    if (mirrors[path]) return;
    const socket = new WebSocket(url);
    mirrors[path] = socket;
    socket.binaryType = 'arraybuffer';
    let firstPacket = true;
    socket.addEventListener('message', ({ data }) => {
      if (ended) return;
      if (typeof data === 'string') {
        // The host can notice a loss seconds before this page does. News about an earlier one is late.
        if (data === `{"type":"main-lost","connection":${connection}}` && primary && !leaving) resume();
        return;
      }
      // Keep the fallback until the replacement's first packet reaches the
      // ordered stream. The fallback may still carry an earlier missing packet.
      const handoff = path === 'separate' && firstPacket && mirrors.fallback ? () => {
        if (mirrors.separate === socket && isOpen(socket)) mirrors.fallback?.close();
      } : undefined;
      routes.arrived(path, data);
      const result = inbox.accept(data, handoff);
      if (result === 'taken') firstPacket = false;
      // A packet that is too far ahead comes again on the main connection.
      else if (result === 'damaged') socket.close(4002, 'Invalid mirrored packet');
    });
    const deadline = setTimeout(() => socket.close(), 4000);
    socket.addEventListener('open', () => {
      clearTimeout(deadline);
      routes.opened(path);
      watchMirrors();
    }, { once: true });
    socket.addEventListener('close', ({ code, reason }) => {
      clearTimeout(deadline);
      routes.closed(path);
      mirrors[path] = null;
      if (ended || leaving) return;
      // The host closes a mirror with this code only when the place is gone. The main connection may be
      // lost or silent, so the page learns the reason here.
      if (code === 1000) { finish(code, reason); return; }
      if (resuming) { watchMirrors(); return; }
      if (path === 'separate') connectMirror(mirrorUrl, 'fallback');
      scheduleRecovery();
    }, { once: true });
  }

  return {
    stream,
    /** What the routes did since the first `startMirror`, or undefined before it. */
    measure: () => routes?.report(),
    startMirror() {
      if (!isOpen(primary) || mirrors.separate || mirrors.fallback) return;
      if (!routes) {
        routes = createRouteStats();
        routes.opened('primary');
      }
      if (separateUrl) connectMirror(separateUrl, 'separate');
      else {
        connectMirror(mirrorUrl, 'fallback');
        scheduleRecovery();
      }
    },
  };
}
