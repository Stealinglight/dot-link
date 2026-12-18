// The Actions run can omit fork PRs. The PR's check rollup is commit-scoped,
// so it must agree with a trusted workflow receipt, never replace it alone.
import {execFileSync} from 'node:child_process';
import {endpointReader} from './review-endpoints.mjs';

const query = `query($number:Int!) {
  repository(owner:"YusukeIt0", name:"dot-link") {
    databaseId
    pullRequest(number:$number) {
      number headRefOid headRefName baseRefOid baseRefName
      headRepository { databaseId nameWithOwner }
      commits(last:1) { nodes { commit {
        oid
        statusCheckRollup { contexts(first:100) {
          pageInfo { hasNextPage }
          nodes { ... on CheckRun {
            databaseId name status conclusion
            checkSuite { databaseId workflowRun { databaseId } }
          } }
        } }
      } } }
    }
  }
}`;

export function readPRChecks(number) {
  const response = JSON.parse(execFileSync('gh', ['api', 'graphql', '-f', 'query=' + query, '-F', 'number=' + number],
    {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 1_000_000}));
  if (response.errors || !response.data?.repository) throw new Error('Cannot read PR checks.');
  return response.data.repository;
}

export function forkEvidence(target, api, readChecks) {
  return {
    checks: readChecks(target.number),
    workflow: api('actions/workflows/ci.yml'),
    delta: endpointReader(api).compare(target.base, target.head),
  };
}

const id = n => Number.isSafeInteger(n) && n > 0;

export function verifyForkEvidence(target, run, jobs, proof) {
  const {checks, workflow, delta} = proof ?? {};
  const pr = checks?.pullRequest;
  const commit = pr?.commits?.nodes?.[0]?.commit;
  const contexts = commit?.statusCheckRollup?.contexts;
  // The workflow generates the PR-specific title. Compare immutable trees,
  // including modes, before relying on that title for an unassociated run.
  if (target.baseRef !== 'main' || !delta?.complete || delta.source !== target.base || delta.target !== target.head ||
      !Array.isArray(delta.files) || delta.files.some(f => /^(?:\.github|scripts|config)\//.test(f.filename)) ||
      !id(workflow?.id) || workflow.id !== run.workflow_id || workflow.path !== run.path || workflow.state !== 'active' ||
      !id(target.baseId) || target.baseId !== checks?.databaseId || target.baseId !== run.repository.id ||
      !id(target.forkId) || target.forkId === target.baseId || target.forkId !== run.head_repository.id ||
      target.forkId !== pr?.headRepository?.databaseId || pr.headRepository.nameWithOwner !== target.headRepository ||
      pr.number !== target.number || pr.headRefOid !== target.head || pr.headRefName !== target.headRef ||
      pr.baseRefOid !== target.base || pr.baseRefName !== target.baseRef || commit?.oid !== target.head ||
      contexts?.pageInfo?.hasNextPage !== false || !Array.isArray(contexts.nodes) || !id(run.check_suite_id)) return false;

  const attached = contexts.nodes.filter(c => c?.checkSuite?.workflowRun?.databaseId === run.id ||
    c?.checkSuite?.databaseId === run.check_suite_id);
  return attached.length === jobs.length && new Set(jobs.map(j => j.id)).size === jobs.length &&
    jobs.every(job => id(job.id) && job.run_id === run.id && job.run_attempt === run.run_attempt &&
      job.head_sha === target.head && attached.filter(c => c.databaseId === job.id && c.name === job.name &&
        c.checkSuite.databaseId === run.check_suite_id && c.checkSuite.workflowRun?.databaseId === run.id &&
        c.status === 'COMPLETED' && c.conclusion === 'SUCCESS').length === 1);
}
