import { identifyDisc } from './disc-identity.js';
import { packDiscPages } from './disc-pages.js';
import { readDiscZip } from './disc-zip.js';
import { chosenDisc } from './local-disc.js';

// Where a player's disc comes from (brief §11.2, D87): their own CUE and BIN files, a ZIP they saved,
// or the server's download where the session offers it. The room compares the disc, not its source.

const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** The sources a session offers: the download only where the server gives the disc away (D73). */
export function offeredSources(info) {
  return info.discMode === 'shared' ? ['files', 'zip', 'download'] : ['files', 'zip'];
}

/**
 * The source chosen first (D87): the last one chosen on this address while offered, else the kind of a
 * copy remembered there (`remembered`, restoreCopy), else the download, else the files.
 */
export function initialSource(offered, last, remembered) {
  if (offered.includes(last)) return last;
  if (offered.includes(remembered)) return remembered;
  return offered.includes('download') ? 'download' : 'files';
}

/**
 * Refuses a disc that is not the room's when the session info names the room's disc (D74, D89). The
 * Python launcher's local mode names none, and the room then compares the players' identities.
 */
export function checkRoomDisc(info, disc) {
  if (isHash(info.disc) && disc !== info.disc)
    throw new Error('These game files are not the disc this room plays. Use the host\'s CUE and BIN files under the same names, or a ZIP of them.');
}

/** What a chosen disc keeps in the browser's blob store during launch (D86, D90). */
export const heldBytes = files => files.reduce((sum, file) => sum + (file.held ?? 0), 0);

/**
 * The disc of the files a player chose, with its identity: the exact copy of the room's archive as
 * `{ archive, disc, pal }` with the session info's identity (D74), any other choice as
 * `{ files, disc, pal, held }`, identified here and checked against the room's disc. `null` when
 * nothing is chosen. A refusal is final: no other source is tried.
 */
export async function copyDisc(list, info, report = () => {}) {
  const chosen = await chosenDisc(list, info.archive, report);
  if (!chosen) return null;
  if (chosen.archive) return { archive: chosen.archive, disc: info.disc, pal: info.pal };
  const { disc, pal } = await identifyDisc(chosen.files, report);
  checkRoomDisc(info, disc);
  return { files: chosen.files, disc, pal, held: heldBytes(chosen.files) };
}

// Keep the full disc out of EmulatorJS's extraction worker. For a stored ZIP
// the reader checks CRCs in a stream and returns slices of the original Blob.
export async function emulatorDisc({ files, archive, discard }, report) {
  // Only completed downloads and browser cache entries have a cleanup callback.
  // An invalid disc never reaches the emulator's onGameStart cleanup.
  if (!files) {
    try { files = await readDiscZip(archive, report); }
    catch (error) {
      try { await discard?.(); } catch { /* Preserve the archive error. */ }
      throw error;
    }
  }
  const [cue, ...tracks] = files;
  return {
    EJS_gameName: cue.name,
    EJS_gameUrl: cue.data,
    EJS_externalFiles: Object.fromEntries(tracks.map(track => ['/' + track.name, track.data])),
  };
}

// MEMFS takes the logical length from usedBytes, even for SEEK_END and stat.
// Change only this node's read operation. A write, resize or direct access to
// contents restores normal storage. Streams already opened keep their old ops.
function usePages(node, pages) {
  const original = node.stream_ops;
  function restore(value) {
    Object.defineProperty(node, 'contents', { value, writable: true, enumerable: true, configurable: true });
    node.stream_ops = original;
    pages = null;
  }
  Object.defineProperty(node, 'contents', {
    configurable: true, enumerable: true,
    get() {
      const bytes = new Uint8Array(node.usedBytes);
      pages.read(bytes, 0, bytes.length, 0);
      restore(bytes);
      return bytes;
    },
    set: restore,
  });
  node.stream_ops = {
    ...original,
    read(stream, buffer, offset, length, position) {
      if (!pages) return original.read(stream, buffer, offset, length, position);
      return pages.read(buffer, offset, length, position);
    },
  };
}

function storeTrack(fs, path, bytes) {
  fs.writeFile(path, bytes, { canOwn: true });
  // The pinned core uses MEMFS at the root. Only adapt its ordinary file
  // operations and a plain, owned buffer. The successful write stands if
  // inspection is unsupported or the extra packing allocation fails.
  let node, pages;
  try {
    const root = fs.root;
    const ops = root?.mount?.type?.ops_table?.file?.stream;
    if (typeof ops?.read !== 'function') return;
    node = fs.lookupPath(path).node;
    if (node?.mount !== root.mount || node.parent !== root || node.usedBytes !== bytes.length) return;
    const stream = Object.getOwnPropertyDescriptor(node, 'stream_ops');
    const contents = Object.getOwnPropertyDescriptor(node, 'contents');
    if (!stream?.writable || stream.value !== ops || !contents?.writable || !contents.configurable ||
        !(contents.value instanceof Uint8Array) || contents.value.buffer !== bytes.buffer ||
        contents.value.byteOffset !== bytes.byteOffset || contents.value.length !== bytes.length) return;
    pages = packDiscPages(bytes);
  } catch {
    return;
  }
  if (pages) usePages(node, pages);
}

// EmulatorJS normally copies each Blob into an array and MEMFS copies that array
// again. Only hand off buffers we read ourselves for this disc's root tracks.
export function installDiscLoader(prototype, tracks) {
  const load = prototype.loadExternalFiles;
  // The validated CUE decides which files are tracks, regardless of suffix.
  // Remember just the paths so this hook cannot keep the source Blobs alive.
  const paths = new Set(Object.keys(tracks));
  prototype.loadExternalFiles = async function (...args) {
    if (this.EJS.config.externalFiles !== tracks) return load.apply(this, args);
    const entries = Object.entries(tracks);
    if (!entries.length || entries.length !== paths.size ||
        !entries.every(([path, file]) => paths.has(path) && /^\/[^/\\]+$/.test(path) && file instanceof Blob))
      return load.apply(this, args);
    try {
      for (const [path, file] of entries) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        storeTrack(this.FS, path, bytes);
      }
    } catch (error) {
      this.EJS.startGameError('Could not load the disc. Reload and check your game files.');
      throw error;
    }
  };
}

// Called only after startup. The manager and the launcher share the external
// file map. Settled lobby checks can also retain all inflated entries. The
// save/load callback keeps the original selection separately.
export function releaseDiscSources(tracks, copies) {
  for (const path of Object.keys(tracks)) delete tracks[path];
  copies.files = copies.zip = null;
}

// A copy chosen through the browser's picker is remembered for this address by its handles and the
// identity they gave (D88): no disc bytes go into the browser's storage. A store is
// `{ get(key), put(key, value), delete(key) }` (web/game-data-folder.js, gameDataStore).
const SOURCE = 'source';
// Wrapper 1.0 kept a Quick Tunnel's saved ZIP as `{ sha256, handle }` (its archive's checksum).
const LEGACY = 'selected';
const READ = { mode: 'read' };

/** Keeps a verified copy for this address. A browser that refuses storage still plays this time. */
export async function rememberCopy(store, { kind, handles, disc }) {
  try { await store.put(SOURCE, { kind, handles, disc }); }
  catch { /* Nothing is remembered; the player chooses again next time. */ }
}

/**
 * The copy chosen earlier on this address: `{ kind, handles, files }` when read access holds, so it is
 * used without a picker; `{ kind, handles }` when the browser must ask again, which Join does with its
 * click (reopenCopy); null when there is none, it was another disc, access was refused or a file is gone.
 */
export async function restoreCopy(store, info) {
  try {
    let record = await store.get(SOURCE);
    if (!record) {
      const legacy = await store.get(LEGACY);
      if (!legacy?.handle || !info.archive || legacy.sha256 !== info.archive.sha256) return null;
      record = { kind: 'zip', handles: [legacy.handle] };
    }
    const { kind, handles, disc } = record;
    if (!['files', 'zip'].includes(kind) || !Array.isArray(handles) || !handles.length) return null;
    if (isHash(disc) && isHash(info.disc) && disc !== info.disc) return null;
    const states = await Promise.all(handles.map(handle => handle.queryPermission(READ)));
    if (states.some(state => state !== 'granted' && state !== 'prompt')) return null;
    if (states.includes('prompt')) return { kind, handles };
    return { kind, handles, files: await Promise.all(handles.map(handle => handle.getFile())) };
  } catch { return null; }
}

/**
 * Asks again for read access to a remembered copy; call it first in the click of `button` (the launch
 * button's words, or the saved games list's), for its activation. A refusal may be retried; a file that
 * can no longer be read throws an error marked `gone`, and that copy must be chosen again.
 */
export async function reopenCopy({ kind, handles }, button = 'Join game') {
  const zip = kind === 'zip';
  for (const handle of handles) {
    if (await handle.queryPermission(READ) === 'granted') continue;
    if (await handle.requestPermission(READ) !== 'granted')
      throw new Error(`Allow access to ${zip ? 'your saved ZIP' : 'your game files'} to play. You can retry with ${button}.`);
  }
  try { return await Promise.all(handles.map(handle => handle.getFile())); }
  catch {
    throw Object.assign(new Error(zip
      ? 'Your saved ZIP was moved, renamed or deleted since you chose it. Choose it again.'
      : 'Your game files were moved, renamed or deleted since you chose them. Choose them again.'), { gone: true });
  }
}
