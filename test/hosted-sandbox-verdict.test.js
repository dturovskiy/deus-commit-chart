'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {sandboxStatusValid, verifySandboxStatus} = require('../ci/browser-smoke');

// Exact relevant fields projected from all four original native D1 captures.
// Original stdout SHA256 fc750b316f6c4cdd14c4fc42f579fae50cb38b4b3509c7aaceadc7868c1ffcba.
// D1 was diagnostic capture, not product acceptance.
const D1 = [
  {"elapsed":71,"url":"chrome://sandbox/","ready":"complete","rows":[["Layer 1 Sandbox","Namespace"],["PID namespaces","Yes"],["Network namespaces","Yes"],["Seccomp-BPF sandbox","Yes"],["Seccomp-BPF sandbox supports TSYNC","Yes"],["Ptrace Protection with Yama LSM (Broker)","Yes"],["Ptrace Protection with Yama LSM (Non-broker)","No"]],"body":"Sandbox Status\nLayer 1 Sandbox\tNamespace\nPID namespaces\tYes\nNetwork namespaces\tYes\nSeccomp-BPF sandbox\tYes\nSeccomp-BPF sandbox supports TSYNC\tYes\nPtrace Protection with Yama LSM (Broker)\tYes\nPtrace Protection with Yama LSM (Non-broker)\tNo\n\nYou are adequately sandboxed."},
  {"elapsed":336,"url":"chrome://sandbox/","ready":"complete","rows":[["Layer 1 Sandbox","Namespace"],["PID namespaces","Yes"],["Network namespaces","Yes"],["Seccomp-BPF sandbox","Yes"],["Seccomp-BPF sandbox supports TSYNC","Yes"],["Ptrace Protection with Yama LSM (Broker)","Yes"],["Ptrace Protection with Yama LSM (Non-broker)","No"]],"body":"Sandbox Status\nLayer 1 Sandbox\tNamespace\nPID namespaces\tYes\nNetwork namespaces\tYes\nSeccomp-BPF sandbox\tYes\nSeccomp-BPF sandbox supports TSYNC\tYes\nPtrace Protection with Yama LSM (Broker)\tYes\nPtrace Protection with Yama LSM (Non-broker)\tNo\n\nYou are adequately sandboxed."},
  {"elapsed":1096,"url":"chrome://sandbox/","ready":"complete","rows":[["Layer 1 Sandbox","Namespace"],["PID namespaces","Yes"],["Network namespaces","Yes"],["Seccomp-BPF sandbox","Yes"],["Seccomp-BPF sandbox supports TSYNC","Yes"],["Ptrace Protection with Yama LSM (Broker)","Yes"],["Ptrace Protection with Yama LSM (Non-broker)","No"]],"body":"Sandbox Status\nLayer 1 Sandbox\tNamespace\nPID namespaces\tYes\nNetwork namespaces\tYes\nSeccomp-BPF sandbox\tYes\nSeccomp-BPF sandbox supports TSYNC\tYes\nPtrace Protection with Yama LSM (Broker)\tYes\nPtrace Protection with Yama LSM (Non-broker)\tNo\n\nYou are adequately sandboxed."},
  {"elapsed":3114,"url":"chrome://sandbox/","ready":"complete","rows":[["Layer 1 Sandbox","Namespace"],["PID namespaces","Yes"],["Network namespaces","Yes"],["Seccomp-BPF sandbox","Yes"],["Seccomp-BPF sandbox supports TSYNC","Yes"],["Ptrace Protection with Yama LSM (Broker)","Yes"],["Ptrace Protection with Yama LSM (Non-broker)","No"]],"body":"Sandbox Status\nLayer 1 Sandbox\tNamespace\nPID namespaces\tYes\nNetwork namespaces\tYes\nSeccomp-BPF sandbox\tYes\nSeccomp-BPF sandbox supports TSYNC\tYes\nPtrace Protection with Yama LSM (Broker)\tYes\nPtrace Protection with Yama LSM (Non-broker)\tNo\n\nYou are adequately sandboxed."}
];
const required = ['Layer 1 Sandbox', 'PID namespaces', 'Network namespaces', 'Seccomp-BPF sandbox'];
const valid = () => structuredClone(D1[0]);

// Execute the production CDP expression against the captured DOM shape.
function browser(sample) {
  return vm.runInNewContext(sample.expression, {
    location: {href: sample.url},
    document: {
      readyState: sample.ready,
      body: {innerText: sample.body},
      querySelectorAll(selector) {
        assert.equal(selector, 'tr');
        return sample.rows.map(row => ({cells: row.map(innerText => ({innerText}))}));
      }
    }
  });
}
function client(samples) {
  let calls = 0;
  return {
    get calls() { return calls; },
    async eval(expression) {
      const sample = samples[Math.min(calls++, samples.length - 1)];
      return browser({...sample, expression});
    }
  };
}

for (const sample of D1) {
  test('hosted verifier accepts exact D1 snapshot at ' + sample.elapsed + ' ms', async () => {
    assert.equal(sandboxStatusValid(sample), true);
    const cdp = client([sample]);
    await verifySandboxStatus(cdp);
    assert.equal(cdp.calls, 1, 'validate one completed capture');
  });
}
for (const label of required) {
  test('hosted verdict rejects missing required row: ' + label, () => {
    const s = valid();
    s.rows = s.rows.filter(row => row[0] !== label);
    assert.equal(sandboxStatusValid(s), false);
  });
  test('hosted verdict rejects duplicate and conflicting row: ' + label, () => {
    const s = valid();
    const row = s.rows.find(r => r[0] === label);
    s.rows.push([...row]);
    assert.equal(sandboxStatusValid(s), false);
    s.rows.at(-1)[1] = 'No';
    assert.equal(sandboxStatusValid(s), false);
  });
  test('hosted verdict rejects negative, unknown or empty value: ' + label, () => {
    const s = valid();
    const row = s.rows.find(r => r[0] === label);
    for (const value of ['No', 'Unknown', '', 'yes']) {
      row[1] = value;
      assert.equal(sandboxStatusValid(s), false);
    }
  });
}

test('hosted verdict rejects legacy fallback, SUID layer, and TSYNC substitution', () => {
  const legacy = valid();
  legacy.rows = [['Namespace Sandbox', 'Yes'], ['SUID Sandbox', 'Yes'], ['Seccomp-BPF sandbox', 'Yes']];
  assert.equal(sandboxStatusValid(legacy), false);
  const suid = valid();
  suid.rows[0][1] = 'SUID';
  assert.equal(sandboxStatusValid(suid), false);
  const tsync = valid();
  tsync.rows = tsync.rows.filter(row => row[0] !== 'Seccomp-BPF sandbox');
  assert.equal(sandboxStatusValid(tsync), false);
});

test('hosted verdict rejects malformed rows and non-string fields', () => {
  for (const s of [null, {}, {rows: null, body: ''}, {rows: [], body: 1}]) {
    assert.equal(sandboxStatusValid(s), false);
  }
  for (const row of [null, {}, ['Layer 1 Sandbox', 1], ['Layer 1 Sandbox', 'Namespace', 'extra']]) {
    const s = valid();
    s.rows[0] = row;
    assert.equal(sandboxStatusValid(s), false);
  }
});

test('hosted verdict requires exactly one unambiguous adequate banner', () => {
  const s = valid();
  const banner = 'You are adequately sandboxed.';
  for (const replacement of ['', 'You are not adequately sandboxed.', 'YOU ARE ADEQUATELY SANDBOXED.',
    banner + '\n' + banner, banner + '\nYou are not adequately sandboxed.']) {
    s.body = D1[0].body.replace(banner, replacement);
    assert.equal(sandboxStatusValid(s), false);
  }
});

test('hosted verifier waits for actual sandbox URL, ready DOM, populated values and verdict', async () => {
  const loading = {...valid(), ready: 'loading'};
  const wrongPage = {...valid(), url: 'chrome://version/'};
  const empty = valid(); empty.rows[0][1] = '';
  const noBanner = valid(); noBanner.body = '';
  const cdp = client([loading, wrongPage, empty, noBanner, valid()]);
  await verifySandboxStatus(cdp);
  assert.equal(cdp.calls, 5);
});

test('hosted verifier rejects complete negative snapshot immediately', async () => {
  const s = valid(); s.rows[0][1] = 'SUID';
  const cdp = client([s, valid()]);
  await assert.rejects(verifySandboxStatus(cdp), /not verified/);
  assert.equal(cdp.calls, 1, 'never retry a complete negative verdict into acceptance');
});

test('hosted verifier fails closed on incomplete snapshot and never falls back to flat body', async () => {
  const s = valid(); s.rows = s.rows.filter(row => row[0] !== 'Network namespaces');
  const cdp = client([s]);
  await assert.rejects(verifySandboxStatus(cdp, 30), /status incomplete/);
  assert.ok(cdp.calls >= 1);
});

test('hosted verifier deadline includes unresolved CDP request', async () => {
  let calls = 0;
  const cdp = {eval() { calls++; return new Promise(() => {}); }};
  await assert.rejects(verifySandboxStatus(cdp, 30), /status incomplete/);
  assert.equal(calls, 1);
});

test('hosted verifier fails closed on CDP evaluation error', async () => {
  const cdp = {async eval() { throw Error('capture rejected'); }};
  await assert.rejects(verifySandboxStatus(cdp, 30), /status incomplete.*capture rejected/);
});
