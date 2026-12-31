'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { readLocalGitDailyCounts, GIT_TIMEOUT_MS, GIT_MAX_BUFFER } = require('../local-git-source');
const { verifyDirectory } = require('../verify-activity-assets');

const ROOT = path.resolve(__dirname, '..');
const UNKNOWN = 'LOCAL_GIT_HISTORY_STATUS_UNKNOWN';
const SHALLOW = 'LOCAL_GIT_SHALLOW_REPOSITORY';
const asOf = '2026-10-10T12:00:00Z';

function run(exe, args, opts = {}) {
  return spawnSync(exe, args, { encoding: 'utf8', timeout: 30000, ...opts });
}
function must(result) {
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout.trim();
}
function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-shallow-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const full = path.join(parent, 'full repo');
  must(run('git', ['init', '-b', 'main', full]));
  const now = new Date();
  for (const [i, name] of [[3, 'Alice'], [2, 'Bob'], [1, 'Alice']]) {
    const date = new Date(now.getTime() - i * 86400000).toISOString();
    must(run('git', ['-C', full, '-c', 'user.name=' + name, '-c',
      'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture ' + i], {
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
    }));
  }
  must(run('git', ['-C', full, 'branch', 'report']));
  const clones = [1, 2].map(depth => {
    const dest = path.join(parent, 'depth ' + depth);
    must(run('git', ['clone', '--depth', String(depth), pathToFileURL(full).href, dest]));
    assert.equal(must(run('git', ['-C', dest, 'rev-parse', '--is-shallow-repository'])), 'true');
    assert.equal(must(run('git', ['-C', dest, 'rev-parse', 'HEAD'])),
      must(run('git', ['-C', full, 'rev-parse', 'HEAD'])));
    assert.equal(must(run('git', ['-C', dest, 'rev-list', '--count', 'HEAD'])), String(depth));
    return dest;
  });
  return { parent, full, clones, now };
}
function total(source) {
  return [...source.counts.values()].reduce((sum, value) => sum + value, 0);
}

test('local history guard: full history and non-default ref/author retain exact totals', t => {
  const f = fixture(t);
  const all = readLocalGitDailyCounts(f.full, 'main', '', f.now);
  const filtered = readLocalGitDailyCounts(f.full, 'report', 'Alice', f.now);
  assert.equal(total(all), 3);
  assert.equal(total(filtered), 2);
  assert.throws(() => readLocalGitDailyCounts(f.full, 'report', 'NoSuchAuthor', f.now), /No commits found/);
  const dest = path.join(f.parent, 'full output');
  must(run(process.execPath, [path.join(ROOT, 'build-activity-assets.js'), '--source', 'local',
    '--repo', f.full, '--branch', 'report', '--author', 'Alice', '--out-dir', dest]));
  const verified = verifyDirectory(dest);
  for (const n of [30, 90, 365]) assert.equal(verified.ranges[n].total, 2);
});

test('local history guard: genuine depth 1 and depth 2 clones fail before calculation', t => {
  const f = fixture(t);
  for (const clone of f.clones) {
    assert.throws(() => readLocalGitDailyCounts(clone, 'main', '', f.now),
      { code: SHALLOW, message: /fetch-depth: 0/ });
  }
});

test('local history guard: shallow CLI and batch builder leave no output', t => {
  const f = fixture(t);
  const [shallow] = f.clones;
  const html = path.join(f.parent, 'chart.html');
  const dir = path.join(f.parent, 'batch');
  for (const [script, args, output] of [
    ['generate-commit-chart.js', ['--out', html], html],
    ['build-activity-assets.js', ['--out-dir', dir], dir]
  ]) {
    const result = run(process.execPath, [path.join(ROOT, script), '--source', 'local',
      '--repo', shallow, '--branch', 'main', ...args]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /LOCAL_GIT_SHALLOW_REPOSITORY/);
    assert.match(result.stderr, /fetch-depth: 0/);
    assert.equal(fs.existsSync(output), false);
  }
});

test('local history guard: non-repository produces separate controlled error', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-no-git-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  assert.throws(() => readLocalGitDailyCounts(parent, 'main', '', asOf), { code: UNKNOWN });
  const dir = path.join(parent, 'batch');
  const result = run(process.execPath, [path.join(ROOT, 'build-activity-assets.js'),
    '--source', 'local', '--repo', parent, '--out-dir', dir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LOCAL_GIT_HISTORY_STATUS_UNKNOWN/);
  assert.doesNotMatch(result.stderr, /LOCAL_GIT_SHALLOW_REPOSITORY/);
  assert.equal(fs.existsSync(dir), false);
});

const logText = '2026-10-09T12:00:00Z\n';
const cases = [
  ['nonzero status', () => ({ status: 128, stdout: 'false\n', stderr: 'bad repo' })],
  ['missing Git', () => ({ status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })],
  ['timeout', () => ({ status: null, error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }) })],
  ['signal', () => ({ status: null, signal: 'SIGTERM' })],
  ['signal despite zero status', () => ({ status: 0, signal: 'SIGTERM', stdout: 'false\n' })],
  ['empty output', () => ({ status: 0, stdout: '' })],
  ['non-string output', () => ({ status: 0, stdout: Buffer.from('false\n') })],
  ['unexpected output', () => ({ status: 0, stdout: '--is-shallow-repository\n' })],
  ['contradictory output', () => ({ status: 0, stdout: 'false\ntrue\n' })],
  ['missing result', () => undefined],
  ['thrown spawn failure', () => { throw new Error('spawn failure'); }]
];
for (const [label, probe] of cases) {
  test('local history guard: unknown state fails closed (' + label + ')', () => {
    const calls = [];
    assert.throws(() => readLocalGitDailyCounts('/tmp/fixture', 'main', '', asOf, {
      spawnSyncImpl(binary, args, opts) {
        calls.push({ binary, args, opts });
        return args[2] === 'rev-parse' ? probe() : { status: 0, stdout: logText };
      }
    }), { code: UNKNOWN });
    assert.equal(calls.length, 1, 'git log must not start when history state is unknown');
    assert.deepEqual(calls[0].args.slice(2), ['rev-parse', '--is-shallow-repository']);
    assert.equal(calls[0].opts.timeout, GIT_TIMEOUT_MS);
    assert.equal(calls[0].opts.maxBuffer, GIT_MAX_BUFFER);
  });
}

test('local history guard: true status never starts git log', () => {
  const calls = [];
  assert.throws(() => readLocalGitDailyCounts('/tmp/fixture', 'main', '', asOf, {
    spawnSyncImpl(_binary, args) {
      calls.push(args);
      return args[2] === 'rev-parse' ? { status: 0, stdout: 'true\n' } : { status: 0, stdout: logText };
    }
  }), { code: SHALLOW });
  assert.equal(calls.length, 1);
});
