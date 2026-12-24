import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupRussian } from '../../features/locale/ruCatalog';
import type { WorkspaceStore } from '../workspaceStore.svelte';
import { interfaceMode } from './interfaceMode.svelte';
import { railMore } from './railMore';

const navigate = vi.fn();
const store = (workspaces: { id: string; missing?: boolean }[], selectedWorkspaceId = ''): WorkspaceStore =>
  ({ selectedWorkspaceId, catalog: { workspaces }, navigate }) as unknown as WorkspaceStore;
const entries = (of: WorkspaceStore) => railMore(of, { t: (key) => key, go: (action) => action(), onAccess: () => undefined });
const names = (of: WorkspaceStore) => entries(of).map((entry) => (entry.type === 'separator' ? '-' : entry.label));

describe('railMore', () => {
  afterEach(() => {
    interfaceMode.set('full');
    navigate.mockClear();
  });

  it('gives every view a name in both languages and an icon', () => {
    const all = entries(store([{ id: 'w' }]));
    expect(names(store([{ id: 'w' }]))).toEqual(['Agents', 'Teams', 'Step lists', '-', 'Swarms', '-', 'Session history']);
    for (const entry of all) {
      if (entry.type === 'separator' || entry.type === 'label') continue;
      expect(entry.icon, entry.label).toBeDefined();
      expect(lookupRussian(entry.label), entry.label).toBeDefined();
    }
  });

  it('opens the history of the selected project, else of the first available folder', () => {
    const open = (of: WorkspaceStore) => {
      const last = entries(of).at(-1);
      if (last === undefined || last.type === 'separator' || last.type === 'label') throw new Error('No history entry.');
      last.onSelect();
      return navigate.mock.lastCall?.[0];
    };
    expect(open(store([{ id: 'a' }, { id: 'b' }], 'b'))).toEqual({ name: 'history', workspaceId: 'b' });
    expect(open(store([{ id: 'gone', missing: true }, { id: 'c' }]))).toEqual({ name: 'history', workspaceId: 'c' });
  });

  it('leaves out history without a project and starts no group with a line', () => {
    expect(names(store([]))).toEqual(['Agents', 'Teams', 'Step lists', '-', 'Swarms']);
    interfaceMode.set('simple');
    expect(names(store([]))).toEqual([]);
    expect(names(store([{ id: 'w' }]))[0]).not.toBe('-');
  });
});
