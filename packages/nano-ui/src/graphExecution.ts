import { flushSync, mount, unmount } from 'svelte';
import { writable } from 'svelte/store';
import { GRAPH_EXECUTION_PORT_V1, type GraphExecutionHandleV1, type GraphExecutionOptionsV1 } from '../../../contracts/graph-execution-v1';
import { TRANSLATION_CONTEXT } from '../../../apps/desktop/src/features/locale/context';
import GraphExecution from '../../../apps/desktop/src/shared/graph/GraphExecution.svelte';
import { projectExecution } from '../../../apps/desktop/src/shared/graph/cloudExecution';
import { createTranslation } from './locale';

const appearances = new Set(['system', 'light', 'dark']);

/** Optional companion to a v1 editor. The host retains the only authenticated transport. */
export function mountGraphExecution(target: HTMLElement, options: GraphExecutionOptionsV1): GraphExecutionHandleV1 {
  if (options.contractVersion !== GRAPH_EXECUTION_PORT_V1 || !['en', 'ru'].includes(options.language)
    || !appearances.has(options.appearance ?? 'system') || typeof options.onAction !== 'function'
    || target.childNodes.length) throw new Error('Unsupported graph execution host.');

  const root = target.ownerDocument.createElement('div');
  root.className = 'nano-graph-root';
  root.dataset.nanoUi = 'graph-execution-v1';
  root.dataset.style = 'nano';
  root.dataset.theme = options.appearance ?? 'system';
  root.dataset.reducedMotion = 'system';
  root.lang = options.language;
  const current = writable(projectExecution(options.state));
  let disposed = false;
  const owner = options.onAction;
  const attached = () => target.isConnected && root.parentNode === target;
  const onAction: typeof owner = action => {
    if (!disposed && attached()) return owner({ ...action });
  };
  const component = mount(GraphExecution, {
    target: root,
    props: { current, onAction },
    context: new Map([[TRANSLATION_CONTEXT, createTranslation(options.language, 'execution')]]),
  });
  target.append(root);

  return {
    update(state) {
      if (disposed) return false;
      const connected = attached();
      const projected = connected ? projectExecution(state) : null;
      flushSync(() => current.set(projected));
      return connected && (state === null || projected !== null);
    },
    setAppearance(value) {
      if (!appearances.has(value)) throw new Error('Unsupported graph execution appearance.');
      if (!disposed) root.dataset.theme = value;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      root.remove();
      current.set(null);
      await unmount(component);
    },
  };
}
