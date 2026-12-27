import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');
const mib = 1024 ** 2;
const samples = () => Array.from({ length: 11 }, (_, i) => ({
  ms: 500 * i,
  launcher: { pid: 1, cpuMs: 200 + 10 * i, bytes: (50 + i) * mib },
  server: { pid: 2, cpuMs: 500 + i, bytes: (70 - i) * mib },
}));

test('idle CPU is relative to one core, with per-process sampled working sets', async () => {
  const { summarize } = await import('../../packaging/windows/ci-report.mjs');
  assert.deepEqual(summarize(samples()), {
    seconds: 5, launcher: { cpu: 2, mean: 55.5, peak: 60 }, server: { cpu: 0.2, mean: 64.5, peak: 69 },
  });
});

test('missing, replaced, reversed and runaway idle samples cannot pass', async () => {
  const { summarize } = await import('../../packaging/windows/ci-report.mjs');
  for (const change of [
    rows => rows.pop(), rows => delete rows[1].server, rows => rows[5].launcher.pid++,
    rows => rows[2].ms = rows[1].ms, rows => rows[10].ms = 99000,
    rows => rows[4].server.cpuMs = 0, rows => rows[2].launcher.bytes = NaN,
    rows => rows[5].server.bytes = 0, rows => rows[4].server.bytes = 600 * mib,
    rows => rows[5].server.bytes = 1, rows => rows.forEach(row => row.launcher.pid = 2 ** 32),
    rows => rows.forEach(row => row.server.pid = 1),
    rows => rows.forEach(row => row.launcher.cpuMs = row.ms),
  ]) {
    const rows = samples();
    change(rows);
    assert.throws(() => summarize(rows));
  }
});

test('hosted checks launch the actual app after smoke and check data after reinstall and removal', async () => {
  const build = await read('packaging/windows/Build.ps1');
  assert.match(build, /--smoke[\s\S]+if \(\$Hosted\)[\s\S]+Measure-Launcher/);
  assert.match(build, /Test-Layout \$portable \$true[\s\S]+Test-Layout \$installed \$false[\s\S]+Confirm-Profiles[\s\S]+unins000.exe[\s\S]+Confirm-Profiles/);
  const ps = await read('packaging/windows/Check-Launcher.ps1');
  for (const expected of ['ParentProcessId', 'ExecutablePath', 'MainWindowHandle', 'TotalProcessorTime', 'WorkingSet64',
    'CloseMainWindow()', 'WaitForExit', 'ExitCode', 'Start-Sleep -Milliseconds 500']) assert.ok(ps.includes(expected), expected);
});
test('four independent sessions reclaim their seats and the solo owner returns after a byte-exact restore',
  { timeout: 30000 }, async () => {
    const { exerciseProfiles } = await import('../../packaging/windows/profiles.mjs');
    const { Worker } = await import('node:worker_threads');
    const { repoRoot } = await import('../scripts/lib.mjs');
    const { createRequire } = await import('node:module');
    const ws = createRequire(new URL('../../research/network/retroarch-relay.mjs', import.meta.url)).resolve('ws');
    // Four independent JS contexts on the developer machine. Hosted Windows
    // uses the same client script and server with real browser storage.
    function launch(config, signal) {
      const worker = new Worker([
        "const { workerData: data } = require('node:worker_threads');",
        "const Socket = require(data.ws);",
        "globalThis.WebSocket = class extends Socket {",
        "  constructor(url) { super(url, {origin:data.config.origin}); }",
        // ws has no DOM propagation or native downstream listener in this test.
        "  addEventListener(type, fn, options) {",
        "    if (type !== 'message') return super.addEventListener(type, fn, options);",
        "    return super.addEventListener(type, e => fn(Object.assign(e, {stopImmediatePropagation(){}, preventDefault(){}})), options);",
        "  }",
        "};",
        "globalThis.location = new URL(data.config.endpoint);",
        "function store() { const m = new Map(); return {setItem:(k,v)=>m.set(k,v),getItem:k=>m.get(k),clear:()=>m.clear()}; }",
        "globalThis.localStorage=store(); globalThis.sessionStorage=store();",
        "import(data.page).then(m=>m.startProfile(data.config));",
      ].join('\n'), { eval: true, workerData: { ws, config, page: new URL('../../packaging/windows/profile-client.mjs', import.meta.url).href } });
      signal.addEventListener('abort', () => worker.terminate(), { once: true });
      return { exited: new Promise((resolve, reject) => worker.once('exit', resolve).once('error', reject)) };
    }
    const result = await exerciseProfiles(repoRoot, launch, { webPort: 0, relayPort: 0 });
    assert.deepEqual(result, { seats: 4, rejoined: 4, blocked: true, restored: true });
  });
test('only CI gets the profile runner and packaged browser check', async () => {
  const { files } = await import('../../packaging/windows/payload.mjs');
  const { sourcePaths } = await import('../../packaging/windows/private-inputs.mjs');
  for (const name of ['profiles.mjs', 'profile-client.mjs', 'ci-report.mjs', 'Check-Launcher.ps1']) {
    assert.ok(sourcePaths().includes('packaging/windows/' + name), name);
    assert.ok(!files().some(file => file.endsWith('/' + name)));
  }
  assert.match(await read('packaging/windows/Build.ps1'), /if \(\$Hosted\) \{\s+& "\$Directory\\node.exe" "\$PSScriptRoot\\profiles.mjs" \$Directory \$edge \$work \$Layout\s+if \(\$LASTEXITCODE\)/);
});
test('only the tested release version and complete results for all three launches produce a report', async () => {
  const { buildReport } = await import('../../packaging/windows/ci-report.mjs');
  const results = () => Object.fromEntries(['portable', 'setup', 'reinstall'].map(name =>
    [name, { samples: samples(), profiles: { seats: 4, rejoined: 4, blocked: true, restored: true } }]));
  const report = buildReport(results(), '1.4.0', '1.4.0', 'a'.repeat(40));
  for (const label of ['1.4.0', 'a'.repeat(40), 'portable', 'setup', 'reinstall', 'MiB', 'CPU', '4/4', 'synthetic'])
    assert.ok(report.includes(label), label);
  assert.doesNotMatch(report, /controllerKey|fingerprint|token|\\\\Users|Player-/);
  for (const change of [r => delete r.reinstall, r => r.portable.profiles.rejoined--,
    r => r.setup.profiles.restored = false, r => delete r.portable.profiles.blocked, r => r.reinstall.samples.pop()]) {
    const data = results();
    change(data);
    assert.throws(() => buildReport(data, '1.4.0', '1.4.0', 'a'.repeat(40)));
  }
  assert.throws(() => buildReport(results(), '1.4.0', '1.3.0', 'a'.repeat(40)));
  assert.throws(() => buildReport(results(), '1.4.0', '1.4.0', 'unknown'));
});

test('version, performance and live W1 tip checks must precede draft creation', async () => {
  const workflow = await read('.github/workflows/windows-private.yml');
  const script = await read('packaging/windows/Build.ps1');
  const inOrder = (text, list) => {
    let offset = 0;
    for (const item of list) {
      const match = text.indexOf(item, offset);
      assert.ok(match >= offset, item);
      offset = match + item.length;
    }
  };
  inOrder(script, ['function Confirm-Version', '[Diagnostics.FileVersionInfo]::GetVersionInfo($File)',
    '$actualVersion -cne $version', 'FilePrivatePart -ne 0', 'function Test-Layout',
    'Confirm-Version "$Directory\\SledStorm.exe"', 'Uninstall check failed', 'Confirm-Version $setup',
    'ci-report.mjs', 'if ($LASTEXITCODE)', 'Move-Item -LiteralPath $candidate']);
  inOrder(workflow, ['Build.ps1 -Hosted', 'verified-summary.md', 'git/ref/heads/w1-windows-tests',
    '$tip.object.sha -cne $env:GITHUB_SHA', 'draft = $true', 'body = ', '$summary', 'Invoke-RestMethod -Method Post']);
  assert.match(await read('packaging/windows/ci-report.mjs'), /GITHUB_STEP_SUMMARY/);
});
test('shutdown includes a successful server exit, not only termination', async () => {
  const script = await read('packaging/windows/Check-Launcher.ps1');
  assert.match(script, /\$server\.WaitForExit\(10000\).*?\$server\.ExitCode -ne 0/);
});

test('the draft step checks the complete verified report including the last row', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { createHash } = await import('node:crypto');
  const { execFileSync } = await import('node:child_process');
  const { repoRoot } = await import('../scripts/lib.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'ci-metrics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const layout of ['portable', 'setup', 'reinstall']) {
    await writeFile(join(dir, layout + '.json'), JSON.stringify(samples()));
    await writeFile(join(dir, layout + '-profiles.json'), JSON.stringify({ seats: 4, rejoined: 4, blocked: true, restored: true }));
  }
  const output = join(dir, 'output');
  execFileSync(process.execPath, [join(repoRoot, 'packaging/windows/ci-report.mjs'), dir, dir, (await read('VERSION')).trim()],
    { env: { ...process.env, GITHUB_SHA: 'b'.repeat(40), GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, 'summary') } });
  const report = await readFile(join(dir, 'verified-summary.md'), 'utf8');
  const digest = value => createHash('sha256').update(value).digest('hex');
  assert.equal((await readFile(output, 'utf8')).trim(), 'report_sha256=' + digest(report));
  assert.notEqual(digest(report), digest(report.split('\n')[0] + '\n'));
  const workflow = await read('.github/workflows/windows-private.yml');
  assert.match(workflow, /steps\.build\.outputs\.report_sha256[\s\S]+Get-FileHash -LiteralPath \$reportPath[\s\S]+-ne \$env:REPORT_SHA256[\s\S]+draft = \$true/);
});
