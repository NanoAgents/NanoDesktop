import { TAIL_MAX_REVIEWERS_V1, TAIL_REVIEW_HARNESSES_V1, type TailReviewerV1, type TailStepV1 } from '../../../../../contracts/chat-tail-v1';
import type { HarnessKind } from '../../../../../contracts/workspace-v15';
import type { TailIntent } from './readTail';

export type StepKind = TailStepV1['kind'];
export const STEP_KINDS: readonly StepKind[] = ['check', 'review', 'commit', 'pr', 'deploy'];

/** One reviewer to be: chosen, or a name nobody answers to (`asked`), or empty. */
export interface ReviewerSlot {
  readonly reviewer?: TailReviewerV1;
  readonly asked?: string;
  /** The catalogs that may know `asked` are still loading. */
  readonly loading?: boolean;
}

/** A step before it is sent: a check may miss its command, a review its reviewer. */
export type PlannedStep =
  | { readonly kind: 'check'; readonly command: string }
  | { readonly kind: 'review'; readonly slots: readonly ReviewerSlot[] }
  | { readonly kind: 'commit' }
  | { readonly kind: 'pr' }
  | { readonly kind: 'deploy'; readonly text: string };

/** What the person set by hand; `null` removes a step the words or the project ask for. */
export type ManualSteps = Readonly<Partial<Record<StepKind, PlannedStep | null>>>;

export interface ReviewAgent {
  readonly harness: HarnessKind;
  readonly models: readonly { readonly id: string; readonly name: string; readonly provider?: string | null | undefined }[];
  readonly loading: boolean;
}

export interface PlanInput {
  readonly intent: TailIntent | undefined;
  readonly always: readonly TailStepV1[] | undefined;
  readonly manual: ManualSteps;
  /** Known commands of the project, the last used one first. */
  readonly checks: readonly string[];
  readonly author: { readonly harness: HarnessKind | ''; readonly provider?: string | undefined };
  /** Installed agents that can be limited to reading, with what is known of their models. */
  readonly agents: readonly ReviewAgent[];
}

/** Who made the model: a review by another vendor finds what the author's own does not. */
export function vendorOf(harness: string, provider: string | null | undefined): string {
  if (harness === 'claude-code') return 'anthropic';
  if (harness === 'codex') return 'openai';
  if (!provider) return harness;
  return provider.startsWith('openai') ? 'openai' : provider;
}

const PREFERENCE: readonly string[] = ['claude-code', 'codex', 'pi', 'nano'];
const byPreference = (a: { harness: string }, b: { harness: string }): number => PREFERENCE.indexOf(a.harness) - PREFERENCE.indexOf(b.harness);

export function canReview(harness: string): boolean {
  return (TAIL_REVIEW_HARNESSES_V1 as readonly string[]).includes(harness);
}

/** `count` reviewers on their default models, other vendors first. */
export function defaultReviewers(input: Pick<PlanInput, 'author' | 'agents'>, count = 1): TailReviewerV1[] {
  const own = vendorOf(input.author.harness, input.author.provider);
  const sorted = [...input.agents].sort((a, b) => Number(vendorOf(a.harness, undefined) === own) - Number(vendorOf(b.harness, undefined) === own) || byPreference(a, b));
  // Pi and Nano have no vendor of their own: they are asked only when nobody else is here.
  const known = sorted.filter((agent) => agent.harness === 'claude-code' || agent.harness === 'codex');
  const pool = known.length ? known : sorted;
  return pool.length ? Array.from({ length: count }, (_, index) => ({ harness: pool[index % pool.length]!.harness })) : [];
}

/** Names as they are said in Russian, by their stable beginning: "опусом" and "опус" are both Opus. */
const SPOKEN: readonly (readonly [string, string])[] = [
  ['клод', 'claude'], ['кодекс', 'codex'], ['опус', 'opus'], ['сонет', 'sonnet'], ['соннет', 'sonnet'], ['хайку', 'haiku'], ['фейбл', 'fable'],
  ['астр', 'astra'], ['терр', 'terra'], ['лун', 'luna'], ['сол', 'sol'], ['нано', 'nano'], ['гпт', 'gpt'], ['джемини', 'gemini'], ['гемини', 'gemini'],
];
const HARNESS_WORDS: Readonly<Record<string, string>> = { claude: 'claude-code', codex: 'codex', pi: 'pi', nano: 'nano' };

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const latin = (word: string): string => SPOKEN.find(([start]) => word.startsWith(start))?.[1] ?? word;

/**
 * The agent or model a person named. Every said word has to be in the model's name or id, so a wrong version never
 * passes for the right one. `loading`: nothing found yet and a catalog is still on its way.
 */
export function findReviewer(name: string, agents: readonly ReviewAgent[]): { reviewer?: TailReviewerV1; loading: boolean } {
  const said = words(name).map(latin).filter((word) => word !== 'code');
  if (said.length === 0) return { loading: false };
  const sorted = [...agents].sort(byPreference);
  if (said.length === 1) {
    const agent = sorted.find((item) => item.harness === HARNESS_WORDS[said[0]!]);
    if (agent) return { reviewer: { harness: agent.harness }, loading: false };
  }
  for (const agent of sorted) {
    const model = agent.models.find((item) => {
      const known = new Set([...words(item.name), ...words(item.id)]);
      return said.every((word) => known.has(word));
    });
    if (model) return { reviewer: { harness: agent.harness, model: { provider: model.provider ?? '', id: model.id, name: model.name } }, loading: false };
  }
  return { loading: sorted.some((agent) => agent.loading) };
}

function reviewSlots(review: NonNullable<TailIntent['review']>, input: PlanInput): ReviewerSlot[] {
  const count = Math.min(Math.max(review.count, review.names.length, 1), TAIL_MAX_REVIEWERS_V1);
  const { names } = review;
  if (names.length === 0) {
    const reviewers = defaultReviewers(input, count);
    return reviewers.length ? reviewers.map((reviewer) => ({ reviewer })) : [{}];
  }
  return Array.from({ length: count }, (_, index): ReviewerSlot => {
    const asked = names[index % names.length]!;
    const found = findReviewer(asked, input.agents);
    return found.reviewer ? { reviewer: found.reviewer } : { asked, ...(found.loading ? { loading: true } : {}) };
  });
}

/** The step a kind starts with when the person adds it by hand. */
export function freshStep(kind: StepKind, input: Omit<PlanInput, 'intent' | 'always' | 'manual'>, deployText: string): PlannedStep {
  switch (kind) {
    case 'check': return { kind, command: input.checks[0] ?? '' };
    case 'review': {
      const reviewers = defaultReviewers(input);
      return { kind, slots: reviewers.length ? reviewers.map((reviewer) => ({ reviewer })) : [{}] };
    }
    case 'commit':
    case 'pr': return { kind };
    case 'deploy': return { kind, text: deployText };
  }
}

export function plannedFrom(step: TailStepV1): PlannedStep {
  return step.kind === 'review' ? { kind: 'review', slots: step.reviewers.map((reviewer) => ({ reviewer })) } : step;
}

/** A step set by hand wins over the person's words, and the words over what the project always does. */
export function planSteps(input: PlanInput): PlannedStep[] {
  const { intent, always, manual } = input;
  return STEP_KINDS.flatMap((kind): PlannedStep[] => {
    const own = manual[kind];
    if (own !== undefined) return own ? [own] : [];
    const usual = always?.find((step) => step.kind === kind);
    if (intent) {
      if (kind === 'check' && intent.check) return [{ kind, command: intent.check.command ?? (usual?.kind === 'check' ? usual.command : input.checks[0] ?? '') }];
      if (kind === 'review' && intent.review) {
        if (usual && intent.review.names.length === 0 && intent.review.count <= 1) return [plannedFrom(usual)];
        return [{ kind, slots: reviewSlots(intent.review, input) }];
      }
      if (kind === 'commit' && intent.commit) return [{ kind }];
      if (kind === 'pr' && intent.pr) return [{ kind }];
      if (kind === 'deploy' && intent.deploy) return [{ kind, text: intent.deploy }];
    }
    return usual ? [plannedFrom(usual)] : [];
  });
}

/** Why a step cannot be sent yet. */
export function missing(step: PlannedStep): 'command' | 'reviewer' | 'text' | undefined {
  if (step.kind === 'check') return step.command.trim() ? undefined : 'command';
  if (step.kind === 'deploy') return step.text.trim() ? undefined : 'text';
  if (step.kind === 'review') return step.slots.length && step.slots.every((slot) => slot.reviewer) ? undefined : 'reviewer';
  return undefined;
}

export function readySteps(steps: readonly PlannedStep[]): TailStepV1[] | undefined {
  if (steps.some((step) => missing(step))) return undefined;
  return steps.map((step): TailStepV1 => {
    if (step.kind === 'review') return { kind: 'review', reviewers: step.slots.flatMap((slot) => (slot.reviewer ? [slot.reviewer] : [])) };
    if (step.kind === 'check') return { kind: 'check', command: step.command.trim() };
    return step;
  });
}

export function sameSteps(a: readonly TailStepV1[] | undefined, b: readonly TailStepV1[] | undefined): boolean {
  return a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b);
}
