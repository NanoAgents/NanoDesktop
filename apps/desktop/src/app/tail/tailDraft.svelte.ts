import type { HarnessKind, HarnessSummary } from '../../../../../contracts/workspace-v15';
import type { TailStepV1 } from '../../../../../contracts/chat-tail-v1';
import { cachedHarnessModels } from '../../host-api/harnessModels';
import { nanoAccount } from '../nano/nanoAccount.svelte';
import { ModelCatalogs } from '../swarm/modelCatalogs.svelte';
import { readTail } from './readTail';
import { canReview, missing, plannedFrom, planSteps, readySteps, STEP_KINDS, type ManualSteps, type PlannedStep, type PlanInput, type ReviewAgent, type StepKind } from './tailPlan';
import { tails } from './tails.svelte';

/** Where the steps are being put together and what they are read from. */
export interface TailContext {
  /** The draft they belong to: `new-chat`, or the chat's id. */
  readonly scope: string;
  readonly sessionId?: string | undefined;
  readonly workspaceId: string;
  readonly text: string;
  readonly harness: HarnessKind | '';
  readonly provider?: string | undefined;
  readonly harnesses: readonly HarnessSummary[];
}

/** Steps set by hand for one message; the rest is read from its words. */
export class TailDraft {
  manual = $state.raw<ManualSteps>({});
  /** The step whose choice is open. */
  opened = $state<StepKind | undefined>();

  set(kind: StepKind, step: PlannedStep | null): void {
    this.manual = { ...this.manual, [kind]: step };
  }

  /** Exactly these steps, whatever the words say. */
  fix(steps: readonly TailStepV1[]): void {
    this.manual = Object.fromEntries(STEP_KINDS.map((kind) => {
      const step = steps.find((item) => item.kind === kind);
      return [kind, step ? plannedFrom(step) : null];
    }));
  }

  /** Another project: its check command is not this one's. */
  moved(): void {
    const { check: _, ...rest } = this.manual;
    this.manual = rest;
  }

  clear(): void {
    this.manual = {};
    this.opened = undefined;
  }
}

const drafts = new Map<string, TailDraft>();
export function tailDraft(scope: string): TailDraft {
  let draft = drafts.get(scope);
  if (!draft) {
    draft = new TailDraft();
    drafts.set(scope, draft);
  }
  return draft;
}

const catalogs = new Map<string, ModelCatalogs>();
function catalogsOf(workspaceId: string): ModelCatalogs {
  let value = catalogs.get(workspaceId);
  if (!value) {
    value = new ModelCatalogs(workspaceId);
    catalogs.set(workspaceId, value);
  }
  return value;
}

/** Installed agents that can be limited to reading. */
function reviewHarnesses(context: TailContext): HarnessKind[] {
  return context.harnesses
    .filter((item) => canReview(item.kind) && item.status === 'available' && (item.kind !== 'nano' || nanoAccount.availableModes.length > 0))
    .map((item) => item.kind);
}

export function reviewAgents(context: TailContext): ReviewAgent[] {
  const known = catalogsOf(context.workspaceId);
  return reviewHarnesses(context).map((harness) => {
    const catalog = known.get(harness);
    return { harness, models: catalog?.models ?? [], loading: catalog === undefined || catalog.loading };
  });
}

/** Asks every reviewing agent for its models. */
export function loadReviewModels(context: TailContext): void {
  for (const harness of reviewHarnesses(context)) catalogsOf(context.workspaceId).load(harness);
}

export function planInput(context: TailContext): PlanInput {
  const project = tails.project(context.workspaceId);
  const said = context.text.trim() !== '';
  // Words to a chat whose steps already wait are an answer, not a new list.
  const tail = context.sessionId === undefined ? undefined : tails.get(context.sessionId);
  const waiting = tail !== undefined && ['paused', 'needs-you'].includes(tail.state);
  const read = said ? readTail(context.text) : undefined;
  // The words replace the steps that wait only when none of those is lost.
  const complete = !waiting || (read !== undefined && tail.steps.slice(tail.step).every((step) => read[step.kind] !== undefined));
  return {
    intent: complete ? read : undefined,
    always: said && !waiting ? project?.always : undefined,
    manual: tailDraft(context.scope).manual,
    checks: project?.checks ?? [],
    author: { harness: context.harness, provider: context.provider },
    agents: reviewAgents(context),
  };
}

export function plannedSteps(context: TailContext): PlannedStep[] {
  return context.sessionId !== undefined && tails.busy(context.sessionId) ? [] : planSteps(planInput(context));
}

const MISSING_COPY = {
  command: 'Choose the check command or remove this step.',
  reviewer: 'Choose a reviewer or remove this step.',
  text: 'Say how to deploy or remove this step.',
} as const;

/** The steps to send with a message; none is `undefined`. Throws when one still waits for the person's choice. */
export async function prepareTail(context: TailContext): Promise<TailStepV1[] | undefined> {
  await tails.loadProject(context.workspaceId);
  let planned = plannedSteps(context);
  if (planned.some((step) => step.kind === 'review' && step.slots.some((slot) => slot.loading))) {
    loadReviewModels(context);
    await Promise.allSettled(reviewHarnesses(context).map((harness) => cachedHarnessModels({ workspaceId: context.workspaceId, harness })));
    planned = plannedSteps(context);
  }
  if (planned.length === 0) return undefined;
  const steps = readySteps(planned);
  if (steps) return steps;
  const open = planned.find((step) => missing(step))!;
  tailDraft(context.scope).opened = open.kind;
  throw new Error(MISSING_COPY[missing(open)!]);
}
