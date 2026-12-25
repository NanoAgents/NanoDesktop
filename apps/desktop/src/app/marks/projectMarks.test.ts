import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import { MARKS_STORAGE_KEY, Marks, marks, parseMarks, parseStoredMarks, validMark, type Mark } from './marks.svelte';
import ProjectMark from './ProjectMark.svelte';
import ProjectMarkPicker from './ProjectMarkPicker.svelte';
import { PROJECT_ICON_COMPONENTS } from './projectIconComponents';
import { PROJECT_COLORS } from './projectIcons';
import { ensureProjectDefaults } from './projectDefaults';
import { PROJECT_ICONS } from './projectIconSearch';

const terminal: Mark = { kind: 'icon', icon: 'terminal', color: 'red' };
const rocket: Mark = { kind: 'emoji', value: '🚀' };
const square: Mark = { kind: 'shape', shape: 'square', color: 'teal' };

function memoryStorage(initial: Record<string, string> = {}): Map<string, string> {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  });
  return store;
}
const saved = (store: Map<string, string>): { projects: Record<string, unknown>; sessions: Record<string, unknown> } =>
  JSON.parse(store.get(MARKS_STORAGE_KEY) ?? '{}');

afterEach(() => vi.unstubAllGlobals());

describe('icon marks', () => {
  it('accepts a known icon in a known color', () => {
    expect(validMark(terminal)).toEqual(terminal);
    expect(validMark({ kind: 'icon', icon: 'gift', color: 'black', extra: 1 })).toEqual({ kind: 'icon', icon: 'gift', color: 'black' });
  });

  it('drops an unknown icon or color and the old palette extras', () => {
    expect(validMark({ kind: 'icon', icon: 'nope', color: 'red' })).toBeUndefined();
    expect(validMark({ kind: 'icon', icon: 'terminal', color: 'gray' })).toBeUndefined();
    expect(validMark({ kind: 'icon', icon: 'terminal' })).toBeUndefined();
    expect(validMark({ kind: 'icon', icon: 'toString', color: 'red' })).toBeUndefined();
    expect(validMark({ kind: 'icon', icon: 'terminal', color: 'gray' })).toBeUndefined();
  });

  it('reads a saved yellow project as orange', () => {
    expect(validMark({ kind: 'icon', icon: 'gift', color: 'yellow' })).toEqual({ kind: 'icon', icon: 'gift', color: 'orange' });
  });

  it('does not change shape and emoji marks', () => {
    expect(validMark(square)).toEqual(square);
    expect(validMark(rocket)).toEqual(rocket);
    expect(validMark({ kind: 'shape', shape: 'circle', color: 'black' })).toBeUndefined();
  });

  it('round-trips through storage, and an icon of a newer build is written back untouched', () => {
    const future = { kind: 'icon', icon: 'a-new-icon', color: 'red' };
    const store = memoryStorage({ [MARKS_STORAGE_KEY]: JSON.stringify({ projects: { p1: terminal, p9: future }, sessions: {} }) });
    const marks = new Marks();
    expect(marks.project('p1')).toEqual(terminal);
    expect(marks.project('p9')).toBeUndefined();
    marks.setProject('p2', { kind: 'icon', icon: 'gift', color: 'pink' });
    expect(saved(store).projects).toEqual({ p9: future, p1: terminal, p2: { kind: 'icon', icon: 'gift', color: 'pink' } });
    expect(parseMarks(store.get(MARKS_STORAGE_KEY)).projects).toEqual({ p1: terminal, p2: { kind: 'icon', icon: 'gift', color: 'pink' } });
    expect(parseStoredMarks(store.get(MARKS_STORAGE_KEY)).rest.projects).toEqual({ p9: future });
  });

  it('refuses a malformed icon mark and keeps the old one', () => {
    memoryStorage();
    const marks = new Marks();
    marks.setProject('p1', terminal);
    marks.setProject('p1', { kind: 'icon', icon: 'nope', color: 'red' } as unknown as Mark);
    expect(marks.project('p1')).toEqual(terminal);
  });
});

describe('ensureProjectDefaults', () => {
  it('gives projects without a mark different colors in order, once', () => {
    const store = memoryStorage();
    const marks = new Marks();
    ensureProjectDefaults(marks, ['a', 'b', 'c']);
    expect(marks.project('a')).toEqual({ kind: 'icon', icon: 'folder', color: 'blue' });
    expect(marks.project('b')).toEqual({ kind: 'icon', icon: 'folder', color: 'green' });
    expect(marks.project('c')).toEqual({ kind: 'icon', icon: 'folder', color: 'orange' });
    expect(Object.keys(saved(store).projects)).toEqual(['a', 'b', 'c']);
    marks.setProject('a', { kind: 'icon', icon: 'brain', color: 'pink' });
    ensureProjectDefaults(marks, ['a', 'b', 'c']);
    expect(marks.project('a')).toEqual({ kind: 'icon', icon: 'brain', color: 'pink' });
    expect(marks.project('b')).toEqual({ kind: 'icon', icon: 'folder', color: 'green' });
  });

  it('gives a project that appears later the color the fewest use', () => {
    memoryStorage();
    const marks = new Marks();
    ensureProjectDefaults(marks, ['a', 'b']);
    ensureProjectDefaults(marks, ['a', 'b', 'c']);
    expect(marks.project('c')).toEqual({ kind: 'icon', icon: 'folder', color: 'orange' });
  });

  it('leaves emoji, shape and unknown marks alone, and counts only icons of live projects', () => {
    const future = { kind: 'sticker' };
    const store = memoryStorage({
      [MARKS_STORAGE_KEY]: JSON.stringify({ projects: { a: rocket, b: square, c: future, gone: { kind: 'icon', icon: 'gift', color: 'blue' } }, sessions: {} }),
    });
    const marks = new Marks();
    ensureProjectDefaults(marks, ['a', 'b', 'c', 'd']);
    expect(marks.project('a')).toEqual(rocket);
    expect(marks.project('b')).toEqual(square);
    expect(marks.project('c')).toBeUndefined();
    expect(saved(store).projects.c).toEqual(future);
    expect(marks.project('d')).toEqual({ kind: 'icon', icon: 'folder', color: 'blue' });
  });

  it('writes nothing when every project already has a mark, and ignores bad ids', () => {
    const store = memoryStorage();
    const marks = new Marks();
    ensureProjectDefaults(marks, []);
    ensureProjectDefaults(marks, ['', '__proto__']);
    expect(store.size).toBe(0);
    ensureProjectDefaults(marks, ['a']);
    const before = store.get(MARKS_STORAGE_KEY);
    ensureProjectDefaults(marks, ['a']);
    expect(store.get(MARKS_STORAGE_KEY)).toBe(before);
  });

  it('works with storage that is not there', () => {
    vi.stubGlobal('localStorage', undefined);
    const marks = new Marks();
    ensureProjectDefaults(marks, ['a']);
    expect(marks.project('a')?.kind).toBe('icon');
  });
});

describe('project icon markup', () => {
  it('has a glyph for every icon id', () => {
    expect(Object.keys(PROJECT_ICON_COMPONENTS).sort()).toEqual(PROJECT_ICONS.map((icon) => icon.id).sort());
  });

  it('the picker offers a labelled color row and an icon grid', () => {
    const body = render(ProjectMarkPicker, { props: { color: 'red', icon: 'terminal', onColor: () => undefined, onIcon: () => undefined } }).body;
    expect(body).toContain('role="radiogroup" aria-label="Color"');
    expect(body).toContain('role="radiogroup" aria-label="Icon"');
    expect(body).toContain('aria-label="Search icons"');
    expect(body.match(/role="radio"/g)).toHaveLength(PROJECT_COLORS.length + PROJECT_ICONS.length);
    expect(body).toContain('aria-checked="true" aria-label="Red"');
    expect(body).toContain('aria-checked="true" aria-label="Terminal"');
    for (const name of ['Black', 'Graduation cap', 'Access key']) expect(body).toContain(`aria-label="${name}"`);
  });

  it('the picker checks nothing until a color and an icon are chosen, and locks while saving', () => {
    const props = { color: undefined, icon: undefined, onColor: () => undefined, onIcon: () => undefined };
    const open = render(ProjectMarkPicker, { props }).body;
    expect(open).not.toContain('aria-checked="true"');
    expect(open.match(/role="radio"/g)).toHaveLength(PROJECT_COLORS.length + PROJECT_ICONS.length);
    expect(open).not.toContain('disabled');
    const locked = render(ProjectMarkPicker, { props: { ...props, color: 'red', icon: 'gift', disabled: true } }).body;
    expect(locked.match(/ disabled/g)?.length).toBeGreaterThanOrEqual(PROJECT_COLORS.length + PROJECT_ICONS.length);
  });

  it('a project mark shows its icon and color, else a plain folder', () => {
    const bare = render(ProjectMark, { props: { workspaceId: 'unmarked-project' } }).body;
    expect(bare).toContain('data-mark="none"');
    expect(bare).not.toContain('data-mark-color');
    marks.setProject('marked-project', terminal);
    try {
      const body = render(ProjectMark, { props: { workspaceId: 'marked-project', size: 18 } }).body;
      expect(body).toContain('data-mark="icon"');
      expect(body).toContain('data-mark-icon="terminal"');
      expect(body).toContain('data-mark-color="red"');
    } finally {
      marks.forgetProject('marked-project');
    }
  });
});
