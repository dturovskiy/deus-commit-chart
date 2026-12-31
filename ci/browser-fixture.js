'use strict';
// Deterministic, network-free fixture for the native DC-0026 browser QA.
// Never replace historical or existing QA evidence.
const path = require('node:path');
const assert = require('node:assert/strict');
const { utcWindow } = require('../contribution-snapshot');
const { createAssetBundle, writeBundle } = require('../build-activity-assets');
const { verifyDirectory } = require('../verify-activity-assets');

const asOf = '2026-10-10T12:30:00.000Z';
const w = utcWindow(asOf), counts = new Map();
for (let d = Date.parse(w.startDate); d <= Date.parse(w.endDate); d += 86400000) {
  const date = new Date(d).toISOString().slice(0, 10);
  counts.set(date, date === w.endDate ? 2 : date === '2026-10-09' ? 1 : 0);
}
for (const theme of ['github-compact', 'github-light']) {
  const dest = path.resolve(__dirname, '../.tmp/browser-qa-fixtures', theme);
  const bundle = createAssetBundle({ asOf, counts, startDate: w.startDate, endDate: w.endDate,
    sourceDetails: { type: 'github', username: 'fixture-user' } },
  { theme, title: 'NaN Research & Infinity — QA', layout: 'spacious' });
  writeBundle(dest, bundle.assets);
  const checked = verifyDirectory(dest);
  for (const days of [30, 90, 365]) assert.equal(checked.ranges[String(days)].total, 3);
  console.log('BROWSER_FIXTURE:', theme, bundle.manifest.snapshotId, dest);
}
