import type { TailReviewerV1, TailStepV1, TailV1 } from '../../../../../contracts/chat-tail-v1';
import { harnessMeta } from '../harnessMeta';
import type { StepKind } from './tailPlan';

type Translate = (value: string, parameters?: readonly unknown[]) => string;

export const STEP_LABEL: Readonly<Record<StepKind, string>> = { check: 'Run a check', review: 'Review', commit: 'Commit', pr: 'Pull request', deploy: 'Deploy' };

export function reviewerName(reviewer: TailReviewerV1): string {
  return reviewer.model ? reviewer.model.name ?? reviewer.model.id : harnessMeta(reviewer.harness).short;
}

/** `Codex ×2, Opus 5.6` */
export function reviewerNames(reviewers: readonly TailReviewerV1[]): string {
  const counts = new Map<string, number>();
  for (const name of reviewers.map(reviewerName)) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(', ');
}

/** One step in a few words: the command itself, who reviews, or the step's name. */
export function stepText(step: TailStepV1, t: Translate): string {
  if (step.kind === 'check') return step.command;
  if (step.kind === 'review') return t('Review: {0}', [reviewerNames(step.reviewers)]);
  return t(STEP_LABEL[step.kind]);
}

export type StepMark = 'done' | 'current' | 'waiting';
export function stepMark(tail: TailV1, index: number): StepMark {
  if (tail.state === 'done' || index < tail.step) return 'done';
  return index === tail.step && tail.state !== 'armed' && tail.activity !== 'fixing' ? 'current' : 'waiting';
}

/** What happens now, or why it stopped. `undefined` while the steps speak for themselves. */
export function tailStatus(tail: TailV1, t: Translate, time: (iso: string) => string): string {
  const step = tail.steps[tail.step];
  const command = step?.kind === 'check' ? step.command : '';
  switch (tail.state) {
    case 'armed': return t('After this answer');
    case 'paused': return tail.reason === 'author-stopped' ? t('You stopped the agent') : t('Paused');
    case 'done': return t('Done');
    case 'stopped': return t('Stopped');
    case 'needs-you':
      switch (tail.reason) {
        case 'question': return t('The agent asks you');
        case 'nothing-changed': return t('No files changed');
        case 'author-failed': return t('The agent’s turn failed');
        case 'not-done': return t('The agent did not finish this step');
        case 'author-stopped': return t('You stopped the agent');
        case 'check-failed': return t('{0} still fails', [command]);
        case 'check-unavailable': return t('{0} did not start or finish', [command]);
        case 'remarks-left': return t('Some remarks are still open');
        case 'review-failed': return t('A reviewer did not finish');
        case 'deploy': return t('Ready to deploy');
        case 'restarted': return t('The app was closed during the work');
        default: return t('The agent is not available');
      }
    case 'running':
      switch (tail.activity) {
        case 'limit': return tail.resumesAt ? t('Waiting for the limit until {0}', [time(tail.resumesAt)]) : t('Waiting for the limit');
        case 'checking': return t('Checking');
        case 'reviewing': return t('Reviewing');
        case 'fixing': return t('Fixing');
        case 'finishing': return step?.kind === 'pr' ? t('Opening a pull request') : step?.kind === 'deploy' ? t('Deploying') : t('Committing');
        default: return t('Working');
      }
  }
}

/** The button that goes on, in the words of what it does. */
export function resumeLabel(tail: TailV1): string {
  switch (tail.reason) {
    case 'remarks-left': return 'Accept as is';
    case 'check-failed':
    case 'check-unavailable':
    case 'review-failed':
    case 'unavailable': return 'Try again';
    case 'deploy': return 'Deploy now';
    default: return 'Continue';
  }
}

/** `Pull request #128` from its address; other addresses keep the plain name. */
export function requestNumber(url: string): string | undefined {
  return /\/(?:pull|merge_requests|pullrequest|pull-requests)\/(\d+)/u.exec(url)?.[1];
}
