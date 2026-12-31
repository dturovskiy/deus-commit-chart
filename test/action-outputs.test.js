'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { verifyDirectory } = require('../verify-activity-assets');
const ROOT = path.resolve(__dirname, '..');
const DAY = 86400000;
const TOKEN = ['FIXTURE', 'ONLY', 'NOT', 'A', 'REAL', 'TOKEN'].join('_');

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 30000, ...options });
}
function must(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
}
function actionBody() {
  const action = fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8');
  const lines = action.split('\n');
  const generate = lines.indexOf('      id: generate');
  const start = lines.indexOf('      run: |', generate);
  assert.ok(generate >= 0 && start > generate);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line && !line.startsWith('        ')) break;
    body.push(line.slice(8));
  }
  return body.join('\n');
}
function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-action-output-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // A workspace containing spaces catches quoting regressions in the shell.
  const workspace = path.join(parent, 'workspace with spaces');
  fs.mkdirSync(workspace);
  const output = path.join(parent, 'github-output');
  fs.writeFileSync(output, '');
  return { parent, workspace, output };
}
function invoke(f, overrides = {}) {
  const env = {
    ...process.env, GITHUB_ACTION_PATH: ROOT, GITHUB_WORKSPACE: f.workspace,
    GITHUB_OUTPUT: f.output, GITHUB_REPOSITORY_OWNER: 'fixture-user',
    GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '12345',
    INPUT_SOURCE: 'local', INPUT_USERNAME: '', INPUT_TOKEN: '', INPUT_REPO: 'fixture',
    INPUT_BRANCH: 'main', INPUT_AUTHOR: '', INPUT_DEFAULT_DAYS: '30',
    INPUT_RANGES: '30,90,365', INPUT_THEME: 'github-compact', INPUT_LAYOUT: 'spacious',
    INPUT_WIDTH: '', INPUT_HEIGHT: '', INPUT_HIDE_BORDER: 'true',
    INPUT_OUTPUT_DIR: 'nested/chart assets', INPUT_TITLE: 'NaN Research & Infinity — QA',
    NODE_OPTIONS: '', ...overrides
  };
  return run('bash', ['-c', actionBody()], { cwd: f.workspace, env });
}
function verifyOutputs(f, t) {
  const directory = path.join(f.workspace, 'nested/chart assets');
  const html = path.join(directory, 'index.html');
  assert.equal(fs.readFileSync(f.output, 'utf8'),
    'output-dir=' + directory + '\nindex-html=' + html + '\n');
  assert.ok(fs.statSync(directory).isDirectory());
  assert.ok(fs.statSync(html).isFile());
  const manifest = verifyDirectory(directory);
  must(run('python3', [path.join(ROOT, 'ci/validate-svg.py'), directory]));
  t.diagnostic('GITHUB_OUTPUT: output-dir=' + directory);
  t.diagnostic('GITHUB_OUTPUT: index-html=' + html);
  return { directory, manifest };
}

test('composite local source writes both exact absolute GITHUB_OUTPUT values', t => {
  const f = fixture(t);
  const repo = path.join(f.workspace, 'fixture');
  fs.mkdirSync(repo);
  must(run('git', ['init', '-b', 'main'], { cwd: repo }));
  const time = new Date(Date.now() - DAY).toISOString();
  must(run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '-m', 'fixture'], { cwd: repo, env: {
      ...process.env, GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time } }));
  must(invoke(f));
  const { manifest } = verifyOutputs(f, t);
  assert.equal(manifest.source, 'local');
  for (const n of [30, 90, 365]) assert.equal(manifest.ranges[n].total, 1);
});

function installControlledFetch(f) {
  const preload = path.join(f.parent, 'controlled-fetch.cjs');
  const count = path.join(f.parent, 'fetch-count');
  fs.writeFileSync(preload, `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://api.github.com/graphql');
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer ' + process.env.INPUT_TOKEN);
      const {query, variables} = JSON.parse(options.body);
      assert.equal(variables.login, 'fixture-user');
      assert.doesNotMatch(query, /restrictedContributionsCount|hasAnyRestrictedContributions|totalCommitContributions/);
      fs.appendFileSync(process.env.DCC_FETCH_COUNT, '1\\n');
      const day = 86400000, start = Date.parse(variables.from) + day;
      assert.equal(Date.parse(variables.to), start + 366 * day);
      const days = Array.from({length:365}, (_, i) => ({
        date:new Date(start+i*day).toISOString().slice(0,10), contributionCount:i%5
      }));
      const primary = days.slice(1).filter((_, i) => process.env.DCC_GRAPHQL_MISSING !== '1' || i !== 180);
      return {ok:true,status:200,json:async()=>({data:{user:{
        contributionsCollection:{contributionCalendar:{weeks:[{contributionDays:primary}]},
          restrictedContributionsCount:987654321},
        edge:{contributionCalendar:{weeks:[{contributionDays:days.slice(0,17)}]}}
      }}})};
    };
  `);
  return { count, env: { INPUT_SOURCE: 'github', INPUT_TOKEN: TOKEN,
    INPUT_THEME: 'github-light', NODE_OPTIONS: '--require=' + preload, DCC_FETCH_COUNT: count } };
}
test('composite controlled GraphQL: one request, 365 exact daily values, both outputs and privacy', t => {
  const f = fixture(t);
  const { count, env } = installControlledFetch(f);
  must(invoke(f, env));
  assert.equal(fs.readFileSync(count, 'utf8'), '1\n');
  const { directory, manifest } = verifyOutputs(f, t);
  assert.equal(manifest.source, 'github');
  assert.equal(manifest.username, 'fixture-user');
  const html = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');
  const data = JSON.parse(html.match(/<script id="chart-data" type="application\/json">([\s\S]*?)<\/script>/)[1]).data;
  assert.equal(data.length, 365);
  const first = Date.parse(manifest.rangeStart + 'T00:00:00Z');
  for (let i=0;i<365;i++) {
    assert.equal(data[i].date, new Date(first+i*DAY).toISOString().slice(0,10));
    assert.equal(data[i].commits, i%5);
  }
  for (const [n,total] of [[30,60],[90,180],[365,730]]) assert.equal(manifest.ranges[n].total,total);
  for (const name of fs.readdirSync(directory)) {
    const value = fs.readFileSync(path.join(directory,name),'utf8');
    assert.ok(!value.includes(TOKEN));
    assert.doesNotMatch(value, /restrictedContributionsCount|987654321/);
  }
  t.diagnostic('Controlled GraphQL: 365 days; totals 60/180/730; one request; no private fields');
});
test('composite incomplete GraphQL fails without writing either GITHUB_OUTPUT value', t => {
  const f = fixture(t);
  const { count, env } = installControlledFetch(f);
  const result = invoke(f, { ...env, DCC_GRAPHQL_MISSING: '1' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Incomplete GitHub calendar/);
  assert.equal(fs.readFileSync(count, 'utf8'), '1\n');
  assert.equal(fs.readFileSync(f.output, 'utf8'), '');
  assert.equal(fs.existsSync(path.join(f.workspace,'nested/chart assets')),false);
});

function shallowWorkspace(f) {
  const original = path.join(f.parent, 'original repo');
  must(run('git', ['init', '-b', 'main', original]));
  for (const day of [2, 1]) {
    const time = new Date(Date.now() - day * DAY).toISOString();
    must(run('git', ['-C', original, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--allow-empty', '-m', 'fixture ' + day], {
      env: { ...process.env, GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time }
    }));
  }
  must(run('git', ['clone', '--depth', '1', pathToFileURL(original).href, f.workspace]));
  const probe = run('git', ['-C', f.workspace, 'rev-parse', '--is-shallow-repository']);
  must(probe);
  assert.equal(probe.stdout.trim(), 'true');
}

test('composite shallow local source fails before assets or either output', t => {
  const f = fixture(t);
  shallowWorkspace(f);
  const result = invoke(f, { INPUT_REPO: '.' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /LOCAL_GIT_SHALLOW_REPOSITORY/);
  assert.equal(fs.readFileSync(f.output, 'utf8'), '');
  assert.equal(fs.existsSync(path.join(f.workspace, 'nested/chart assets')), false);
});

test('composite unknown local history status fails before assets or either output', t => {
  const f = fixture(t);
  const result = invoke(f, { INPUT_REPO: 'missing-repo' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LOCAL_GIT_HISTORY_STATUS_UNKNOWN/);
  assert.equal(fs.readFileSync(f.output, 'utf8'), '');
  assert.equal(fs.existsSync(path.join(f.workspace, 'nested/chart assets')), false);
});

test('composite GraphQL succeeds in a shallow checkout with exact outputs', t => {
  const f = fixture(t);
  shallowWorkspace(f);
  const { count, env } = installControlledFetch(f);
  must(invoke(f, { ...env, INPUT_REPO: '.' }));
  assert.equal(fs.readFileSync(count, 'utf8'), '1\n');
  const { manifest } = verifyOutputs(f, t);
  assert.equal(manifest.source, 'github');
  for (const [n,total] of [[30,60],[90,180],[365,730]]) assert.equal(manifest.ranges[n].total,total);
});
