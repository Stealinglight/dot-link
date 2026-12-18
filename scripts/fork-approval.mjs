import {ciRepository} from './ci-evidence.mjs';
import {policy, trustedUser} from './review-evidence.mjs';

// Read the complete REST review list for this PR. CI approval, comments and
// acceptance records cannot substitute for a maintainer's submitted review.
export function assertForkApproval(pr, reviews) {
  const source = pr?.head?.repo;
  if (source?.full_name === ciRepository) return;
  if (typeof source?.full_name !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(source.full_name) ||
      !Number.isSafeInteger(pr.number) || pr.number < 1 || typeof pr.head.sha !== 'string' ||
      !/^[a-f0-9]{40}$/.test(pr.head.sha) || !Array.isArray(reviews)) {
    throw new Error('Cannot verify the fork PR and its reviews.');
  }
  const owner = ciRepository.split('/')[0];
  const url = `https://api.github.com/repos/${ciRepository}/pulls/${pr.number}`;
  let latest;
  for (const review of reviews) {
    if (review?.state === 'COMMENTED' || review?.state === 'PENDING') continue;
    if (!review?.user || !review.user.login || !review.user.type || !Number.isSafeInteger(review.user.id)) {
      throw new Error('Cannot identify a fork PR reviewer.');
    }
    if (!trustedUser(review.user)) {
      if (policy.trustedMaintainers.some(m => m.id === review.user.id || m.login === review.user.login)) {
        throw new Error('Inconsistent maintainer identity on a fork PR review.');
      }
      continue;
    }
    if (review.user.login !== owner) continue;
    const time = Date.parse(review.submitted_at);
    if (review.pull_request_url !== url || !Number.isSafeInteger(review.id) || review.id < 1 ||
        typeof review.submitted_at !== 'string' || !Number.isFinite(time) ||
        !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) {
      throw new Error('Cannot verify a maintainer review on this fork PR.');
    }
    // A dismissal or change request must never uncover an older approval.
    if (!latest || time > latest.time) latest = {time, review};
    else if (time === latest.time) latest.review = null;
  }
  if (latest?.review?.state !== 'APPROVED' || latest.review.commit_id !== pr.head.sha) {
    throw new Error('The repository owner must approve the current fork PR head on GitHub before merging.');
  }
}
