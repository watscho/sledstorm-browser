// Windows CI only. CPU percentages use one logical processor as 100%.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function summarize(rows) {
  assert.ok(Array.isArray(rows) && rows.length === 11, 'Expected a baseline and ten samples');
  const first = rows[0], last = rows.at(-1);
  assert.notEqual(first.launcher.pid, first.server.pid, 'Expected separate launcher and server');
  for (const [i, row] of rows.entries()) {
    assert.ok(Number.isFinite(row.ms) && row.ms >= 0);
    if (i) {
      const interval = row.ms - rows[i - 1].ms;
      assert.ok(interval >= 400 && interval <= 3000, 'Invalid sample interval');
    }
  }
  const elapsed = last.ms - first.ms;
  function usage(key) {
    const readings = rows.map(row => row[key]);
    const sizes = [];
    for (const [i, value] of readings.entries()) {
      assert.ok(Number.isInteger(value.pid) && value.pid > 0 && value.pid <= 0xffffffff &&
        value.pid === readings[0].pid, 'Invalid or changed process');
      assert.ok(Number.isFinite(value.cpuMs) && value.cpuMs >= 0 && (!i || value.cpuMs >= readings[i - 1].cpuMs));
      assert.ok(Number.isSafeInteger(value.bytes) && value.bytes >= 4096, 'Working set smaller than one page');
      if (i) sizes.push(value.bytes / 1048576);
    }
    const cpu = 100 * (last[key].cpuMs - first[key].cpuMs) / elapsed;
    const peak = Math.max(...sizes);
    assert.ok(cpu <= 80 && peak <= 512, key + ' exceeded the idle sanity limit');
    return { cpu, mean: sizes.reduce((a, b) => a + b) / sizes.length, peak };
  }
  return { seconds: elapsed / 1000, launcher: usage('launcher'), server: usage('server') };
}
const layouts = ['portable', 'setup', 'reinstall'];

export function buildReport(results, version, lockedVersion, revision) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(version, lockedVersion, 'VERSION and server lock differ');
  assert.match(revision, /^[a-f0-9]{40}$/);
  const lines = [
    '### Windows x64 ' + version + ' at ' + revision,
    '',
    'Idle after startup. CPU is a percentage of one logical core. Working set uses ten samples per process.',
    '',
    '| Launch | Process | Seconds | CPU | Mean MiB | Peak MiB |',
    '| --- | --- | ---: | ---: | ---: | ---: |',
  ];
  for (const layout of layouts) {
    const { profiles, samples } = results[layout];
    assert.deepEqual(profiles, { seats: 4, rejoined: 4, blocked: true, restored: true });
    const usage = summarize(samples);
    for (const key of ['launcher', 'server']) {
      const { cpu, mean, peak } = usage[key];
      lines.push('| ' + [layout, key, usage.seconds.toFixed(2), cpu.toFixed(2) + '%', mean.toFixed(1), peak.toFixed(1)].join(' | ') + ' |');
    }
  }
  lines.push('', 'Each launch passed 4/4 Edge seat returns, multiplayer restore refusal and exact solo restore with synthetic data.',
    'No game disc was used. These readings exclude Edge and do not measure gameplay.', '');
  return lines.join('\n');
}

if (import.meta.main) {
  const [work, output, version] = process.argv.slice(2);
  const json = async file => JSON.parse(await readFile(file, 'utf8'));
  const lock = await json(new URL('../../server/package-lock.json', import.meta.url));
  assert.equal(lock.version, lock.packages[''].version);
  const results = {};
  for (const layout of layouts) results[layout] = {
    samples: await json(join(work, layout + '.json')),
    profiles: await json(join(work, layout + '-profiles.json')),
  };
  const report = buildReport(results, version, lock.version, process.env.GITHUB_SHA);
  console.log(report);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
  await writeFile(join(output, 'verified-summary.md'), report, { flag: 'wx' });
  const digest = createHash('sha256').update(report).digest('hex');
  await appendFile(process.env.GITHUB_OUTPUT, 'report_sha256=' + digest + '\n');
}
