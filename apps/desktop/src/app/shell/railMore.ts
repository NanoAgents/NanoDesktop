import Bot from '@lucide/svelte/icons/bot';
import Info from '@lucide/svelte/icons/info';
import ListChecks from '@lucide/svelte/icons/list-checks';
import Network from '@lucide/svelte/icons/network';
import ScrollText from '@lucide/svelte/icons/scroll-text';
import UsersRound from '@lucide/svelte/icons/users-round';
import type { MenuEntry } from '../../lib/ui';
import { pipelineSectionAvailable, remoteMode } from '../nano/remoteMode';
import { remotePhone } from '../nano/remotePhone.svelte';
import type { WorkspaceStore } from '../workspaceStore.svelte';
import { interfaceMode } from './interfaceMode.svelte';

interface Actions {
  t: (key: string) => string;
  go: (action: () => void) => void;
  onAccess: () => void;
}

const LIBRARY = [
  { section: 'agents', label: 'Agents', icon: Bot },
  { section: 'teams', label: 'Teams', icon: UsersRound },
  { section: 'pipelines', label: 'Step lists', icon: ListChecks },
] as const;

/** The views without a rail entry of their own; also the phone's More panel. */
export function railMore(store: WorkspaceStore, { t, go, onAccess }: Actions): MenuEntry[] {
  const groups: MenuEntry[][] = [
    interfaceMode.hides('library') ? [] : LIBRARY.filter(({ section }) => pipelineSectionAvailable(section)).map(({ section, label, icon }) => ({
      label: t(label),
      icon,
      onSelect: () => go(() => store.navigate({ name: 'pipelines', section })),
    })),
  ];
  if (!interfaceMode.hides('swarm') && !remoteMode) {
    groups.push([{ label: t('Swarms'), icon: Network, onSelect: () => go(() => store.navigate({ name: 'swarm' })) }]);
  }
  // Session history of the current project, else the first available folder (same rule as the palette).
  const workspaceId = store.selectedWorkspaceId || (store.catalog.workspaces.find((item) => !item.missing)?.id ?? '');
  if (workspaceId && !interfaceMode.hides('history')) {
    groups.push([{ label: t('Session history'), icon: ScrollText, onSelect: () => go(() => store.navigate({ name: 'history', workspaceId })) }]);
  }
  if (remoteMode) groups.push([{ label: t(remotePhone?.current ? 'About this connection' : 'Remote access details'), icon: Info, onSelect: () => go(onAccess) }]);
  return groups.filter((group) => group.length).flatMap((group, index) => (index ? [{ type: 'separator' as const }, ...group] : group));
}
