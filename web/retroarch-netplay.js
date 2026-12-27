import { sampleGamepad } from './controls.js';
import { mirrorNetplayDownlink } from './netplay-downlink.js';
import { invitationVersion } from './room-identity.js';
import { restoreInRoom } from './room-restore.js';

const port = 55435;
const toRetroPad = [2, null, null, 3, 4, 7, 5, 6, 12, 13, 10, 11, 9, 8, 0, 1];
const guestSeatStores = ['sessionStorage', 'localStorage'];
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

// PAL SLES-02194 multitap. Before executing a step the serial reply is
// part of the preceding console state, including on a nested rewind.
// The fourth driver already sees that reply during the normal poll.
export function advancePalSteering(ram) {
  if (ram.byteLength !== 0x200000) return;
  const view = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
  const word = address => view.getInt32(address, true);
  const half = address => view.getUint16(address, true);
  if (word(0xd6980) !== 1 || word(0xd6a10) !== 4 || word(0xdb198) <= 0 ||
      word(0xc3ca0) || word(0xc34e0) || half(0xec260) !== 0x5a80 || half(0xdac58) !== 0x8000) return;
  // Validate the entire packet before touching any driver's held bits.
  for (let seat = 0; seat < 4; seat++) {
    if (half(0xec262 + 8 * seat) !== 0x5a41 || half(0xdac5a + 8 * seat) !== 0x4100 ||
        word(0xda9f8 + 20 * seat) !== 0x20401 || word(0xda9fc + 20 * seat) !== seat) return;
  }
  const steering = 0xa0;
  for (let seat = 0; seat < 3; seat++) {
    const held = 0xdaa00 + 20 * seat;
    const reply = ram[0xec264 + 8 * seat];
    ram[held] = (ram[held] & ~steering) | (~reply & steering);
  }
}

function netplayEndpoint() {
  const endpoint = new URL('/netplay', location.href);
  endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (location.port === '8000') { endpoint.port = '8006'; endpoint.pathname = '/'; }
  return endpoint;
}

/** The controller key that this browser keeps for a dedicated room, if it keeps one. */
function keptController(room) {
  const name = `sled-controller-key:${room}`;
  try {
    const saved = sessionStorage.getItem(name) ?? localStorage.getItem(name);
    if (/^[a-f0-9]{32}$/.test(saved ?? '')) return saved;
  } catch { /* A browser without storage can still use a free controller. */ }
  return undefined;
}

export function checkNetplayInvitation({ room, token }) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(netplayEndpoint());
    const deadline = setTimeout(() => socket.close(), 8000);
    socket.addEventListener('open', () => {
      // A server's room that waits for the player of a load answers that player by this key.
      socket.send(JSON.stringify({ role: 'check', room, token, seatKey: keptController(room) }));
    }, { once: true });
    socket.addEventListener('close', event => {
      clearTimeout(deadline);
      if (event.code === 1000 && event.reason === 'Room available') resolve();
      else reject(new Error(event.reason || 'Could not reach the room. Check the connection and try again.'));
    }, { once: true });
  });
}

export async function prepareNetplay(emulator, {
  invitation, identity, onInvite, onClose, onRoster, dedicated, worker, widescreen, options, snapshot, netplayDelivery, mirrorOrigin,
}) {
  const room = worker ? { room: worker.room, token: worker.workerKey, v: invitationVersion } : invitation ?? {
    room: hex(crypto.getRandomValues(new Uint8Array(12))),
    token: hex(crypto.getRandomValues(new Uint8Array(32))),
    v: invitationVersion,
  };
  const role = worker ? 'worker' : invitation ? 'guest' : dedicated ? 'create' : 'host';
  const client = role === 'guest' || role === 'create';
  const seatKey = `sled-netplay-seat:${room.room}`;
  const controllerStorage = `sled-controller-key:${room.room}`;
  let previousSeatKey = dedicated && invitation ? keptController(room.room) : undefined;
  let rememberController = true;
  let preferredSlot;
  if (invitation && !dedicated) {
    for (const store of guestSeatStores) {
      try {
        const value = globalThis[store].getItem(seatKey);
        if (/^[1-3]$/.test(value ?? '')) {
          preferredSlot = Number(value);
          break;
        }
      } catch { /* Continue with any available storage. */ }
    }
  }
  const endpoint = netplayEndpoint();
  const duplex = netplayDelivery === 'mirror-v2';
  const mirrorParameter = duplex ? 'duplex' : 'downlink';
  let socket;
  let mirrorKey;
  function connect() {
    const primary = new URL(endpoint);
    if (dedicated && client && (duplex || netplayDelivery === 'mirror-v1')) {
      mirrorKey = hex(crypto.getRandomValues(new Uint8Array(24)));
      primary.searchParams.set(mirrorParameter, mirrorKey);
    }
    socket = new WebSocket(primary);
    const handlers = new AbortController();
    const { signal } = handlers;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Could not reach the room. Try again.')), dedicated && client ? 82_000 : 12_000);
      function finish(error, value) {
        clearTimeout(timer);
        handlers.abort();
        if (error) reject(error);
        else resolve(value);
      }
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ role, room: room.room, token: room.token, identity, preferredSlot,
          previousSeatKey, ...options, roster: !worker, restoreSnapshot: Boolean(snapshot) }));
        if (snapshot) socket.send(snapshot);
      }, { signal });
      socket.addEventListener('close', event => finish(new Error(event.reason || 'Could not connect to the room.')), { signal });
      socket.addEventListener('message', event => {
        let ready;
        try { ready = JSON.parse(event.data); } catch { return; }
        if (ready?.type === 'ready' && Number.isInteger(ready.slot) && ready.slot >= 0 && ready.slot <= 3) {
          finish(null, ready);
        }
      }, { signal });
    });
  }
  try {
    let ready;
    for (let attempt = 0; ; attempt++) {
      try {
        ready = await connect();
        break;
      } catch (error) {
        if (!previousSeatKey || error.message !== 'Controller is already connected') throw error;
        if (attempt === 0) {
          // A recently closed tab may still be releasing its connection.
          await new Promise(resolve => setTimeout(resolve, 2000));
        } else {
          previousSeatKey = undefined;
          rememberController = false;
        }
      }
    }
    const { slot, seatKey: controllerKey } = ready;
    let delivery;
    if (mirrorKey) {
      const mirror = new URL('/netplay-mirror', endpoint);
      mirror.searchParams.set(mirrorParameter, mirrorKey);
      function separateMirror(origin) {
        if (!duplex || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(origin ?? '')) return undefined;
        const url = new URL(mirror);
        url.host = new URL(origin).host;
        if (url.host !== mirror.host) return url;
      }
      const discoverMirror = duplex ? async signal => {
        const response = await fetch('/session-info', { cache: 'no-store', signal });
        if (response.ok) return separateMirror(response.headers.get('X-Sled-Netplay-Mirror-Origin'));
      } : undefined;
      delivery = mirrorNetplayDownlink(socket, mirror, {
        duplex, separateUrl: separateMirror(mirrorOrigin), discoverMirror,
      });
      // From here on the page and the emulator use the connection that outlives its WebSockets.
      socket = delivery.stream;
    }
    const connection = { slot, socket, owner: ready.owner, publish: () => onInvite(room) };
    let finishRelease;
    if (role === 'create') {
      connection.releaseForLoad = () => new Promise((resolve, reject) => {
        if (ready.releaseForLoad !== true) {
          reject(new Error('Restart the launcher to enable loading saved games.'));
          return;
        }
        if (socket.readyState !== WebSocket.OPEN || finishRelease) {
          reject(new Error('Could not prepare the room for loading. Try again.'));
          return;
        }
        const timeout = setTimeout(() => finishRelease(false), 4000);
        finishRelease = allowed => {
          clearTimeout(timeout);
          finishRelease = undefined;
          if (allowed) {
            connection.releasedForLoad = true;
            resolve();
          } else reject(new Error('The room is not available for loading a save. Try again when playing alone.'));
        };
        socket.send('{"type":"release-for-load"}');
      });
    }
    // A server's room loads a save into itself and keeps its name. The save goes on a connection of its
    // own; this one carries the live input and closes when the game has moved to the new emulator.
    let loading = false;
    let lostWhileLoading;
    if (ready.restore === true) {
      connection.restore = async (state, save) => {
        if (socket.readyState !== WebSocket.OPEN || loading) throw new Error('Could not prepare the room for loading. Try again.');
        loading = true;
        try {
          await restoreInRoom({ url: endpoint, room: room.room, token: room.token, seatKey: controllerKey, save, state });
        } catch (error) {
          loading = false;
          if (lostWhileLoading !== undefined) onClose(lostWhileLoading);
          throw error;
        }
      };
    }
    if (!worker) {
      connection.markSynchronized = () => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send('{"type":"synchronized"}');
          if (invitation && !dedicated) {
            for (const store of guestSeatStores) {
              try { globalThis[store].setItem(seatKey, String(slot)); } catch { /* Optional. */ }
            }
          }
        }
        delivery?.startMirror();
      };
      socket.addEventListener('message', event => {
        if (typeof event.data !== 'string') return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message?.type === 'ownership') connection.owner = message.owner === true;
        else if (message?.type === 'roster' && Array.isArray(message.seats)) onRoster?.(message, slot);
        else if (message?.type === 'released-for-load') finishRelease?.(message.allowed === true);
        else return;
        event.stopImmediatePropagation();
        event.preventDefault();
      });
    }
    if (mirrorKey && duplex) {
      // The host times the routes and sees what this guest sends. It tells the holder of the key only.
      connection.measureRoutes = async () => {
        const guest = delivery.measure();
        if (!guest) return undefined;
        let host = null;
        try {
          const response = await fetch(`/netplay-stats?${mirrorParameter}=${mirrorKey}`,
            { cache: 'no-store', signal: AbortSignal.timeout(3000) });
          if (response.ok) host = await response.json();
        } catch { /* This guest's own part is still worth showing. */ }
        return { guest, host };
      };
    }
    if (controllerKey) {
      try { sessionStorage.setItem(controllerStorage, controllerKey); } catch { /* Optional. */ }
      if (rememberController) {
        try { localStorage.setItem(controllerStorage, controllerKey); } catch { /* Optional. */ }
      }
    }
    const { Module: module, gameManager: manager } = emulator;
    if (!module.sledInstallNetplay || !module._sled_netplay_status) throw new Error('RetroArch Netplay core is missing. Rebuild the emulator.');
    module.sledInstallNetplay(client ? 'guest' : role, socket, endpoint.href, port, room.room);
    socket.addEventListener('close', event => {
      const reason = event.reason || 'Disconnected from the room. Open the invitation again to rejoin.';
      // Whether a connection that closes during a load is a lost room is known when the load has ended.
      if (loading) lostWhileLoading = reason;
      else if (!connection.releasedForLoad) onClose(reason);
    }, { once: true });
    const config = '/home/web_user/.config/retroarch/retroarch.cfg';
    const existing = module.FS.readFile(config, { encoding: 'utf8' });
    module.FS.writeFile(config, existing + '\nnetplay_public_announce = "false"\nnetplay_nat_traversal = "false"\n'
      + 'pause_nonactive = "false"\nnetplay_check_frames = "0"\n'
      // The client already skips private drawing during explicit recovery.
      // Keep completed wide frames when RetroArch briefly goes nonblocking.
      + (dedicated && client && widescreen ? 'fastforward_frameskip = "false"\n' : '')
      + (worker ? 'netplay_start_as_spectator = "true"\nnetplay_max_connections = "4"\n'
        + 'netplay_allow_slaves = "true"\nnetplay_require_slaves = "true"\n'
        : `netplay_request_device_p${slot + 1} = "true"\n`));
    const callMain = module.callMain;
    module.callMain = argv => callMain([
      '--port', String(port), ...(client ? ['--connect', '127.0.0.1'] : ['--host']), ...argv,
    ]);
    manager.getFrameNum = () => module._sled_frame_count();
    return connection;
  } catch (error) {
    socket.close();
    throw error;
  }
}

export function driveRetroPad(emulator, { keyMap, gamepadIndex, gamepadProfiles, wakeInput, bufferSteering }, controller = () => 0) {
  const { gameManager: manager, elements } = emulator;
  let keyboard = 0xffff;
  let last = 0xffff;
  let previousController = controller();
  manager.setKeyboardEnabled(false);
  manager.simulateInput = () => {}; // The lobby owns keyboard and gamepad bindings.
  let pending = 0, expires = 0;
  const release = () => { keyboard = 0xffff; pending = 0; };
  window.addEventListener('blur', release);
  document.addEventListener('visibilitychange', release);
  elements.parent.addEventListener('focusout', release);
  const game = document.querySelector('#game');
  const active = () => document.hasFocus() && !document.hidden && !document.querySelector('dialog[open]');
  if (bufferSteering) {
    // A scheduled callback can run after this step's pad was already sent.
    // Only the native input poll can consume a missed keyboard edge.
    emulator.Module.sledReadSteering = buttons => {
      const direction = pending;
      pending = 0;
      if (!direction || (buttons & 0xc0) || performance.now() > expires || !active() || !bufferSteering()) return 0;
      return direction;
    };
  }
  game.addEventListener('focusout', release);
  for (const type of ['keydown', 'keyup']) {
    game.addEventListener(type, event => {
      if (event.target.closest?.('input,select,textarea,button,[contenteditable="true"]')) return;
      const bit = keyMap[event.code];
      if (bit === undefined) return;
      const previous = keyboard;
      if (type === 'keyup') keyboard |= 1 << bit;
      else if (!event.metaKey && !event.altKey) keyboard &= ~(1 << bit);
      if (bufferSteering && type === 'keydown' && keyboard !== previous && (bit === 7 || bit === 5)) {
        pending = active() && bufferSteering() ? 1 << toRetroPad[bit] : 0;
        expires = performance.now() + 80;
      }
      if (wakeInput && keyboard !== previous && active()) wakeInput();
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  return () => {
    const slot = controller();
    if (slot !== previousController) last = 0xffff;
    const focused = active();
    if (!focused || slot !== previousController) pending = 0;
    const pad = focused
      ? sampleGamepad(keyboard, gamepadIndex?.(), gamepadProfiles) : 0xffff;
    const changed = pad ^ last;
    for (let bit = 0; bit < 16; bit++) {
      const button = toRetroPad[bit];
      if (button !== null && (changed & (1 << bit))) {
        manager.functions.simulateInput(slot, button, Number(!(pad & (1 << bit))));
      }
    }
    last = pad;
    previousController = slot;
  };
}
