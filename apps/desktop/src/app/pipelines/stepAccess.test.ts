import { describe, expect, it } from 'vitest';
import { graphIssues, permissionsSubset } from '../../features/orchestration/agentGraph';
import { harnessConfiguration } from '../../harness-adapters';
import { sketchGraph } from './stepAccess';
import { buildTemplate, TEMPLATES } from './templates';

const HARNESSES = ['codex', 'claude-code', 'pi', 'nano', 'prime-agent'] as const;

describe('what the steps of a template may do', () => {
  it('lets the working steps change files and the checking ones only read', () => {
    const modes = (id: Parameters<typeof buildTemplate>[0]) => buildTemplate(id, 'codex', (value) => value).nodes.filter((node) => node.kind !== 'router').map((node) => node.profile.permissionMode);
    expect(modes('chain')).toEqual(['read-only', 'workspace-write', 'read-only']);
    expect(modes('review')).toEqual(['workspace-write', 'read-only']);
    expect(modes('parallel')).toEqual(['read-only', 'read-only', 'read-only']);
    expect(modes('router')).toEqual(['read-only', 'workspace-write', 'workspace-write']);
  });

  it('uses only permissions the agent has, and never gives a helper more than its caller', () => {
    for (const harness of HARNESSES) for (const { id } of TEMPLATES) {
      const graph = buildTemplate(id, harness, (value) => value);
      for (const node of graph.nodes) if (node.kind !== 'router') expect(harnessConfiguration(harness).permissionModes, `${harness} ${id}`).toContain(node.profile.permissionMode);
      for (const edge of graph.edges.filter((item) => item.kind === 'spawn')) {
        const [from, to] = [edge.from, edge.to].map((key) => graph.nodes.find((node) => node.id === key)!.profile);
        expect(permissionsSubset(from!, to!)).toBe(true);
      }
    }
  });

  it('changes nothing when started from a browser', () => {
    expect(new Set(buildTemplate('chain', 'codex', (value) => value, { readOnly: true }).nodes.map((node) => node.profile.permissionMode))).toEqual(new Set(['read-only']));
  });

  it('answers a review loop with the work, not the verdict', () => {
    const graph = buildTemplate('review', 'codex', (value) => value);
    expect(graph.outputs).toEqual([{ name: 'result', kind: 'text', sourceStepId: graph.nodes[0]!.id }]);
  });

  it('refuses an orchestrator on Nano before the host does', () => {
    const messages = (harness: 'nano' | 'codex') => graphIssues(buildTemplate('orchestrator', harness, (value) => value)).map((issue) => issue.message);
    const refusal = 'The Nano agent cannot call other agents. Choose another agent for this step.';
    expect(messages('nano')).toContain(refusal);
    expect(messages('codex')).not.toContain(refusal);
  });

  it('draws the steps in the order they run', () => {
    expect(sketchGraph(buildTemplate('parallel', 'codex', (value) => value)).map((column) => column.length)).toEqual([2, 1]);
    expect(sketchGraph(buildTemplate('orchestrator', 'codex', (value) => value)).map((column) => column.length)).toEqual([1, 2]);
  });
});
