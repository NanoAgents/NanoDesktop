import { mount, unmount } from 'svelte';
import type { WorkLineV1 } from '../../../contracts/work-line-v1';
import WorkLine from '../../../apps/desktop/src/shared/catalog/WorkLine.svelte';

const optional = (value: unknown) => value === null || typeof value === 'string';
const fields = ['contractVersion', 'kind', 'title', 'detail', 'state', 'previous'];

/** Only primitive, already visible labels in a dedicated, empty host. */
export function mountWorkLine(target: HTMLElement, line: WorkLineV1) {
  if (target.childNodes.length || !line || typeof line !== 'object'
    || Object.getPrototypeOf(line) !== Object.prototype || Reflect.ownKeys(line).length !== fields.length
    || fields.some((key) => !Object.hasOwn(Object.getOwnPropertyDescriptor(line, key) ?? {}, 'value'))
    || line.contractVersion !== 1 || typeof line.title !== 'string' || !optional(line.detail)
    || !(line.kind === 'skill' && line.state === null && line.previous === null
      || line.kind === 'task' && typeof line.state === 'string' && line.previous === null
      || line.kind === 'schedule' && typeof line.state === 'string' && optional(line.previous))) {
    throw new Error('Invalid work line.');
  }
  const component = mount(WorkLine, { target, props: { line: Object.freeze({ ...line }) } });
  let live = true;
  return {
    dispose() {
      if (live) void unmount(component);
      live = false;
    },
  };
}
