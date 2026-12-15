import test from 'node:test';
import assert from 'node:assert/strict';
import {pushRun, assessRun, checkAfterMerge} from '../scripts/check-main-after-merge.mjs';

const merge = 'a'.repeat(40), later = 'b'.repeat(40);
const run = (patch = {}) => ({id: 10, path: '.github/workflows/ci.yml', event: 'push', head_sha: merge, head_branch: 'main',
  repository: {full_name: 'YusukeIt0/dot-link'}, status: 'completed', conclusion: 'success', run_attempt: 1,
  html_url: 'https://example.test/run/10', ...patch});
const jobs = (test = 'success') => [{name: 'workflow-lint', conclusion: 'success', html_url: 'u1'}, {name: 'test', conclusion: test, html_url: 'u2'}];
const pr = {merged: true, base: {ref: 'main'}, merge_commit_sha: merge};

function fakeApi(routes) {
  const calls = [];
  const api = path => {
    calls.push(path);
    const key = Object.keys(routes).find(prefix => path.startsWith(prefix));
    if (!key) throw new Error(`unexpected ${path}`);
    const value = routes[key];
    return typeof value === 'function' ? value(path) : value;
  };
  return {api, calls};
}
const options = api => ({api, sleep: async () => {}, now: (() => { let t = 0; return () => (t += 1000); })(), timeoutMs: 5000});

test('only the newest push run of the CI workflow on main for the exact commit counts (#643)', () => {
  const runs = [run({id: 3}), run({id: 4, event: 'pull_request'}), run({id: 5, path: '.github/workflows/pages.yml'}),
    run({id: 6, head_sha: later}), run({id: 7, head_branch: 'feature'}), run({id: 8, repository: {full_name: 'fork/dot-link'}}), run({id: 2})];
  assert.equal(pushRun(runs, merge).id, 3);
  assert.equal(pushRun([], merge), undefined);
});

test('a pass needs a successful run with the required jobs; failures and earlier attempts are reported (#643)', () => {
  assert.equal(assessRun(run(), jobs()).state, 'passed');
  assert.equal(assessRun(run({status: 'in_progress', conclusion: null}), []).state, 'pending');
  const failed = assessRun(run({conclusion: 'failure'}), jobs('failure'));
  assert.equal(failed.state, 'failed');
  assert.ok(failed.lines.some(line => line === 'Failed job: test (failure) u2'));
  assert.equal(assessRun(run(), [jobs()[0]]).state, 'failed', 'a missing required job is not a pass');
  const retried = assessRun(run({run_attempt: 2}), jobs(), [{run_attempt: 1, conclusion: 'failure'}]);
  assert.equal(retried.state, 'passed');
  assert.match(retried.lines[0], /^Attempt 1 ended failure; a later attempt replaced it/);
  assert.equal(assessRun(run({conclusion: 'cancelled'}), []).state, 'cancelled');
});

test('the check waits for the run, then reports it with earlier attempts (#643)', async () => {
  let polls = 0;
  const {api, calls} = fakeApi({
    'pulls/7': pr,
    'actions/runs?': () => ({workflow_runs: ++polls < 3 ? [] : polls < 4 ? [run({status: 'in_progress', conclusion: null})] : [run({run_attempt: 2})]}),
    'actions/runs/10/jobs': {jobs: jobs()},
    'actions/runs/10/attempts/1': {run_attempt: 1, conclusion: 'failure'},
  });
  const result = await checkAfterMerge(7, {...options(api), timeoutMs: 60_000});
  assert.equal(result.state, 'passed');
  assert.equal(result.commit, merge);
  assert.match(result.lines[0], /Attempt 1 ended failure/);
  assert.equal(calls.filter(path => path.startsWith('actions/runs?')).length, 4);
});

test('a failed run, an unmerged PR and a run that never finishes are not passes (#643)', async () => {
  const failed = fakeApi({'pulls/7': pr, 'actions/runs?': {workflow_runs: [run({conclusion: 'failure'})]}, 'actions/runs/10/jobs': {jobs: jobs('failure')}});
  assert.equal((await checkAfterMerge(7, options(failed.api))).state, 'failed');
  const open = fakeApi({'pulls/7': {...pr, merged: false}});
  await assert.rejects(checkAfterMerge(7, options(open.api)), /merged into main/);
  const other = fakeApi({'pulls/7': {...pr, base: {ref: 'release'}}});
  await assert.rejects(checkAfterMerge(7, options(other.api)), /merged into main/);
  const stuck = fakeApi({'pulls/7': pr, 'actions/runs?': {workflow_runs: [run({status: 'queued', conclusion: null})]}});
  const timeout = await checkAfterMerge(7, options(stuck.api));
  assert.equal(timeout.state, 'timeout');
  assert.match(timeout.lines.at(-1), /still queued/);
  const missing = fakeApi({'pulls/7': pr, 'actions/runs?': {workflow_runs: []}});
  assert.match((await checkAfterMerge(7, options(missing.api))).lines.at(-1), /No push Tests run found/);
});

test('a run cancelled by a newer push follows main only when main contains the merge (#643)', async () => {
  const followed = fakeApi({
    'pulls/7': pr,
    [`actions/runs?head_sha=${merge}`]: {workflow_runs: [run({conclusion: 'cancelled'})]},
    'actions/runs/10/jobs': {jobs: []},
    [`actions/runs?head_sha=${later}`]: {workflow_runs: [run({id: 11, head_sha: later, html_url: 'https://example.test/run/11'})]},
    'actions/runs/11/jobs': {jobs: jobs()},
    'commits/main': {sha: later},
    [`compare/${merge}...${later}`]: {status: 'ahead'},
  });
  const result = await checkAfterMerge(7, options(followed.api));
  assert.equal(result.state, 'passed');
  assert.equal(result.commit, later);
  assert.ok(result.lines.some(line => line.includes(`Main moved to ${later}, which contains ${merge}`)));
  const diverged = fakeApi({
    'pulls/7': pr,
    'actions/runs?': {workflow_runs: [run({conclusion: 'cancelled'})]},
    'actions/runs/10/jobs': {jobs: []},
    'commits/main': {sha: later},
    [`compare/${merge}...${later}`]: {status: 'diverged'},
  });
  const stale = await checkAfterMerge(7, options(diverged.api));
  assert.equal(stale.state, 'failed');
  assert.match(stale.lines.at(-1), /No newer main run contains this merge/);
});
