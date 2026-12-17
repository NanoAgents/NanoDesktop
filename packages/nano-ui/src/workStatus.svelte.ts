import { mount, unmount } from 'svelte';
import { WORK_STATUS_CONTRACT, type WorkStatusHandleV1, type WorkStatusOptionsV1 } from '../../../contracts/work-status-v1';
import { TRANSLATION_CONTEXT } from '../../../apps/desktop/src/features/locale/context';
import WorkStatus from '../../../apps/desktop/src/shared/work/WorkStatus.svelte';
import { readWorkStatus } from '../../../apps/desktop/src/shared/work/workStatus';
import { createConversationTranslation } from './conversationLocale';

const appearances = new Set(['system', 'light', 'dark']);

/** Render the owner's current facts only. Never attach to a device or open another transport. */
export function mountWorkStatus(target: HTMLElement, options: WorkStatusOptionsV1): WorkStatusHandleV1 {
  if (options.contractVersion !== WORK_STATUS_CONTRACT || !['en', 'ru'].includes(options.language)
    || !appearances.has(options.appearance ?? 'system')) throw new Error('Unsupported work status contract.');
  if (target.childNodes.length) throw new Error('The work status needs an empty element.');
  let status = $state.raw(readWorkStatus(options.status));
  const root = target.ownerDocument.createElement('div');
  root.dataset.nanoWorkStatus = 'root';
  root.dataset.style = 'nano';
  root.dataset.theme = options.appearance ?? 'system';
  root.lang = options.language;
  target.append(root);
  let component: ReturnType<typeof mount>;
  try {
    component = mount(WorkStatus, {
      target: root, props: { get status() { return status; } },
      context: new Map([[TRANSLATION_CONTEXT, createConversationTranslation(options.language)]]),
    });
  } catch (error) { root.remove(); throw error; }
  let disposed = false;
  return {
    update(next) { if (!disposed) status = readWorkStatus(next); },
    setAppearance(value) {
      if (!appearances.has(value)) throw new Error('Unsupported work status appearance.');
      if (!disposed) root.dataset.theme = value;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await unmount(component);
      root.remove();
    },
  };
}
