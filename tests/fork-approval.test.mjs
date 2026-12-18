import test from 'node:test';
import assert from 'node:assert/strict';
import {assertForkApproval} from '../scripts/fork-approval.mjs';
import {ciRepository} from '../scripts/ci-evidence.mjs';
import {policy} from '../scripts/review-evidence.mjs';

const head = 'b'.repeat(40);
const pr = {number: 7, head: {sha: head, repo: {full_name: 'contributor/dot-link'}}};
const user = {...policy.trustedMaintainers[0], type: 'User'};
const approval = {
  id: 1, user, state: 'APPROVED', commit_id: head,
  submitted_at: '2026-01-01T00:00:00Z', pull_request_url: `https://api.github.com/repos/${ciRepository}/pulls/7`,
};
const later = state => ({...approval, id: 2, state, submitted_at: '2026-01-01T00:01:00Z'});

test('only same-repository PRs skip the extra GitHub approval', () => {
  assert.doesNotThrow(() => assertForkApproval({head: {repo: {full_name: ciRepository}}}));
  for (const repo of [null, {}, {full_name: ''}, {full_name: 'unknown'}]) {
    assert.throws(() => assertForkApproval({...pr, head: {sha: head, repo}}, [approval]));
  }
  for (const reviews of [undefined, [], [null], [later('COMMENTED')], [later('PENDING')]]) {
    assert.throws(() => assertForkApproval(pr, reviews));
  }
});

test('approval must be from a configured human maintainer for this exact PR and head', () => {
  assert.doesNotThrow(() => assertForkApproval(pr, [approval]));
  for (const change of [
    {user: {...user, type: 'Bot'}}, {user: {...user, login: 'other'}}, {user: {...user, id: user.id + 1}},
    {user: null}, {id: undefined}, {commit_id: undefined}, {commit_id: 'a'.repeat(40)},
    {pull_request_url: approval.pull_request_url + '0'}, {submitted_at: null}, {state: 'DISMISSED'},
  ]) assert.throws(() => assertForkApproval(pr, [{...approval, ...change}]));
  assert.throws(() => assertForkApproval({...pr, head: {...pr.head, sha: 'c'.repeat(40)}}, [approval]));
});

test('newer decisions cannot revive an earlier approval, even across pages or on a different commit', () => {
  for (const state of ['DISMISSED', 'CHANGES_REQUESTED']) {
    const next = {...later(state), commit_id: 'a'.repeat(40)};
    assert.throws(() => assertForkApproval(pr, [approval, next]));
    assert.throws(() => assertForkApproval(pr, [next, approval]));
    assert.doesNotThrow(() => assertForkApproval(pr, [{...approval, state}, later('APPROVED')]));
  }
  assert.throws(() => assertForkApproval(pr, [approval, {...later('APPROVED'), commit_id: 'c'.repeat(40)}]));
  assert.throws(() => assertForkApproval(pr, [approval, {...later('CHANGES_REQUESTED'), submitted_at: approval.submitted_at}]));
  assert.doesNotThrow(() => assertForkApproval(pr, [approval, later('COMMENTED'), later('PENDING')]));
});

test('unrelated reviews cannot grant or revoke approval and conflicting identities block the gate', () => {
  const other = {...later('APPROVED'), user: {id: 77, login: 'other', type: 'User'}};
  assert.throws(() => assertForkApproval(pr, [other]));
  assert.doesNotThrow(() => assertForkApproval(pr, [approval, {...other, state: 'CHANGES_REQUESTED'}]));
  assert.throws(() => assertForkApproval(pr, [approval, {...later('DISMISSED'), user: {...user, id: 77}}]));
});
