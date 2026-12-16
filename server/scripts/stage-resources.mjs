// The shared desktop release uses pinned emulator inputs and no tunnel.
import { access, chmod, constants, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pinnedChromium } from './fetch-chromium.mjs';
import { pinnedCloudflared } from './fetch-cloudflared.mjs';
import { readJson, repoRoot, run, sha256File } from './lib.mjs';

const exists = path => access(path).then(() => true, () => false);

/** How an application bundle is copied: its relative links stay as they are, and unchanged files share their blocks. */
export const bundleCopy = { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE };

/** The files of the panel's page: the ones that the control listener serves (`PANEL_FILES` in src/host-server.ts). */
export const PANEL_FILES = ['index.html', 'panel.css', 'session.js', 'view.js', 'controller.js', 'panel.js'];

export const HARDWARE_RENDERER_FILE = 'generated/enge-hardware.js';

export const desktopMode = (env = process.env) => env.SLED_DESKTOP_RELEASE === '1';
export const desktopLicenses = ['Node-LICENSE.txt', 'RetroArch-COPYING.txt', 'PCSX-ReARMed-COPYING.txt',
  'Lightrec-COPYING.txt', 'libchdr-LICENSE.txt'];
export const desktopPins = {
  'network-core.data': '94e26b70b2f4ad60906820fa57b3adad1ca11da4e117282b2963032c1877f849',
  'native-build.json': 'e9fbd86845369dfaab5e2e777ae41f911b9eb2d1b7dbac42cc120a070b0470d4',
  'enge-hardware.js': 'a7ace2c514ba29a141d2943c3ff2a21e7e206fc013a53618d0083aeb911bbaa2',
};

export function checkDesktopResources(manifest) {
  const { emulator, cloudflared } = manifest;
  if (cloudflared !== null || emulator?.coreData !== desktopPins['network-core.data'] ||
      emulator.nativeBuild !== desktopPins['native-build.json'] || emulator.webgl2 !== desktopPins['enge-hardware.js'])
    throw new Error('Expected the verified local-only desktop payload.');
}

const WEB_SOURCE_FILES = [
  'app.js', 'controls-ui.js', 'controls.js', 'core-state.js', 'disc-download.js', 'disc-identity.js',
  'disc-pages.js', 'disc-parts.js', 'disc-sheet.js', 'disc-source.js', 'disc-zip.js', 'display.js',
  'game-data-folder.js', 'graphics-presets.js', 'hardware-preview.js', 'index.html', 'invitation.js',
  'launch-mode.js', 'lobby-mountains.svg', 'lobby-snow-trail.svg', 'lobby-ui.js', 'local-disc.js', 'netplay-downlink.js',
  'netplay-wire.js', 'pal-profile.js', 'performance-metrics.js', 'performance-ui.js', 'playstation-controller.svg',
  'retroarch-netplay.js', 'room-identity.js', 'room-restore.js', 'save-file.js', 'save-manager.js',
  'save-storage.js', 'shaders/crt-lottes.glsl', 'shaders/sharp-bilinear.glsl',
  'sled-storm-logo.png', 'sled-storm-pal-cover.jpg', 'solo-save.js', 'style.css',
];

export const RELEASE_WEB_FILES = [...WEB_SOURCE_FILES, HARDWARE_RENDERER_FILE];

// Keep in sync with tools/build-emulator.py. Only read paths chosen by the project.
const NATIVE_PATCHES = ['tools/prepare-emulator-native.py', 'research/emulator/sled-enhanced.c',
  'research/emulator/sled-view.c', 'research/emulator/sled-view.h'];

export async function checkNativePatches(build) {
  const rebuild = 'Rebuild with tools/build-emulator.py and tools/prepare-emulator.py --native.';
  if (Object.keys(build?.patches ?? {}).length !== NATIVE_PATCHES.length) {
    throw new Error(`Incomplete or unexpected native patch list. ${rebuild}`);
  }
  for (const path of NATIVE_PATCHES) {
    if (build.patches[path] !== await sha256File(join(repoRoot, path))) {
      throw new Error(`Native build differs from ${path}. ${rebuild}`);
    }
  }
}

/**
 * Copies the panel's page from `source`, the repository's `admin` folder, into the resource directory
 * `target`: the files of the page by name, so that its tests and whatever else lies in the folder stay out.
 */
export async function stagePanel(target, source = join(repoRoot, 'admin')) {
  await mkdir(join(target, 'admin'), { recursive: true });
  for (const name of PANEL_FILES) await cp(join(source, name), join(target, 'admin', name));
}

export async function stageResources(target, { candidate = false } = {}) {
  const webSource = join(repoRoot, 'web');
  const web = join(target, 'web');
  if (candidate) {
    await mkdir(join(web, 'shaders'), { recursive: true });
    for (const name of WEB_SOURCE_FILES) {
      await cp(join(webSource, name), join(web, name), bundleCopy);
    }
  } else {
    // Generate the packaged renderer below from the verified inputs, even when a local preview exists.
    await cp(webSource, web,
      { recursive: true, filter: source => !source.endsWith('.test.mjs') && !source.endsWith('.fixtures.json')
          && source !== join(webSource, HARDWARE_RENDERER_FILE)
          && !['frame-sync.js', 'session-client.js'].some(name => source.endsWith(`/${name}`)) });
  }
  const index = join(web, 'index.html');
  const html = await readFile(index, 'utf8');
  const marker = desktopMode() ? ' data-local-only="true"' : '';
  await writeFile(index, html.replace('<html lang="en">', '<html lang="en" data-launcher="mac"' + marker + '>'));
  await stagePanel(target);

  const program = desktopMode() ? null : await pinnedCloudflared();
  let cloudflared = null;
  if (program) {
    await mkdir(join(target, 'bin'), { recursive: true });
    await cp(program.path, join(target, 'bin', 'cloudflared'));
    await chmod(join(target, 'bin', 'cloudflared'), 0o755);
    cloudflared = { version: program.version, archiveSha256: program.archiveSha256, binarySha256: program.binarySha256 };
  }

  const browser = await pinnedChromium();
  let chromium = null;
  if (browser) {
    const destination = join(target, 'chromium', 'Chromium.app');
    if (candidate) {
      // Use the verified archive so extra files in a local Chromium cache stay out of the package.
      const staging = await mkdtemp(join(dirname(target), 'chromium-'));
      try {
        await run('/usr/bin/ditto', ['-x', '-k', browser.archive, staging]);
        await cp(join(staging, browser.archiveApplication), destination, bundleCopy);
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    } else {
      await cp(browser.application, destination, bundleCopy);
    }
    chromium = { version: browser.version, position: browser.position, commit: browser.commit,
      archiveSha256: browser.archiveSha256, executableSha256: browser.executableSha256, frameworkSha256: browser.frameworkSha256 };
  }

  const lockPath = join(repoRoot, 'emulator.lock.json');
  const locked = desktopMode();
  const inputs = join(repoRoot, 'inputs');
  const corePath = locked ? join(inputs, 'network-core.data') : join(repoRoot, '.cache', 'emulator-network-core.data');
  const buildPath = locked ? join(inputs, 'native-build.json') : join(repoRoot, '.cache', 'emulator-native-build.json');
  const vendor = join(locked ? inputs : join(repoRoot, 'vendor'), 'emulatorjs');
  const names = Object.keys((await readJson(lockPath)).files);
  const sources = [corePath, buildPath, ...names.map(name => join(vendor, name))];
  if (!(await Promise.all(sources.map(exists))).every(Boolean)) return { emulator: null, cloudflared, chromium };
  const renderer = join(web, HARDWARE_RENDERER_FILE);
  if (locked) {
    const { checkPrebuilt } = await import('../../packaging/windows/payload.mjs');
    await checkPrebuilt(await readJson(buildPath));
    await mkdir(dirname(renderer), { recursive: true });
    await cp(join(inputs, 'enge-hardware.js'), renderer);
  } else {
    if (candidate) await checkNativePatches(await readJson(buildPath));
    await run('python3', [join(repoRoot, 'tools', 'prepare-hardware-preview.py'), '--output', renderer]);
  }

  const emulator = join(target, 'emulator');
  await mkdir(emulator, { recursive: true });
  await cp(lockPath, join(emulator, 'emulator.lock.json'));
  await cp(corePath, join(emulator, 'network-core.data'));
  await cp(buildPath, join(emulator, 'native-build.json'));
  for (const name of names) {
    await mkdir(dirname(join(emulator, 'emulatorjs', name)), { recursive: true });
    await cp(join(vendor, name), join(emulator, 'emulatorjs', name));
  }
  return { emulator: { lock: await sha256File(lockPath), coreData: await sha256File(corePath),
    nativeBuild: await sha256File(buildPath), webgl2: await sha256File(renderer) }, cloudflared, chromium };
}
