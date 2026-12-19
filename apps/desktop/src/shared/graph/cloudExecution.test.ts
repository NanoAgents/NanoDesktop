import { describe, expect, it } from 'vitest';
import type { GraphCloudResultV1, GraphCloudRunV1, GraphExecutionStateV1 } from '../../../../../contracts/graph-execution-v1';
import { caseCredits } from '../work/caseFact';
import { executionReason, formatCredits, projectExecution, readRunUsage } from './cloudExecution';

const draft = '99b5d9a4-b94a-4e2b-9c28-ae3d6ad136ee';
const id = 'd927fc40-cbac-4165-ad6d-59eb7813ebfe';
const childId = 'e71f9634-00f7-4942-b3dd-5bfab8813452';
const grandchildId = 'ab5a626c-3e7f-4d7f-a2ba-31052a64897b';
const root: GraphCloudRunV1 = {
  contractVersion: 1, id, draftId: draft, draftRevision: 2, revision: 11, kernelProtocol: 2, status: 'running',
  paused: false, cancelRequested: false, createdAtUtc: '2026-12-17T12:00:00Z',
  tasks: [{ stepId: 'call', revision: 1, name: 'Run', status: 'running', executor: 'pipeline', childRunId: childId }],
};
const child: GraphCloudRunV1 = {
  ...root, id: childId, parentRunId: id, parentStepId: 'call',
  tasks: [
    { stepId: 'first', name: 'Prepare', status: 'succeeded', revision: 3, resultAvailable: true },
    { stepId: 'next', name: 'Nest', status: 'running', revision: 1, executor: 'pipeline', childRunId: grandchildId },
  ],
};
const grandchild: GraphCloudRunV1 = {
  ...root, id: grandchildId, parentRunId: childId, parentStepId: 'next', tasks: [
    { stepId: 'first', name: 'Inspect', status: 'awaitingApproval', revision: 3, resultAvailable: true },
  ],
};
const result: GraphCloudResultV1 = {
  contractVersion: 1, kind: 'available', outputs: [], text: 'visible', runId: grandchildId, taskRevision: 3, stepId: 'first',
};
const state: GraphExecutionStateV1 = {
  protocol: 1, draftId: draft, draftRevision: 5, busy: false, pending: false, disconnected: false,
  capabilities: { kind: 'available', kernelProtocol: 2 }, preflight: { contractVersion: 1, kind: 'admitted', kernelProtocol: 2, refusals: [] },
  root, descendants: [grandchild, child], results: [result],
};

describe('cloud graph execution projection', () => {
  it('keeps a saved draft check independent from an older active run', () => {
    const view = projectExecution(state)!;
    expect(view.check).toEqual({ protocol: 1, type: 'preflight', draftId: draft, draftRevision: 5 });
    expect(view.checked?.kind).toBe('admitted');
    expect(view.stop).toEqual({ protocol: 1, type: 'cancel', rootId: id, expectedRevision: 11 });
    expect(projectExecution({ ...state, draftRevision: null })).toMatchObject({ revision: null });
    expect(projectExecution({ ...state, draftRevision: null })?.checked).toBeUndefined();
    expect(projectExecution({ ...state, draftRevision: null })?.check).toBeUndefined();
    expect(projectExecution({ ...state, preflight: { ...state.preflight!, refusals: [{ code: 'unsupportedCapability', subject: { kind: 'step' } }] } })?.checked).toBeUndefined();
  });

  it('does not promote legacy or unknown capabilities but keeps a frozen run under a changed policy', () => {
    for (const kernelProtocol of [undefined, 1, 3]) {
      const view = projectExecution({ ...state, capabilities: { kind: 'available', kernelProtocol } })!;
      expect(view.check).toBeUndefined();
      expect(view.checked).toBeUndefined();
      expect(view.stop?.expectedRevision).toBe(11);
    }
    const old = projectExecution({ ...state, root: { ...root, kernelProtocol: undefined } })!;
    expect(old.rows).toHaveLength(0);
    expect(old.stop).toBeUndefined();
  });

  it('opens descendants only by both halves of a selected pipeline edge, independent of wire order', () => {
    const view = projectExecution(state)!;
    expect(view.rows.map(row => row.run.id)).toEqual([id, childId, grandchildId]);
    expect(view.rows[0].steps[0].child).toEqual({
      protocol: 1, type: 'child', rootId: id, runId: id, stepId: 'call', taskRevision: 1, childRunId: childId,
    });
    expect(view.rows[1].steps[0].read).toEqual({
      protocol: 1, type: 'result', rootId: id, runId: childId, stepId: 'first', taskRevision: 3,
    });
    expect(view.rows[2].steps[0].result?.text).toBe('visible');
    expect(view.rows[2].steps[0].read).toBeUndefined();
    expect(view.rows[0].steps[0].read).toBeUndefined();
    const cycle = { ...grandchild, tasks: [{ ...child.tasks[1], childRunId: id }] };
    expect(projectExecution({ ...state, descendants: [child, cycle] })?.rows[2].steps[0].child).toBeUndefined();
  });

  it('drops detached runs, duplicate identities and changed task revisions', () => {
    for (const descendants of [[child, child], [grandchild], [{ ...child, parentRunId: grandchildId }], [{ ...child, parentStepId: 'old' }]]) {
      expect(projectExecution({ ...state, descendants })?.rows).toHaveLength(1);
    }
    for (const results of [[result, result], [{ ...result, stepId: 'old' }], [{ ...result, taskRevision: 2 }], [{ ...result, runId: id }]]) {
      expect(projectExecution({ ...state, results })?.rows[2].steps[0].result).toBeUndefined();
    }
    expect(projectExecution({ ...state, root: { ...root, tasks: [{ ...root.tasks[0], executor: 'script' }] } })?.rows).toHaveLength(1);
  });

  it('invalidates wrong drafts, nested selections, unsafe revisions and malformed envelopes', () => {
    expect(projectExecution(null)).toBeNull();
    for (const invalid of [
      { ...state, draftId: id }, { ...state, root: child }, { ...state, root: { ...root, revision: Number.MAX_SAFE_INTEGER + 1 } },
      { ...state, root: { ...root, tasks: [...root.tasks, ...root.tasks] } }, { ...state, draftRevision: 0 },
      { ...state, disconnected: null }, { ...state, protocol: 2 }, { ...state, descendants: {} },
    ]) expect(projectExecution(invalid as GraphExecutionStateV1)).toBeNull();
  });

  it('disables conflicting actions, hides stale disconnected readback and offers no terminal stop', () => {
    for (const flag of ['disconnected', 'busy', 'pending']) expect(projectExecution({ ...state, [flag]: true })?.disabled).toBe(true);
    const disconnected = projectExecution({ ...state, disconnected: true })!;
    expect(disconnected.rows[2].steps[0].result).toBeUndefined();
    expect(disconnected.checked).toBeUndefined();
    expect(projectExecution({ ...state, root: { ...root, cancelRequested: true } })?.stop).toBeUndefined();
    expect(projectExecution({ ...state, root: { ...root, status: 'succeeded' } })?.stop).toBeUndefined();
    expect(projectExecution({ ...state, root: { ...root, status: 'uncertain' } })?.stop).toBeDefined();
  });

  it('shows only a valid root usage summary as sent and never turns missing figures into zero', () => {
    expect(projectExecution(state)?.usage).toBeUndefined(); // An older server sends none.
    const recorded = { kind: 'recorded', attempts: 3, unpriced: 2, confirmedCredits: null, inputTokens: 40, outputTokens: null, withoutTokens: 1 } as const;
    expect(projectExecution({ ...state, root: { ...root, usage: recorded } })?.usage).toEqual(recorded);
    const scripts = { kind: 'recorded', attempts: 2, unpriced: 0, confirmedCredits: 0, withoutTokens: 0 } as const;
    expect(projectExecution({ ...state, root: { ...root, usage: scripts } })?.usage)
      .toEqual({ ...scripts, inputTokens: null, outputTokens: null });
    for (const kind of ['partial', 'unmetered'] as const) {
      expect(projectExecution({ ...state, root: { ...root, usage: { kind } } })?.usage).toEqual({ kind });
      expect(projectExecution({ ...state, root: { ...root, usage: { kind, attempts: 0 } } })?.usage).toBeUndefined();
    }
    // Fractional credits are kept exactly as sent, never rounded to whole credits; 15 significant digits still are.
    for (const confirmedCredits of [1.25, 0.1, 123456789012.345, 1e-28]) {
      expect(projectExecution({ ...state, root: { ...root, usage: { ...scripts, confirmedCredits } } })?.usage)
        .toMatchObject({ attempts: 2, unpriced: 0, confirmedCredits });
    }
    const zero = projectExecution({ ...state, root: { ...root, usage: { ...scripts, confirmedCredits: -0 } } })?.usage;
    expect(zero?.kind === 'recorded' && Object.is(zero.confirmedCredits, 0)).toBe(true); // never "-0"
    // The server sends exactly `0, 0, null, null, null, 0` for a recorded run with no attempt: "none", never a zero cost.
    const none = { kind: 'recorded', attempts: 0, unpriced: 0, confirmedCredits: null, inputTokens: null, outputTokens: null, withoutTokens: 0 } as const;
    expect(projectExecution({ ...state, root: { ...root, usage: none } })?.usage).toEqual({ kind: 'none' });
    expect(projectExecution({ ...state, root: { ...root, usage: { kind: 'recorded', attempts: 0, unpriced: 0, withoutTokens: 0 } } })?.usage)
      .toEqual({ kind: 'none' });
    // Combinations the server never sends hide the whole summary: no figure is dropped silently or invented.
    for (const usage of [
      { ...recorded, unpriced: 4 }, { ...recorded, attempts: -1 }, { ...recorded, attempts: 1.5 }, { ...recorded, withoutTokens: null },
      { ...recorded, inputTokens: '40' }, { ...recorded, kind: 'estimated' }, { ...scripts, attempts: 0, unpriced: 0 },
      // A sum next to an unpriced attempt, or no sum next to priced ones.
      { ...recorded, confirmedCredits: 0 }, { ...recorded, confirmedCredits: 1.5 }, { ...scripts, confirmedCredits: null },
      { ...scripts, confirmedCredits: undefined },
      // A sum that is not an exact non-negative decimal: negative, text, infinite, subnormal or rounded on the way.
      { ...scripts, confirmedCredits: -1 }, { ...scripts, confirmedCredits: '1.5' }, { ...scripts, confirmedCredits: Number.POSITIVE_INFINITY },
      { ...scripts, confirmedCredits: Number.NaN }, { ...scripts, confirmedCredits: 5e-324 }, { ...scripts, confirmedCredits: 1 / 3 },
      { ...scripts, confirmedCredits: 0.1 + 0.2 },
      // No attempt with anything counted, priced or reported under it.
      { ...none, confirmedCredits: 0 }, { ...none, unpriced: 1 }, { ...none, withoutTokens: 1 }, { ...none, inputTokens: 0 },
      { ...none, outputTokens: 40 },
      // Tokens only from an attempt that is not counted as silent.
      { ...scripts, withoutTokens: 2, inputTokens: 1 }, { ...recorded, withoutTokens: 3 },
    ]) {
      const view = projectExecution({ ...state, root: { ...root, usage } as unknown as GraphCloudRunV1 })!;
      expect(view.usage, JSON.stringify(usage)).toBeUndefined();
      expect(view.rows).toHaveLength(3); // Invalid counts hide the summary, not the run.
    }
    // A summary of a settled, stopped root stays; a stopped root offers no stop.
    const stopped = projectExecution({ ...state, root: { ...root, status: 'cancelled', cancelRequested: true, usage: recorded } })!;
    expect(stopped.usage).toEqual(recorded);
    expect(stopped.stop).toBeUndefined();
    // Descendants and legacy roots never show a summary of their own.
    expect(projectExecution({ ...state, descendants: [{ ...child, usage: recorded }, grandchild] })?.usage).toBeUndefined();
    expect(projectExecution({ ...state, root: { ...root, kernelProtocol: 1, pauseCode: 'graph_route_restricted', usage: recorded } })?.usage).toBeUndefined();
    expect(projectExecution({ ...state, root: { ...root, kernelProtocol: undefined, usage: recorded } })?.usage).toBeUndefined();
  });

  it('formats credits in the panel language without rounding or binary noise', () => {
    expect(formatCredits(0, 'ru')).toBe('0');
    expect(formatCredits(0.125, 'ru')).toBe('0,125');
    expect(formatCredits(0.125, 'en')).toBe('0.125');
    expect(formatCredits(0.1, 'en')).toBe('0.1');
    expect(formatCredits(1 / 3, 'en')).toBe('0.333333333333333');
    expect(formatCredits(2.5, 'not a language tag')).toBe('2.5');
    // Digit groups follow the language, exactly as the cost card shows a decimal string.
    expect(formatCredits(1234567.5, 'ru')).toBe(caseCredits('1234567.5', 'ru'));
    expect(formatCredits(1234567.5, 'en')).toBe(caseCredits('1234567.5', 'en'));
    expect(formatCredits(0.125, 'ru')).toBe(caseCredits('0.125', 'ru'));
  });

  it('reads a host line for a run the panel does not draw by the same rules', () => {
    expect(readRunUsage(undefined)).toBeUndefined();
    expect(readRunUsage(null)).toBeUndefined();
    expect(readRunUsage({ kind: 'unmetered', attempts: null })).toEqual({ kind: 'unmetered' });
    expect(readRunUsage({ kind: 'recorded', attempts: 0, unpriced: 0, confirmedCredits: null, withoutTokens: 0 })).toEqual({ kind: 'none' });
    expect(readRunUsage({ kind: 'recorded', attempts: 1, unpriced: 1, confirmedCredits: null, withoutTokens: 1 }))
      .toEqual({ kind: 'recorded', attempts: 1, unpriced: 1, confirmedCredits: null, inputTokens: null, outputTokens: null, withoutTokens: 1 });
    expect(readRunUsage({ kind: 'recorded', attempts: 1, unpriced: 1, confirmedCredits: 0, withoutTokens: 1 })).toBeUndefined();
  });

  it('has distinct explanations for organization routes, loops and nesting depth', () => {
    const messages = ['graph_route_restricted', 'graph_metered_route_required', 'subpipeline-cycle', 'subpipeline-depth', '__proto__'].map(executionReason);
    expect(new Set(messages).size).toBe(messages.length);
  });
});
