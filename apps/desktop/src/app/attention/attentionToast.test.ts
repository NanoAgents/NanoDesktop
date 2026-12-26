import { describe, expect, it, vi } from 'vitest';
import type { Toast } from '../../lib/ui/toast.svelte';
import type { AttentionKind } from './attentionRules';
import { AttentionToast } from './attentionToast';

function setup() {
  let next = 0;
  const queue = {
    items: [] as Toast[],
    show(input: Omit<Toast, 'id'>) {
      next += 1;
      queue.items.push({ ...input, id: next });
      return next;
    },
    dismiss(id: number) {
      queue.items = queue.items.filter((toast) => toast.id !== id);
    },
  };
  const line = new AttentionToast(queue as unknown as ConstructorParameters<typeof AttentionToast>[0]);
  const translate = (value: string, parameters: readonly unknown[] = []) => value.replace('{0}', String(parameters[0]));
  const source = (key: string, kind: AttentionKind = 'finished', open = () => {}) => ({ key, kind, name: `Chat ${key}`, open });
  return { queue, line, translate, source };
}

describe('the line that names a sound', () => {
  it('keeps one line for several signals and leads with the most urgent', () => {
    const { queue, line, translate, source } = setup();
    const open = vi.fn();
    line.add([source('a', 'decision', open)], false, translate);
    line.add([source('b')], false, translate);
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ title: 'Chat a', description: 'and 1 more', tone: 'warning', duration: 0 });
    queue.items[0]?.action?.run();
    expect(open).toHaveBeenCalledOnce();
  });

  it('drops seen sources and leaves once all are seen', () => {
    const { queue, line, translate, source } = setup();
    line.add([source('a'), source('b')], true, translate);
    expect(queue.items[0]?.title).toBe('Chat b');
    line.retire((key) => key === 'a');
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ title: 'Chat a' });
    expect(queue.items[0]?.description).toBeUndefined();
    line.retire(() => false);
    expect(queue.items).toHaveLength(0);
  });

  it('does not bring back a closed line or its sources', () => {
    const { queue, line, translate, source } = setup();
    line.add([source('a'), source('b')], true, translate);
    queue.dismiss(queue.items[0]?.id ?? 0);
    line.retire((key) => key === 'a');
    expect(queue.items).toHaveLength(0);
    line.add([source('c')], true, translate);
    expect(queue.items[0]).toMatchObject({ title: 'Chat c' });
    expect(queue.items[0]?.description).toBeUndefined();
  });
});
