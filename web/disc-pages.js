// Lossless storage for synchronous CD reads. Within each 4 KiB page, predict
// a 16-bit word from the one two positions earlier (same channel on CD audio).
// Every 32 words share a width. Width 16 stores literals, including jumps
// between signed extremes. Encoding and decoding use the same native byte order.
const PAGE = 4096;
const WORDS = PAGE / 2;
const GROUP = 32;

function widthOf(input, start) {
  const first = start % WORDS === 0;
  let mask = 0;
  for (let i = start; i < start + GROUP; i++) {
    const delta = input[i] - (first && i < start + 2 ? 0 : input[i - 2]);
    mask |= (delta << 1) ^ (delta >> 31);
  }
  return Math.min(16, 32 - Math.clz32(mask));
}

/** Return null when retaining the ordinary buffer is cheaper or nearly as cheap. */
export function packDiscPages(bytes) {
  if (bytes.length < 1024 * 1024 || bytes.byteOffset % 2) return null;
  const count = Math.floor(bytes.length / PAGE);
  const input = new Int16Array(bytes.buffer, bytes.byteOffset, count * WORDS);
  // Skip large data tracks cheaply. The full size check below still decides
  // whether to allocate a payload for any track that passes this estimate.
  const samples = 128;
  let sample = 0;
  for (let n = 0; n < samples; n++) {
    const start = Math.floor((n + 0.5) * count / samples) * WORDS;
    for (let i = start; i < start + WORDS; i += GROUP) sample += widthOf(input, i);
  }
  if (sample > 15 * samples * (WORDS / GROUP)) return null;

  const widths = new Uint8Array(input.length / GROUP);
  const offsets = new Uint32Array(count);
  let words = 0;
  for (let i = 0; i < input.length; i += GROUP) {
    if (i % WORDS === 0) offsets[i / WORDS] = words;
    const width = widthOf(input, i);
    widths[i / GROUP] = width;
    words += width * (GROUP / 16);
  }
  const size = words * 2 + widths.byteLength + offsets.byteLength + bytes.length % PAGE + PAGE;
  if (size > bytes.length * 0.92) return null;

  const data = new Uint16Array(words);
  let out = 0;
  for (let i = 0; i < input.length; i += GROUP) {
    const width = widths[i / GROUP];
    if (width === 16) {
      for (let j = i; j < i + GROUP; j++) data[out++] = input[j];
      continue;
    }
    if (!width) continue;
    const first = i % WORDS === 0;
    let bits = 0, pending = 0;
    for (let j = i; j < i + GROUP; j++) {
      const delta = input[j] - (first && j < i + 2 ? 0 : input[j - 2]);
      pending |= ((delta << 1) ^ (delta >> 31)) << bits;
      bits += width;
      if (bits >= 16) {
        data[out++] = pending;
        pending >>>= 16;
        bits -= 16;
      }
    }
  }
  return new DiscPages(data, widths, offsets, new Uint8Array(bytes.subarray(count * PAGE)), size);
}

class DiscPages {
  constructor(data, widths, offsets, tail, size) {
    this.data = data;
    this.widths = widths;
    this.offsets = offsets;
    this.tail = tail;
    this.byteLength = size;
    this.length = offsets.length * PAGE + tail.length;
    this.words = new Int16Array(WORDS);
    this.cache = new Uint8Array(this.words.buffer);
    this.cached = -1;
  }

  page(index) {
    if (index === this.offsets.length) return this.tail;
    if (this.cached === index) return this.cache;
    let pos = this.offsets[index];
    const decoded = this.words;
    for (let i = 0; i < WORDS; i += GROUP) {
      const width = this.widths[(index * WORDS + i) / GROUP];
      if (width === 16) {
        for (let j = i; j < i + GROUP; j++) decoded[j] = this.data[pos++];
        continue;
      }
      const mask = (1 << width) - 1;
      let bits = 0, pending = 0;
      for (let j = i; j < i + GROUP; j++) {
        if (bits < width) {
          pending |= this.data[pos++] << bits;
          bits += 16;
        }
        const code = pending & mask;
        pending >>>= width;
        bits -= width;
        decoded[j] = (j < 2 ? 0 : decoded[j - 2]) + ((code >>> 1) ^ -(code & 1));
      }
    }
    this.cached = index;
    return this.cache;
  }

  read(buffer, offset, length, position) {
    const size = Math.max(0, Math.min(length, this.length - position));
    for (let done = 0; done < size;) {
      const start = (position + done) % PAGE;
      const count = Math.min(size - done, PAGE - start);
      const page = this.page(Math.floor((position + done) / PAGE));
      buffer.set(page.subarray(start, start + count), offset + done);
      done += count;
    }
    return size;
  }
}
