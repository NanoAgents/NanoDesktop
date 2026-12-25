import type { AgentGraph } from '../../features/orchestration/agentGraph';
import { nodeHasNoMember } from '../../features/orchestration/agentGraph';
import type { AgentProfile } from '../../host-api/orchestrationClient';

type Mode = AgentProfile['permissionMode'];

/** Permissions in the words of what a step does with the files. */
export const ACCESS_LABEL: Readonly<Record<Mode, string>> = {
  'read-only': 'Read-only',
  'workspace-write': 'Edits files',
  'full-access': 'Full access',
  native: 'The agent’s own permissions',
};

export interface SketchStep {
  readonly id: string;
  readonly name: string;
  /** Absent for a step without an agent (a router, a script). */
  readonly mode?: Mode;
}

/** The steps of a graph in columns, the way they run: side by side in one column means at the same time. */
export function sketchGraph(graph: Pick<AgentGraph, 'nodes' | 'edges'>): SketchStep[][] {
  const column = new Map(graph.nodes.map((node) => [node.id, 0]));
  // Relaxing once per node is enough for any graph without a cycle.
  for (let pass = 0; pass < graph.nodes.length; pass += 1) {
    for (const edge of graph.edges) {
      if (edge.kind === 'send' || edge.kind === 'observe') continue;
      const next = (column.get(edge.from) ?? 0) + 1;
      if (next < graph.nodes.length && next > (column.get(edge.to) ?? 0)) column.set(edge.to, next);
    }
  }
  const columns: SketchStep[][] = [];
  for (const node of graph.nodes) {
    const step: SketchStep = { id: node.id, name: node.profile.name, ...(nodeHasNoMember(node) ? {} : { mode: node.profile.permissionMode }) };
    (columns[column.get(node.id) ?? 0] ??= []).push(step);
  }
  return columns.filter(Boolean);
}
