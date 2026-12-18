import test from 'node:test';
import assert from 'node:assert/strict';
import {ciRepository, ciPath, ciHeadReceipt, ciTarget, collectCI, assertCI, selectCI} from '../scripts/ci-evidence.mjs';
import {assertReady, fingerprintPR} from '../scripts/check-review-before-merge.mjs';
import {policy} from '../scripts/review-evidence.mjs';

const head = 'b'.repeat(40), base = 'a'.repeat(40);
const pr = {number: 7, state: 'open', draft: false, mergeable: true, mergeable_state: 'clean',
  head: {sha: head, ref: 'work', repo: {id: 5, full_name: 'author/dot-link', fork: true}},
  base: {sha: base, ref: 'main', repo: {id: 6, full_name: ciRepository}}};
const target = ciTarget(pr);
const comparison = {status: 'ahead', merge_base_commit: {sha: base}};
function sample() {
  const run = {id: 12, run_attempt: 2, event: 'pull_request', path: ciPath, display_title: ciHeadReceipt(target),
    repository: pr.base.repo, head_repository: pr.head.repo, head_sha: head, head_branch: 'work',
    pull_requests: [], workflow_id: 40, check_suite_id: 41, status: 'completed', conclusion: 'success'};
  const jobs = ['workflow-lint', 'test'].map((name, i) => ({id: 20+i, name, run_id: 12, run_attempt: 2,
    head_sha: head, status: 'completed', conclusion: 'success'}));
  const contexts = {pageInfo: {hasNextPage: false}, nodes: jobs.map(j => ({
    name: j.name, databaseId: j.id, status: 'COMPLETED', conclusion: 'SUCCESS',
    checkSuite: {databaseId: 41, workflowRun: {databaseId: 12}},
  }))};
  const fork = {number: 7, baseRefOid: base, baseRefName: 'main', headRefName: 'work', headRefOid: head,
    headRepository: {databaseId: 5, nameWithOwner: pr.head.repo.full_name},
    commits: {nodes: [{commit: {oid: head, statusCheckRollup: {contexts}}}]}};
  const proof = {checks: {databaseId: 6, pullRequest: fork}, workflow: {id: 40, state: 'active', path: ciPath},
    delta: {source: base, target: head, complete: true, files: [{filename: 'server/g2-availability.ts'}]}};
  return structuredClone({run, jobs, proof, contexts, fork});
}
const validate = x => assertCI(target, x.run, x.jobs, comparison, x.proof);
test('an empty fork association requires exact and complete PR, workflow, suite and attempt evidence', () => {
  validate(sample());
  for (const mutate of [
    x => delete x.proof, x => delete x.run.pull_requests, x => x.run.pull_requests.push({number: 8}),
    x => x.run.display_title = ciHeadReceipt({...target, base: head}),
    x => x.run.display_title = ciHeadReceipt({...target, number: 9}),
    x => x.run.head_repository.id++, x => x.run.workflow_id++, x => x.run.repository.id++,
    x => x.run.check_suite_id++, x => x.run.run_attempt++, x => x.fork.number++,
    x => x.fork.headRefOid = base, x => x.fork.baseRefOid = head, x => x.fork.headRefName = 'other',
    x => x.fork.headRepository.databaseId++, x => x.fork.commits.nodes[0].commit.oid = base,
    x => x.proof.workflow.state = 'disabled_manually', x => x.proof.delta.complete = false,
    x => x.proof.delta.files.push({filename: ciPath}), x => x.proof.delta.files.push({filename: 'scripts/ci-plan.mjs'}),
    x => x.contexts.pageInfo.hasNextPage = true, x => x.contexts.nodes.pop(),
    x => x.contexts.nodes[0].checkSuite.workflowRun.databaseId++, x => x.contexts.nodes[0].databaseId++,
    x => x.contexts.nodes[0].name = 'unknown', x => x.contexts.nodes[1].conclusion = 'FAILURE',
    x => x.jobs[0].run_id++, x => x.jobs[0].head_sha = base, x => x.jobs[0].run_attempt--,
    x => x.jobs[0].conclusion = 'skipped',
  ]) {
    const x = sample(); mutate(x); assert.throws(() => validate(x), /fork PR association|Required PR CI/, String(mutate));
  }
});

test('inconsistent fork runs and incomplete data cannot revive an older green run', () => {
  const {run, jobs, proof} = sample();
  const newer = {...run, id: 13, display_title: ciHeadReceipt({...target, number: 8})};
  assert.equal(selectCI([newer, run], target), newer);
  const collect = (fresh, read) => collectCI(pr, pr.base, path => {
    if (path === 'actions/runs/12') return fresh;
    if (path === 'actions/workflows/ci.yml') return proof.workflow;
    if (path.startsWith('git/commits/')) return {sha: path.split('/').at(-1), tree: {sha: 'd'.repeat(40)}};
    if (path.startsWith('compare/')) return comparison;
    assert.match(path, /^actions\/workflows\/ci.yml\/runs/);
    return {workflow_runs: [run]};
  }, path => {
    assert.match(path, /\/12\/attempts\/2\/jobs/);
    return [{jobs}];
  }, read);
  const c = collect(run, number => {assert.equal(number, pr.number); return proof.checks;});
  assert.equal(c.status, 'ready');
  assert.throws(() => collect({...run, run_attempt: 3}, () => proof.checks), /CI changed/);
  assert.throws(() => collect({...run, pull_requests: [{number: 7, head: {sha: head}}]}, () => proof.checks), /CI changed/);
  assert.throws(() => collect(run, () => {throw Error('unavailable');}), /unavailable/);
});

test('the final maintainer gate requires both owner approval and verified fork CI', () => {
  const {run: ciRun, jobs: ciJobs, proof: ciProof} = sample();
  const input = {pr, main: base, comments: [], reviews: [], checks: [{bucket: 'pass'}], ciRun, ciJobs, ciProof, ciComparison: comparison,
    run: {id: 15, run_attempt: 1, path: '.github/workflows/claude-review.yml', repository: pr.base.repo,
      status: 'completed', conclusion: 'success'},
    jobs: ['intake', 'review', 'report'].map(name => ({name, status: 'completed', conclusion: 'success'})),
    receipt: {head, main: base, fingerprint: fingerprintPR(pr, base, []), runId: '15', intakeAttempt: 1}};
  assert.throws(() => assertReady(input), /owner must approve/);
  const approval = {id: 21, user: {...policy.trustedMaintainers[0], type: 'User'}, state: 'APPROVED',
    submitted_at: '2026-12-01T00:00:00Z', commit_id: head, pull_request_url: 'https://api.github.com/repos/' + ciRepository + '/pulls/7'};
  input.reviews = [approval];
  assert.equal(assertReady(input), head);
  assert.throws(() => assertReady({...input, ciProof: undefined}), /fork PR association/);
  assert.throws(() => assertReady({...input, reviews: [{...approval, commit_id: base}]}), /owner must approve/);
});
