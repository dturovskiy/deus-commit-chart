'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('both browser transports share one scenario and require sandbox evidence', () => {
  const ci = read('ci/browser-smoke.js');
  const native = read('ci/browser-smoke-deus.py');
  for (const transport of [ci, native]) {
    assert.match(transport, /browser-scenario\.js/);
    assert.doesNotMatch(transport, /--no-sandbox|--disable-setuid-sandbox/);
    assert.match(transport, /chrome:\/\/sandbox/);
    assert.match(transport, /Seccomp-BPF sandbox/);
  }
  assert.match(native, /chromium_sandbox=True/);
  assert.match(native, /require_native_context\(\)/);
  assert.match(native, /CHROME_SHA/);
  const workflow = read('.github/workflows/smoke.yml');
  assert.match(workflow, /browser-smoke\.js .* github-compact/);
  assert.match(workflow, /browser-smoke\.js .* github-light/);
});

test('shared scenario fails closed for wrong fixture theme and unknown phase', () => {
  const source = read('ci/browser-scenario.js');
  const scenario = vm.runInNewContext(source, {
    document: {querySelector: () => ({textContent: '{"theme":{"background":"#ffffff"}}'})}
  });
  assert.throws(() => scenario('desktop', 'github-compact'), /Wrong fixture theme/);
  assert.throws(() => scenario('desktop', 'unknown'), /Unknown expected theme/);
  assert.throws(() => scenario('unknown', 'github-light'), /Unknown phase/);
});
