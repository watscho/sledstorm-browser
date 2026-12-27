export const mirrorPayloadLimit = 512;
export const mirrorBufferLimit = 256 * 1024;
export const sequenceBytes = 4;

/** The player left. The host frees the controller at once. */
export const leftCode = 4000;
/** The page gave up one connection, but not its place in the room. */
export const retryCode = 4001;
/**
 * Whether something between the two ends dropped a connection, and neither end chose to close it. A browser
 * that closes a tab says 1001 without a reason. A proxy that restarts gives one.
 */
export const isLost = (code, reason = '') => code === 1006 || (code >= 1011 && code <= 1014) || code === retryCode ||
  (code === 1001 && reason.length > 0);

const asBytes = data => ArrayBuffer.isView(data)
  ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  : new Uint8Array(data);

export function sequencePacket(sequence, data) {
  const payload = asBytes(data);
  const packet = new Uint8Array(sequenceBytes + payload.byteLength);
  new DataView(packet.buffer).setUint32(0, sequence);
  packet.set(payload, sequenceBytes);
  return packet;
}

/**
 * Numbers the packets of one direction and keeps the last ones, so that a new connection can send again
 * what the other side is missing.
 */
export function sentPackets({ packets = 2048, bytes = 1024 * 1024, first = 0 } = {}) {
  const kept = new Map();
  let next = first;
  let keptBytes = 0;
  return {
    add(data) {
      const packet = sequencePacket(next, data);
      kept.set(next, packet);
      keptBytes += packet.length;
      next = (next + 1) >>> 0;
      for (const [sequence, oldest] of kept) {
        if (kept.size <= packets && keptBytes <= bytes) break;
        kept.delete(sequence);
        keptBytes -= oldest.length;
      }
      return packet;
    },
    /** The packets from this number on, or undefined when one of them is gone or was never sent. */
    from(sequence) {
      const missing = (next - sequence) >>> 0;
      return missing > kept.size ? undefined : [...kept.values()].slice(kept.size - missing);
    },
  };
}

/**
 * Delivers numbered packets in order, whichever route they come on. `accept` says whether a packet was
 * `taken`, was too far `ahead` to keep, or is `damaged`. `next` is the number that is delivered next.
 */
export function orderedPackets(deliver) {
  let next = 0;
  let queuedBytes = 0;
  const pending = new Map();
  function accept(packet, afterDelivery) {
    if (!(packet instanceof ArrayBuffer || ArrayBuffer.isView(packet)) || packet.byteLength < sequenceBytes) return 'damaged';
    const bytes = asBytes(packet);
    const sequence = new DataView(bytes.buffer, bytes.byteOffset, sequenceBytes).getUint32(0);
    const ahead = (sequence - next) >>> 0;
    if (ahead >= 0x80000000) {
      afterDelivery?.();
      return 'taken';
    }
    const existing = pending.get(sequence);
    if (existing) {
      if (afterDelivery) existing.afterDelivery = afterDelivery;
      return 'taken';
    }
    if (ahead > 512 || (ahead && queuedBytes + bytes.length > mirrorBufferLimit)) return 'ahead';
    const payload = bytes.subarray(sequenceBytes);
    if (ahead) {
      pending.set(sequence, { payload, afterDelivery });
      queuedBytes += bytes.length;
      return 'taken';
    }
    next = (next + 1) >>> 0;
    deliver(payload);
    afterDelivery?.();
    while (pending.has(next)) {
      const queued = pending.get(next);
      pending.delete(next);
      queuedBytes -= queued.payload.length + sequenceBytes;
      next = (next + 1) >>> 0;
      deliver(queued.payload);
      queued.afterDelivery?.();
    }
    return 'taken';
  }
  return { accept, next: () => next };
}
