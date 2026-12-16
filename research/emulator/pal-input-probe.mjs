// Read-only diagnostic for PAL SLES-02194 with four digital pads on port 1.
// Sample at sledCoreAfter. Pair by the same committed frame on every peer.
// The serial reply and driver record can belong to different polling steps.
export function sampleSteering(ram) {
  if (ram.byteLength !== 0x200000) return null;
  const view = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
  const word = address => view.getInt32(address, true);
  const half = address => view.getUint16(address, true);
  if (word(0xd6980) !== 1 || word(0xd6a10) !== 4 || word(0xdb198) <= 0 ||
      word(0xc3ca0) || word(0xc34e0)) return null;
  if (half(0xec260) !== 0x5a80 || half(0xdac58) !== 0x8000) return null;

  const serial = [], raw = [], held = [], game = [];
  const steering = 0xa0; // Left 0x80, right 0x20 in PSX button order.
  for (let seat = 0; seat < 4; seat++) {
    const reply = 0xec264 + 8 * seat;
    const packet = 0xdac5c + 8 * seat;
    const driver = 0xdaa00 + 20 * seat;
    if (half(reply - 2) !== 0x5a41 || half(packet - 2) !== 0x4100 ||
        word(driver - 8) !== 0x20401 || word(driver - 4) !== seat) return null;
    serial.push(~view.getUint8(reply) & steering);
    raw.push(~view.getUint8(packet) & steering);
    held.push(view.getUint8(driver) & steering);
    game.push(view.getUint8(0xc43ac + 28 * seat) & steering);
  }

  // Compact comparison over the four racer records. This is a word-wise
  // fingerprint only. A matching value cannot certify the full machine.
  let hash = 2166136261;
  for (let addr = 0xdae20; addr < 0xdae20 + 4 * 0x530; addr += 4)
    hash = Math.imul(hash ^ word(addr), 16777619);
  return { serial, raw, held, game, racerHash: hash >>> 0 };
}
