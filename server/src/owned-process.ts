// A child process with an owner: a startup deadline, a readiness signal and a
// bounded stop that escalates only for this child.
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface ProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface OwnedProcess {
  name: string;
  pid: number;
  exited: Promise<ProcessExit>;
  /** The last of the child's error output, once it has ended and all of it has arrived. It may hold private links. */
  errors: Promise<string>;
  /** Asks the child to stop, then kills it after `graceMs`. Safe to call again. */
  stop(graceMs?: number): Promise<ProcessExit & { forced: boolean }>;
}

export interface OwnedProcessOptions {
  name: string;
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  /** Returns true for the stdout line that means the child is ready. Without it, a child is ready once it runs. */
  ready?: (line: string) => boolean;
  startupMs: number;
  onLine?: (line: string) => void;
  /**
   * A command that takes the child's PID as its last argument and ends the
   * child once this process is gone, however it died. See `guard` below.
   */
  guard?: { command: string; args: string[] };
}

export function startOwnedProcess(options: OwnedProcessOptions): Promise<OwnedProcess> {
  const { name, command, args, env, ready, startupMs, onLine, guard } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let started = false;
    let errors = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => { errors = (errors + chunk).slice(-2000); });

    let exit: ProcessExit | undefined;
    let watcher: ChildProcess | undefined;
    if (guard) child.once('spawn', () => {
      // The guard reads from a pipe that only this process holds open. It is detached, so it outlives us to do its job.
      watcher = spawn(guard.command, [...guard.args, String(child.pid)], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, detached: true });
      watcher.on('error', () => { /* Without a guard the child is still stopped the normal way. */ });
      watcher.stdin?.on('error', () => { /* The guard is gone. */ });
      watcher.unref();
      (watcher.stdin as unknown as { unref?(): void } | null)?.unref?.();
    });
    const exited = new Promise<ProcessExit>(done => {
      child.once('exit', (code, signal) => {
        exit = { code, signal };
        // Nothing is left to guard. The byte tells the guard that this is a release, not the loss of its owner.
        watcher?.stdin?.end('released');
        done(exit);
      });
    });
    const closed = new Promise<string>(done => child.once('close', () => done(errors)));
    let stopping: Promise<ProcessExit & { forced: boolean }> | undefined;
    const stop = (graceMs = 5000) => stopping ??= (async () => {
      let forced = false;
      if (!exit) child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (exit) return;
        forced = true;
        child.kill('SIGKILL');
      }, graceMs);
      const result = await exited;
      clearTimeout(timer);
      return { ...result, forced };
    })();

    const fail = (message: string) => {
      if (started) return;
      started = true;
      clearTimeout(deadline);
      const detail = errors.trim();
      reject(new Error(detail ? `${name}: ${message}\n${detail}` : `${name}: ${message}`));
    };
    const deadline = setTimeout(() => {
      child.kill('SIGKILL');
      fail(`not ready within ${startupMs} ms`);
    }, startupMs);
    child.once('error', error => fail(`could not start (${error.message})`));
    // 'close' follows 'exit' once the output pipes are drained, so the error text is complete.
    child.once('close', (code, signal) => fail(`exited before it was ready (${signal ?? `code ${code}`})`));

    const handOver = () => {
      if (started) return;
      started = true;
      clearTimeout(deadline);
      resolve({ name, pid: child.pid ?? -1, exited, errors: closed, stop });
    };
    if (!ready) child.once('spawn', handOver);
    createInterface({ input: child.stdout }).on('line', line => {
      onLine?.(line);
      if (ready?.(line)) handOver();
    });
  });
}

/**
 * Ends another process once this one loses its owner. The owner holds our
 * input open for as long as it lives, and the system closes it however the
 * owner dies. This is how a tunnel program never outlives a killed server.
 * An owner whose child has already ended writes a byte before it closes the
 * input: the PID may belong to someone else by then, so nothing is signalled.
 */
export function guard(target: string | undefined): Promise<number> {
  const pid = Number(target);
  if (!Number.isInteger(pid) || pid <= 1) return Promise.resolve(2);
  const alive = () => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  const signal = (name: NodeJS.Signals) => {
    try { process.kill(pid, name); } catch { /* It ended by itself. */ }
  };
  return new Promise<number>(resolve => {
    process.stdin.on('error', () => { /* A broken input also means the owner is gone. */ });
    let released = false;
    process.stdin.on('data', () => { released = true; });
    process.stdin.once('close', async () => {
      if (!released) {
        signal('SIGTERM');
        for (let attempt = 0; alive() && attempt < 30; attempt++) await delay(100);
        if (alive()) signal('SIGKILL');
      }
      resolve(0);
    });
    process.stdin.resume();
  });
}
