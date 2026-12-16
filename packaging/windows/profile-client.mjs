// Test page only. Exercise the packaged browser adapter without a game disc.
import { prepareNetplay } from '../../web/retroarch-netplay.js';

export function startProfile({ origin, invitation, identity, id, saves }) {
  const commands = new WebSocket(origin.replace('http:', 'ws:') + '/commands/' + id);
  const storage = 'sled-controller-key:' + invitation.room;
  let connection;
  const emulator = { Module: {
    sledInstallNetplay() {}, _sled_netplay_status() {}, FS: { readFile: () => '', writeFile() {} },
  }, gameManager: {} };
  async function run(action) {
    if (action === 'join') {
      // A new tab has no session storage. Only this profile's durable key can get its controller back.
      sessionStorage.clear();
      connection = await prepareNetplay(emulator, { invitation, identity, dedicated: true, onClose() {} });
      connection.markSynchronized();
      const key = localStorage.getItem(storage);
      if (!/^[a-f0-9]{32}$/.test(key)) throw new Error('Missing profile key');
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      return { slot: connection.slot, fingerprint: Array.from(new Uint8Array(hash)).join('-') };
    }
    if (action === 'leave') {
      connection.socket.close();
      return 'left';
    }
    if (action === 'restore') {
      const bytes = new Uint8Array(4456472);
      bytes.set(new TextEncoder().encode('RASTATE'));
      bytes.set(new TextEncoder().encode('STv4 PCSXra f29871d'), 16);
      new DataView(bytes.buffer).setUint32(0x29934d, 1, true);
      bytes[512] = 73;
      try { await connection.restore(bytes, saves); }
      catch (error) {
        if (error.message === 'The room is not available for loading a save. Try again when playing alone.') return 'blocked';
        throw error;
      }
      return 'restored';
    }
    throw new Error('Unknown test action');
  }
  commands.onmessage = async event => {
    try { commands.send(JSON.stringify(await run(event.data))); }
    catch { commands.send(JSON.stringify('failed')); }
  };
}
