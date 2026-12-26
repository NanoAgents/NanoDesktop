import { CARD_STATUS_CATEGORY, type BoardV1, type CardV1 } from '../../host-api/boardClient';

/** What is going on with a card, why, and what the person can do about it. */
export interface Situation {
  /** `work`: moves by itself; `wait`: waits for others; `person`: waits for the person; `problem`: stopped. */
  tone: 'work' | 'wait' | 'person' | 'problem';
  /** English template and its parameters. */
  text: string;
  params: readonly (string | number)[];
  actions: readonly SituationAction[];
}
export type SituationAction =
  | { kind: 'start'; pendingStartId: string }
  | { kind: 'run' }
  | { kind: 'accept' }
  | { kind: 'return' };

const AUTOMATION_PREFIX = 'automation-';
const REVIEW_PREFIX = 'board-review-';

/** The director's card of one automation cycle. */
export const isCycleRoot = (card: Pick<CardV1, 'id'>): boolean => card.id.startsWith(AUTOMATION_PREFIX);
export const isReviewRun = (runId: string | undefined): boolean => runId?.startsWith(REVIEW_PREFIX) === true;
/** The review run of a cycle that has not ended; it holds no claim. */
export function reviewRunOf(card: CardV1): string | undefined {
  const link = card.links.filter((item) => item.kind === 'run' && isReviewRun(item.runId)).at(-1);
  if (link?.kind !== 'run') return undefined;
  return card.activity.some(({ change }) => change.type === 'runFinished' && change.runId === link.runId) ? undefined : link.runId;
}
export const isReviewing = (card: CardV1): boolean => reviewRunOf(card) !== undefined;
/** The run that works on a card now. */
export const liveRunOf = (card: CardV1): string | undefined => card.claim?.runId ?? reviewRunOf(card);

export const childrenOf = (board: BoardV1, root: CardV1): CardV1[] => board.cards.filter((card) => card.parentId === root.id);

const closed = (card: CardV1): boolean => CARD_STATUS_CATEGORY[card.status] === 'closed';
/** The worker delivered; the result may still go through a review. */
export const isDelivered = (card: CardV1): boolean => card.status === 'inReview' || card.status === 'done';

export function lastOutcome(card: CardV1): 'succeeded' | 'failed' | 'cancelled' | undefined {
  for (let index = card.activity.length - 1; index >= 0; index -= 1) {
    const change = card.activity[index]?.change;
    if (change?.type === 'runFinished') return change.outcome;
  }
  return undefined;
}

const made = (tone: Situation['tone'], text: string, params: readonly (string | number)[] = [], ...actions: SituationAction[]): Situation => ({ tone, text, params, actions });

/** Undefined when the column already says everything. */
export function situationOf(board: BoardV1, card: CardV1, handleOf: (teammateId: string | undefined) => string): Situation | undefined {
  if (closed(card)) return undefined;
  const parent = card.parentId ? board.cards.find((item) => item.id === card.parentId) : undefined;
  const root = isCycleRoot(card);
  if (root && isReviewing(card)) return made('work', 'Reviews the results');
  if (card.claim?.runId !== undefined) {
    if (root) return made('work', 'Hands out the work');
    return parent?.reviewRound ? made('work', 'Reworks after the review') : made('work', 'Works');
  }
  if (card.claim) return undefined;
  const pending = board.pendingStarts.find((item) => item.cardId === card.id);
  if (pending) return made('person', '{0} waits for you to start', [handleOf(pending.teammateId)], { kind: 'start', pendingStartId: pending.id });
  if (board.queuedStarts?.some((item) => item.cardId === card.id)) return made('wait', 'Waits for a free slot');

  const blocker = card.blockedBy.map((id) => board.cards.find((item) => item.id === id)).find((item) => item !== undefined && !closed(item));
  if (blocker) return made('wait', 'Waits for #{0}', [blocker.number]);

  const again: SituationAction[] = card.assignee ? [{ kind: 'run' }] : [];
  if (root) {
    if (card.reviewRemarks) return made('person', 'The review did not accept the results', [], { kind: 'accept' }, { kind: 'return' });
    const children = childrenOf(board, card);
    const stuck = children.find((child) => !closed(child) && !child.claim && ['failed', 'cancelled'].includes(lastOutcome(child) ?? '') && !board.queuedStarts?.some((item) => item.cardId === child.id));
    if (stuck) return made('problem', '#{0} did not finish', [stuck.number]);
    const ready = children.filter(isDelivered).length;
    if (card.status === 'inReview') return made('person', 'The results are ready', [], { kind: 'accept' });
    if (children.length && ready < children.length) return made('wait', card.reviewRound ? 'In rework: {0} of {1} results are ready' : '{0} of {1} results are ready', [ready, children.length]);
    if (card.status === 'inProgress' && children.length) return made('wait', 'The review starts next');
    if (card.status === 'blocked') return lastOutcome(card) === 'succeeded' ? made('person', 'Check the results yourself', [], { kind: 'accept' }) : made('problem', 'The run failed', [], ...again);
    return undefined;
  }
  if (card.status === 'blocked') {
    const outcome = lastOutcome(card);
    if (outcome === 'failed') return made('problem', 'The run failed', [], ...again);
    if (outcome === 'cancelled') return made('problem', 'The run was stopped', [], ...again);
    return undefined;
  }
  if (card.status === 'inReview') {
    if (parent && isCycleRoot(parent) && !closed(parent)) {
      return parent.reviewRemarks || isReviewing(parent) ? undefined : made('wait', 'The result waits for the review');
    }
    return made('person', 'The result is ready', [], { kind: 'accept' });
  }
  return undefined;
}

/** Cards that stand still until the person acts, the oldest first. */
export function waitingForPerson(board: BoardV1): CardV1[] {
  return board.cards.filter((card) => {
    const situation = situationOf(board, card, () => '');
    return situation !== undefined && (situation.tone === 'person' || (situation.tone === 'problem' && situation.actions.length > 0));
  });
}

export const SITUATION_COPY: readonly string[] = [
  'Reviews the results',
  'Hands out the work',
  'Reworks after the review',
  'Works',
  '{0} waits for you to start',
  'Waits for a free slot',
  'Waits for #{0}',
  'The review did not accept the results',
  '#{0} did not finish',
  'The results are ready',
  '{0} of {1} results are ready',
  'In rework: {0} of {1} results are ready',
  'The review starts next',
  'Check the results yourself',
  'The run failed',
  'The run was stopped',
  'The result waits for the review',
  'The result is ready',
];

export const ACTION_LABEL: Readonly<Record<SituationAction['kind'], string>> = {
  start: 'Start',
  run: 'Run again',
  accept: 'Accept',
  return: 'Return for rework',
};
