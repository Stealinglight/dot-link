// Read-only check after a merge into main (#643): waits for the push CI run of the merge
// commit and reports its result, including failed attempts that a rerun later replaced.
// Counterpart of check-review-before-merge.mjs. Never reruns, approves or changes anything.
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ciRepository, ciPath, requiredCIJobs} from './ci-evidence.mjs';

const isSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

// The newest push run of the CI workflow for this exact main commit.
export function pushRun(runs, sha) {
  return (runs ?? []).filter(run => run.path === ciPath && run.event === 'push' && run.head_sha === sha &&
    run.head_branch === 'main' && run.repository?.full_name === ciRepository)
    .sort((a, b) => b.id - a.id)[0];
}

export function assessRun(run, jobs, earlierAttempts = []) {
  if (run.status !== 'completed') return {state: 'pending', lines: [`Tests run ${run.html_url} is ${run.status}.`]};
  const lines = [];
  const earlier = earlierAttempts.filter(attempt => attempt.conclusion !== 'success');
  for (const attempt of earlier) lines.push(`Attempt ${attempt.run_attempt} ended ${attempt.conclusion}; a later attempt replaced it. Investigate the cause, not just the retry.`);
  if (run.conclusion === 'cancelled') return {state: 'cancelled', lines: [...lines, `Tests run ${run.html_url} was cancelled.`]};
  const failed = jobs.filter(job => !['success', 'skipped'].includes(job.conclusion));
  const missing = requiredCIJobs.filter(name => !jobs.some(job => job.name === name && job.conclusion === 'success'));
  if (run.conclusion === 'success' && !failed.length && !missing.length) {
    return {state: 'passed', lines: [...lines, `Tests run ${run.html_url} succeeded (attempt ${run.run_attempt}).`]};
  }
  return {state: 'failed', lines: [...lines, `Tests run ${run.html_url} ended ${run.conclusion}.`,
    ...failed.map(job => `Failed job: ${job.name} (${job.conclusion}) ${job.html_url}`),
    ...missing.filter(name => !failed.some(job => job.name === name)).map(name => `Required job missing or unsuccessful: ${name}`)]};
}

export async function checkAfterMerge(number, {api, sleep, now = Date.now, timeoutMs = 30 * 60_000, intervalMs = 20_000}) {
  const pr = api(`pulls/${number}`);
  if (!pr.merged || pr.base?.ref !== 'main' || !isSha(pr.merge_commit_sha)) throw new Error('PR must be merged into main.');
  const started = now(), notes = [];
  let target = pr.merge_commit_sha;
  for (;;) {
    const run = pushRun(api(`actions/runs?head_sha=${target}&event=push&per_page=20`).workflow_runs, target);
    if (run && run.status === 'completed') {
      const jobs = api(`actions/runs/${run.id}/jobs?per_page=100`).jobs ?? [];
      const attempts = [];
      for (let n = 1; n < run.run_attempt; n++) attempts.push(api(`actions/runs/${run.id}/attempts/${n}`));
      const result = assessRun(run, jobs, attempts);
      if (result.state !== 'cancelled') return {...result, commit: target, lines: [...notes, ...result.lines]};
      // cancel-in-progress: a newer push to main replaces the run. Follow it only if it contains the merge.
      const head = api('commits/main').sha;
      const contains = head !== target && ['ahead', 'identical'].includes(api(`compare/${target}...${head}`).status);
      if (!contains) return {state: 'failed', commit: target, lines: [...notes, ...result.lines, 'No newer main run contains this merge.']};
      notes.push(...result.lines, `Main moved to ${head}, which contains ${target}; checking its run instead.`);
      target = head;
      continue;
    }
    if (now() - started >= timeoutMs) {
      return {state: 'timeout', commit: target, lines: [...notes, run ? `Tests run ${run.html_url} is still ${run.status}.` : `No push Tests run found for ${target}.`]};
    }
    await sleep(intervalMs);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [number, flag, minutes] = process.argv.slice(2);
  if (!/^[1-9]\d{0,8}$/.test(number ?? '') || (flag && (flag !== '--timeout-minutes' || !/^[1-9]\d{0,2}$/.test(minutes ?? '')))) {
    console.error('Usage: node scripts/check-main-after-merge.mjs <PR-number> [--timeout-minutes N]');
    process.exit(2);
  }
  const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${ciRepository}/${path}`], {encoding: 'utf8', maxBuffer: 8_000_000}));
  const result = await checkAfterMerge(Number(number), {api, sleep: ms => new Promise(done => setTimeout(done, ms)),
    ...(minutes ? {timeoutMs: Number(minutes) * 60_000} : {})});
  for (const line of result.lines) console.log(line);
  const label = {passed: 'PASSED', failed: 'FAILED', timeout: 'NOT FINISHED'}[result.state];
  console.log(`${label}: main CI for PR #${number} at ${result.commit}.${result.state === 'passed' ? '' : ' Do not report completion until this is resolved.'}`);
  process.exit(result.state === 'passed' ? 0 : 1);
}
