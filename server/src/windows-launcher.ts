// The only controller is the parent WinForms or GTK process. One line in, one line out.
// Never send an invitation in a status update or open an administration port.
import { connectionStatus } from '../../admin/view.js';
import { guard } from './owned-process.ts';
import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { isRoomPreference, readConfig, writeConfig } from './config-store.ts';
import { findDisc } from './disc-folder.ts';
import { createHostService, type HostStatus } from './host-service.ts';
import { createLog } from './log.ts';
import { currentPaths, ensureWritableRoots, type Paths } from './paths.ts';

export function createWindowsHost(paths: Paths, browser: string, ports: { gamePort?: number; netplayPort?: number } = {}) {
  if (!isAbsolute(browser)) throw new Error('Microsoft Edge is required.');
  // Edge's argument list must never contain a reusable room token. Each
  // navigation gets one short-lived redirect on the existing game origin.
  const pending = new Map<string, string>();
  const host = createHostService({ ...ports, paths, log: createLog(paths, false), launcher: true, backgroundTunnel: true, worker: { browser },
    consumeLaunch(path) {
      const link = pending.get(path);
      pending.delete(path);
      return link && link === host.localInvitation() ? link : null;
    },
  });
  return {
    ...host,
    launchRoom(link: string) {
      const path = '/join/' + randomBytes(16).toString('hex');
      pending.set(path, link);
      setTimeout(() => pending.delete(path), 30000).unref();
      return new URL(path, link).href;
    },
  };
}

export function needsConfirmation(room: HostStatus['room'], players: HostStatus['players']) {
  return room === 'restoring' || (players !== null && players.connected + players.reserved > 0);
}

interface Command {
  command: string;
  folder?: unknown;
  options?: unknown;
  force?: unknown;
}

export async function request(host: ReturnType<typeof createWindowsHost>, paths: Paths, input: Command) {
  const before = host.status();
  let url: string | undefined;
  let invitation: string | undefined;
  let confirm = false;
  switch (input.command) {
    case 'status': break;
    case 'configure': {
      if (before.room !== 'off') throw new Error('Stop the room before changing its settings.');
      if (typeof input.folder !== 'string' || !isAbsolute(input.folder) || !isRoomPreference(input.options))
        throw new Error('Choose a game folder and room settings.');
      const disc = await findDisc(input.folder);
      await writeConfig(paths, { version: 1, autoStart: false, discPolicy: 'local-only',
        gameFolder: disc.folder, roomOptions: input.options });
      host.configured();
      break;
    }
    case 'solo':
      url = await host.startSolo();
      break;
    case 'start':
      if (before.room !== 'off') throw new Error('Stop the current room first.');
      await host.start();
      break;
    case 'retry':
      if (before.tunnel !== 'failed' || before.problem?.component !== 'tunnel' || before.problem.retryable === false)
        throw new Error('The tunnel cannot be retried right now.');
      await host.start();
      break;
    case 'invite': {
      const link = host.invitation();
      if (!link || before.tunnel !== 'online' || !['open', 'restoring'].includes(before.room))
        throw new Error('The invitation is unavailable. Check the room status.');
      invitation = link;
      break;
    }
    case 'join': {
      const link = host.localInvitation();
      if (!link || (before.room !== 'open' && before.room !== 'restoring')) throw new Error('The local room is not open.');
      url = host.launchRoom(link);
      break;
    }
    case 'stop':
    case 'quit':
      if (input.force !== true && needsConfirmation(before.room, before.players)) confirm = true;
      else if (input.command === 'quit') await host.close();
      else await host.stop();
      break;
    default: throw new Error('Unknown launcher request.');
  }
  const { config, problem } = await readConfig(paths);
  const status = host.status();
  const { room, players, problem: issue } = status;
  const connection = connectionStatus(status, host.invitation());
  return { room, connection, invitation, connected: players?.connected ?? 0, reserved: players?.reserved ?? 0, confirm,
    folder: config.gameFolder, ...config.roomOptions, problem: problem ?? issue?.message ?? null, url };
}

async function serve() {
  const paths = currentPaths();
  await ensureWritableRoots(paths);
  const host = createWindowsHost(paths, process.env.SLED_SERVER_CHROME ?? '');
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  // Parent loss must also interrupt a pending start.
  process.stdin.once('end', () => { if (!host.closed()) void host.close(); });
  try {
    for await (const line of lines) {
      let response;
      try {
        response = await request(host, paths, JSON.parse(line));
      } catch (error) {
        response = { error: error instanceof Error ? error.message : 'Launcher request failed.' };
      }
      process.stdout.write(JSON.stringify(response) + '\n');
      if (host.closed()) break;
    }
  } finally {
    lines.close();
    if (!host.closed()) await host.close();
  }
}

if (import.meta.main) {
  if (process.argv[2] === 'internal' && process.argv[3] === 'guard') process.exitCode = await guard(process.argv[4]);
  else await serve();
}
