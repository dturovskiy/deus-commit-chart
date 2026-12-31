'use strict';

// Offline local-Git source adapter. Never contacts GitHub or reads API tokens.
// Commit instants are assigned to UTC days, independent of author/runner TZ.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { utcWindow } = require('./contribution-snapshot');

const GIT_TIMEOUT_MS = 20000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

// A shallow clone can return a successful git log with missing ancestors.
// Refuse to infer zero-activity days from history Git knows is incomplete.
function historyError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function requireCompleteLocalHistory(repoPath, runner, runnerOptions) {
  const unknown = () => historyError('LOCAL_GIT_HISTORY_STATUS_UNKNOWN',
    'Could not determine whether the local Git repository is shallow. Check the repository path and Git availability; no chart was generated.');
  let probe;
  try {
    probe = runner('git', ['-C', repoPath, 'rev-parse', '--is-shallow-repository'], runnerOptions);
  } catch {
    throw unknown();
  }
  if (!probe || probe.error || probe.status !== 0 || probe.signal != null ||
      typeof probe.stdout !== 'string') throw unknown();
  const state = probe.stdout.trim();
  if (state === 'true') {
    throw historyError('LOCAL_GIT_SHALLOW_REPOSITORY',
      'Shallow Git history may omit commits. Use a full clone (actions/checkout fetch-depth: 0) and retry; no chart was generated.');
  }
  if (state !== 'false') throw unknown();
}

function readLocalGitDailyCounts(repo, branch, author = '', asOf = new Date(), options = {}) {
  if (typeof repo !== 'string' || !repo.trim()) throw new Error('Local source requires a repository path');
  if (typeof branch !== 'string' || !branch.trim() || branch.startsWith('-')) {
    throw new Error('Invalid local Git branch/ref');
  }
  if (typeof author !== 'string') throw new Error('Invalid local Git author filter');
  const window = utcWindow(asOf);
  const repoPath = path.resolve(repo);
  const runner = options.spawnSyncImpl || spawnSync;
  const runnerOptions = {
    encoding: 'utf8',
    timeout: options.timeoutMs || GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer || GIT_MAX_BUFFER,
    windowsHide: true
  };
  requireCompleteLocalHistory(repoPath, runner, runnerOptions);
  const args = ['-C', repoPath, 'log', '--format=%aI'];
  if (author) args.push('--author=' + author);
  args.push(branch);
  const result = runner('git', args, runnerOptions);
  if (result.error) throw new Error('Local git log failed: ' + result.error.message);
  if (result.status !== 0) throw new Error((result.stderr || 'Local git log failed').trim());
  if (typeof result.stdout !== 'string') throw new Error('Local git log returned invalid text');

  const counts = new Map();
  let commitsSeen = 0;
  for (const raw of result.stdout.split(/\r?\n/)) {
    const stamp = raw.trim();
    if (!stamp) continue;
    // Git log output format %aI is strict ISO 8601 with a numeric timezone offset.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(stamp)) {
      throw new Error('Invalid Git author timestamp returned by git log');
    }
    const instant = new Date(stamp);
    if (!Number.isFinite(instant.getTime())) {
      throw new Error('Invalid Git author timestamp returned by git log');
    }
    commitsSeen++;
    const date = instant.toISOString().slice(0, 10);
    if (date < window.startDate || date > window.endDate) continue;
    const next = (counts.get(date) || 0) + 1;
    if (!Number.isSafeInteger(next)) throw new Error('Local commit count exceeds safe integer range');
    counts.set(date, next);
  }
  if (!commitsSeen) throw new Error('No commits found for the selected ref/author.');
  return {
    counts, startDate: window.startDate, endDate: window.endDate,
    asOf: new Date(asOf).toISOString(),
    sourceDetails: {
      type: 'local',
      repo: path.basename(path.resolve(repo)),
      branch, author: author || null
    }
  };
}

module.exports = { readLocalGitDailyCounts, GIT_TIMEOUT_MS, GIT_MAX_BUFFER };
