import { SvelteMap } from 'svelte/reactivity';
import { untrack } from 'svelte';
import type { HarnessCatalogModel } from '../../../../../contracts/harness-models-v18';
import type { HarnessKind } from '../../../../../contracts/workspace-v15';
import { cachedHarnessModels } from '../../host-api/harnessModels';
import { errorMessage } from '../workspaceStore.svelte';

export interface ModelCatalog {
  models: readonly HarnessCatalogModel[];
  loading: boolean;
  error: string;
}

/** One native model catalog per harness, shared by every row of a panel. */
export class ModelCatalogs {
  readonly #entries = new SvelteMap<HarnessKind, ModelCatalog>();
  constructor(private readonly workspaceId: string) {}

  get(harness: HarnessKind): ModelCatalog | undefined {
    return this.#entries.get(harness);
  }

  load(harness: HarnessKind): void {
    if (!this.workspaceId || untrack(() => this.#entries.has(harness))) return;
    this.#entries.set(harness, { models: [], loading: true, error: '' });
    const show = (result: { models: HarnessCatalogModel[] }): void => {
      this.#entries.set(harness, { models: result.models, loading: false, error: '' });
    };
    const fail = (error: unknown): void => {
      this.#entries.set(harness, { models: [], loading: false, error: errorMessage(error) });
    };
    cachedHarnessModels({ workspaceId: this.workspaceId, harness }, { onFresh: show, onError: fail }).then(show, fail);
  }
}
