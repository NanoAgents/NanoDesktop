import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERFACE_MODE_KEY, InterfaceModeStore, SIMPLE_HIDDEN } from './interfaceMode.svelte';

/** A `localStorage` whose keys can be listed, as the first-run check does. */
function storage(entries: Record<string, string> = {}): Record<string, unknown> {
  const store: Record<string, unknown> = { ...entries };
  Object.defineProperties(store, {
    getItem: { value: (key: string) => (Object.hasOwn(store, key) ? store[key] : null) },
    setItem: { value: (key: string, value: string) => void (store[key] = value) },
  });
  return store;
}

describe('interface mode', () => {
  beforeEach(() => vi.stubGlobal('window', { location: { search: '?firstRun=1' } }));
  afterEach(() => vi.unstubAllGlobals());

  it('asks a new installation until it answers', () => {
    const saved = storage();
    vi.stubGlobal('localStorage', saved);
    expect(new InterfaceModeStore().asks).toBe(true);
    expect(saved[INTERFACE_MODE_KEY]).toBe('ask');
    // Other keys exist by the second start; the unanswered question stays.
    saved['piui.shell.route.v1'] = '{}';
    const mode = new InterfaceModeStore();
    expect([mode.asks, mode.value]).toEqual([true, 'full']);
    mode.set('simple');
    expect([mode.asks, saved[INTERFACE_MODE_KEY]]).toEqual([false, 'simple']);
    const next = new InterfaceModeStore();
    expect([next.asks, next.value]).toEqual([false, 'simple']);
  });

  it('keeps Full and does not ask an installation that was already in use', () => {
    const saved = storage({ 'piui.language': 'ru' });
    vi.stubGlobal('localStorage', saved);
    const mode = new InterfaceModeStore();
    expect([mode.asks, mode.value, INTERFACE_MODE_KEY in saved]).toEqual([false, 'full', false]);
  });

  it('reads an unknown value as Full without asking', () => {
    vi.stubGlobal('localStorage', storage({ [INTERFACE_MODE_KEY]: 'expert' }));
    const mode = new InterfaceModeStore();
    expect([mode.asks, mode.value]).toEqual([false, 'full']);
  });

  it('does not ask in a browser without the first-run parameter', () => {
    vi.stubGlobal('window', { location: { search: '?lab=demo' } });
    vi.stubGlobal('localStorage', storage());
    expect(new InterfaceModeStore().asks).toBe(false);
  });

  it('works for the session when storage is unavailable', () => {
    const blocked = () => {
      throw new Error('storage blocked');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    const mode = new InterfaceModeStore();
    expect([mode.asks, mode.value]).toEqual([false, 'full']);
    mode.set('simple');
    expect([mode.value, mode.sessionOnly]).toEqual(['simple', true]);
  });

  it('hides its features in Simple only', () => {
    vi.stubGlobal('localStorage', storage());
    const mode = new InterfaceModeStore();
    expect(SIMPLE_HIDDEN.filter((feature) => mode.hides(feature))).toEqual([]);
    mode.set('simple');
    expect(SIMPLE_HIDDEN.filter((feature) => mode.hides(feature))).toEqual([...SIMPLE_HIDDEN]);
  });
});
