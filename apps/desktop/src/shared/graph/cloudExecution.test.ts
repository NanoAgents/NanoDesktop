import { describe, expect, it } from 'vitest';
import type { GraphCloudResultV1, GraphCloudRunV1, GraphExecutionStateV1 } from '../../../../../contracts/graph-execution-v1';
import { executionReason, projectExecution } from './cloudExecution';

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

  it('has distinct explanations for organization routes, loops and nesting depth', () => {
    const messages = ['graph_route_restricted', 'graph_metered_route_required', 'subpipeline-cycle', 'subpipeline-depth', '__proto__'].map(executionReason);
    expect(new Set(messages).size).toBe(messages.length);
  });
});
