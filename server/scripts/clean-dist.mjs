// Keeps dist to the files of the newest build. A package script calls it once its build has passed its checks.
// What it takes away goes to the Trash, so that a file which was still wanted can be put back.
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { applicationName, distRoot, run } from './lib.mjs';

const CHECKSUMS = 'SHA256SUMS.txt';
/** What the builds of this checkout write: the application with its archives, the server alone, and the output of failed checks. */
const FOLDERS = new Set(['macos', 'sea', 'verify']);
const ARCHIVE = /^Sled-Storm-Server-(\d+\.\d+\.\d+)-(.+)$/;

async function moveToTrash(paths) {
  await run('/usr/bin/trash', ['-s', ...paths]);
}

/**
 * Moves everything to the Trash that is not of the build of `version` in `root`, and returns the paths. `made` names the
 * archives that the build wrote. A preview that it did not write is of an earlier build. Release archives of the same
 * version or a newer one stay, and so do a release's recovery files.
 * @param {string} root
 * @param {{ version: string, made?: string[] }} build
 * @param {(paths: string[]) => Promise<void>} [trash]
 */
export async function cleanDist(root, { version, made = [] }, trash = moveToTrash) {
  if (await realpath(root) !== root) throw new Error('Refusing to clean a linked output directory.');
  const directory = join(root, 'macos');
  const files = (await readdir(directory)).filter(name => name !== '.DS_Store');
  const application = `${applicationName}.app`;
  if (!files.includes(application)) throw new Error('Refusing to clean without a built application.');
  for (const name of made) {
    if (!files.includes(name) || !(await lstat(join(directory, name))).isFile()) throw new Error(`Missing or invalid package: ${name}`);
  }

  const fresh = new Set([application, ...made]);
  for (const name of files) {
    const [, of, suffix] = ARCHIVE.exec(name) ?? [];
    if (name.startsWith('rollback-') || (of && !suffix.includes('-preview.') && of.localeCompare(version, 'en', { numeric: true }) >= 0)) fresh.add(name);
  }
  if (files.includes(CHECKSUMS)) {
    const named = (await readFile(join(directory, CHECKSUMS), 'utf8')).split(/\r?\n/).map(line => line.slice(66));
    if (named.some(name => fresh.has(name))) fresh.add(CHECKSUMS);
  }
  const stale = [
    ...(await readdir(root)).filter(name => name !== '.DS_Store' && !FOLDERS.has(name)).map(name => join(root, name)),
    ...files.filter(name => !fresh.has(name)).map(name => join(directory, name)),
  ];
  if (stale.length) await trash(stale);
  return stale;
}

/** Cleans dist after a build that has passed. The build is good even if the Trash cannot be used. */
export async function tidyDist(build) {
  try {
    const stale = await cleanDist(distRoot, build);
    if (stale.length) console.log(`Moved to Trash: ${stale.map(path => path.slice(distRoot.length + 1)).join(', ')}`);
  } catch (error) {
    console.warn(`Build verified. Could not clean dist: ${error.message}`);
  }
}

/** The commands among `commands` whose program lies in `root`. */
export const runningFrom = (root, commands) => commands.filter(command => command.startsWith(`${root}/`));

/** A build replaces the application and its resources. A server that runs from them would lose its files in the middle of a game. */
export async function refuseWhileRunning(root = distRoot) {
  const commands = (await run('ps', ['-axwwo', 'command='])).split('\n');
  if (runningFrom(root, commands).length) throw new Error('Sled Storm Server is running from dist. Quit it, then build again.');
}
