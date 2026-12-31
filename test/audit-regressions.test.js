'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { utcWindow } = require('../contribution-snapshot');
const { createAssetBundle, writeBundle } = require('../build-activity-assets');
const { verifyDirectory } = require('../verify-activity-assets');

function fixture(type = 'github') {
  const asOf = '2026-10-10T12:30:00.000Z';
  const w = utcWindow(asOf);
  const counts = new Map();
  for (let t = Date.parse(w.startDate); t <= Date.parse(w.endDate); t += 86400000) {
    counts.set(new Date(t).toISOString().slice(0, 10), t === Date.parse(w.endDate) ? 3 : 0);
  }
  return { counts, asOf, startDate: w.startDate, endDate: w.endDate,
    sourceDetails: type === 'github' ? { type, username: 'audit-fixture' } :
      { type, repo: 'fixture', branch: 'main', author: null } };
}

function withBundle(fn, options = {}, type = 'github') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-audit-'));
  const dir = path.join(root, 'dist');
  try {
    writeBundle(dir, createAssetBundle(fixture(type), options).assets);
    return fn(dir);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function mutateManifest(dir, mutate) {
  const p = path.join(dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  mutate(m);
  fs.writeFileSync(p, JSON.stringify(m));
}
function mutateSvg(dir, mutate) {
  const name = 'activity-30d.svg';
  const p = path.join(dir, name);
  const previous = fs.readFileSync(p, 'utf8');
  const svg = mutate(previous);
  assert.notEqual(svg, previous);
  fs.writeFileSync(p, svg);
  // Rehash deliberately: a checksum alone does not establish semantic validity.
  mutateManifest(dir, m => {
    m.assets[name] = { bytes: Buffer.byteLength(svg), sha256: createHash('sha256').update(svg).digest('hex') };
  });
}
const manifestCases = [
  ['empty ranges', m => { m.ranges = {}; }],
  ['missing range for an existing SVG', m => { delete m.ranges['90']; }],
  ['wrong source', m => { m.source = 'local'; }],
  ['wrong username', m => { m.username = 'different-user'; }],
  ['wrong partial-day flag', m => { m.currentDayPartial = false; }],
  ['missing required sourceCommit', m => { delete m.sourceCommit; }],
  ['invalid sourceCommit type', m => { m.sourceCommit = 42; }],
  ['invalid workflowRun type', m => { m.workflowRun = {}; }],
  ['missing required range key', m => { delete m.ranges['30'].total; }],
  ['wrong range end date', m => { m.ranges['30'].endDate = '2026-10-09'; }]
];
for (const [label, change] of manifestCases) {
  test('P1-02 rejects manifest: ' + label, () => withBundle(dir => {
    mutateManifest(dir, change);
    assert.throws(() => verifyDirectory(dir));
  }));
}
test('P1-02 accepts local/ GitHub and legitimate subset bundle', () => {
  for (const type of ['github', 'local']) {
    withBundle(dir => assert.deepEqual(Object.keys(verifyDirectory(dir).ranges), ['90']),
      { ranges: [90] }, type);
  }
});
test('P1-03 rejects XML-invalid title before writing a bundle', () => {
  for (const title of ['Bad\u0001chart', 'Bad\u0000chart', 'Bad\ud800chart', 'Bad\ufffechart']) {
    assert.throws(() => createAssetBundle(fixture(), { title }));
  }
});
const svgCases = [
  ['control character', s => s.replace('</title>', '\u0001</title>')],
  ['unbalanced tags', s => s.replace('</title>', '</desc>')],
  ['bare ampersand', s => s.replace('</title>', ' A & B</title>')],
  ['duplicate attribute', s => s.replace('role="img"', 'role="img" role="img"')],
  ['unquoted attribute', s => s.replace('role="img"', 'role=img')],
  ['nonfinite geometry', s => s.replace('width="1120"', 'width="1e999"')],
  ['nonfinite path', s => s.replace(/d="M [0-9.-]+/, 'd="M 1e999')],
  ['invalid geometry token', s => s.replace('width="1120"', 'width="not-a-number"')],
  ['unexpected active attribute', s => s.replace('role="img"', 'role="img" onload="void(0)"')]
];
for (const [label, change] of svgCases) {
  test('P1-03 rejects rehashed SVG: ' + label, () => withBundle(dir => {
    mutateSvg(dir, change);
    assert.throws(() => verifyDirectory(dir));
  }));
}
test('P2-06 accepts legitimate NaN/Infinity title and Unicode text in both themes', () => {
  const title = 'NaN Research & Infinity < "quotes" > — 🐈';
  for (const theme of ['github-compact', 'github-light']) {
    withBundle(dir => {
      verifyDirectory(dir);
      const result = spawnSync('python3', [path.join(__dirname, '../ci/validate-svg.py'), dir],
        { encoding: 'utf8', timeout: 10000 });
      assert.equal(result.status, 0, result.stderr);
      const svg = fs.readFileSync(path.join(dir, 'activity-30d.svg'), 'utf8');
      assert.match(svg, /NaN Research &amp; Infinity/);
    }, { title, theme });
  }
});
