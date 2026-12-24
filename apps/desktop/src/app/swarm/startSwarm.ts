import { swarmErrorText, swarmHost, SwarmError, type SwarmRecipeV1 } from '../../host-api/swarmClient';
import type { WorkspaceStore } from '../workspaceStore.svelte';
import { itemLines } from './recipe';

export interface SwarmStartRequest {
  workspaceId: string;
  recipe: SwarmRecipeV1;
  goal: string;
  /** Used only without a lead, one task per line. */
  items: string;
  title?: string;
}

/** Starts a run and opens it. Throws an Error whose message is an English locale key. */
export async function startSwarm(store: Pick<WorkspaceStore, 'navigate'>, request: SwarmStartRequest): Promise<void> {
  const { workspaceId, recipe, goal, title } = request;
  const items = recipe.lead ? [] : itemLines(request.items);
  try {
    const result = await swarmHost.request({
      type: 'start',
      workspaceId,
      recipe,
      goal,
      ...(items.length ? { items } : {}),
      ...(title ? { title } : {}),
    });
    if (result.type !== 'run') throw new SwarmError('unknown');
    store.navigate({ name: 'swarm', runId: result.run.id });
  } catch (error) {
    throw new Error(swarmErrorText(error));
  }
}
