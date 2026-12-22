<script lang="ts">
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import PanelLeft from '@lucide/svelte/icons/panel-left';
  import Folder from '@lucide/svelte/icons/folder';
  import X from '@lucide/svelte/icons/x';
  import { remotePhone } from '../nano/remotePhone.svelte';
  import SquarePen from '@lucide/svelte/icons/square-pen';
  import Search from '@lucide/svelte/icons/search';
  import InboxIcon from '@lucide/svelte/icons/inbox';
  import Workflow from '@lucide/svelte/icons/workflow';
  import CirclePlay from '@lucide/svelte/icons/circle-play';
  import AlarmClock from '@lucide/svelte/icons/alarm-clock';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import PanelLeftOpen from '@lucide/svelte/icons/panel-left-open';
  import Globe from '@lucide/svelte/icons/globe';
  import { language, t } from '../../features/locale/language';
  import { IconButton, StatusDot, toasts, type MenuEntry } from '../../lib/ui';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { remoteMode, pipelineSectionAvailable } from '../nano/remoteMode';
  import { desktopAvailable, hostInvoke, hostRemote } from '../../host-api/transport';
  import { SITE_BROWSER_OPEN } from '../../../../../contracts/site-browser-v1';
  import { useWorkspace } from './context';
  import { interfaceMode } from './interfaceMode.svelte';
  import { railCurrent, type RailItem } from './navRail';
  import { railMore } from './railMore';

  interface Props {
    onSearch: () => void;
    phonePanel?: 'sessions' | 'projects' | 'more';
    onPanel?: (panel: 'sessions' | 'projects' | 'more') => void;
    paletteOpen: boolean;
    cloudShown?: boolean;
    onNavigate?: () => void;
    /** The sidebar is hidden: the first control brings it back. */
    sidebarHidden?: boolean;
    onShowSidebar?: () => void;
  }
  let { onSearch, cloudShown = false, phonePanel, onPanel = () => {}, paletteOpen, onNavigate = () => {}, sidebarHidden = false, onShowSidebar = undefined }: Props = $props();
  const store = useWorkspace();
  const siteBrowserAvailable = !hostRemote && typeof navigator !== 'undefined'
    && (!desktopAvailable || /^(Win|Linux)/.test(navigator.platform));

  // The optional Nano account: read once after first paint, never before.
  $effect(() => nanoAccount.startLater());

  /** Bumped to retry the lazy work-location chunk after a failed load. */
  let accessOpen = $state(false);
  let locationAttempt = $state(0);
  const current = $derived(cloudShown ? undefined : railCurrent(store.route));
  const inboxCount = $derived(store.inboxApprovals.length);
  let lastChatId = $state('');
  $effect(() => {
    if (!remoteMode) return;
    if (store.route.name === 'chat') lastChatId = store.route.sessionId;
    else if (store.route.name === 'home') lastChatId = '';
  });
  function resumeChat(): void {
    onNavigate();
    if (store.route.name === 'chat' || store.route.name === 'home') return;
    if (lastChatId && store.catalog.sessions.some(s => s.id === lastChatId)) void store.openSession(lastChatId);
    else store.goHome();
  }
  const running = $derived(store.runningSessions.some((session) => session.runId));
  /** A paused run or a step that waits for a decision has no running agent, so any run keeps Runs in Simple. */
  const hasRuns = $derived(store.catalog.sessions.some((session) => session.runId));
  function go(action: () => void): void {
    action();
    onNavigate();
  }

  function openBrowser(): void {
    if (!desktopAvailable) {
      window.open('/browser.html', '_blank', 'noopener');
      return;
    }
    void hostInvoke<void>(SITE_BROWSER_OPEN, { language: $language })
      .catch(() => toasts.error($t('Could not open the browser.')));
  }

  interface Entry {
    id: RailItem;
    label: string;
    icon: typeof Search;
    shortcut: string | undefined;
    run: () => void;
  }

  const allItems = $derived<Entry[]>([
    { id: 'home', label: $t('New chat'), icon: SquarePen, shortcut: 'Mod+N', run: () => go(() => store.goHome()) },
    { id: 'search', label: $t('Search'), icon: Search, shortcut: 'Mod+K', run: onSearch },
    {
      id: 'inbox',
      label: inboxCount > 0 ? `${$t('Inbox')} ${$t('{0} waiting', [inboxCount])}` : $t('Inbox'),
      icon: InboxIcon,
      shortcut: 'Mod+Shift+I',
      run: () => go(() => store.navigate({ name: 'inbox' })),
    },
    { id: 'pipelines', label: $t('Pipelines'), icon: Workflow, shortcut: undefined, run: () => go(() => store.navigate({ name: 'pipelines', section: 'systems' })) },
    { id: 'runs', label: $t('Runs'), icon: CirclePlay, shortcut: undefined, run: () => go(() => store.navigate({ name: 'pipelines', section: 'runs' })) },
    { id: 'automations', label: $t('Automations'), icon: AlarmClock, shortcut: undefined, run: () => go(() => store.navigate({ name: 'pipelines', section: 'schedules' })) },
  ]);
  const items = $derived(allItems.filter(({ id }) => {
    // Simple keeps the entry of the open screen, and Runs once a pipeline has run.
    if (id !== current && (id === 'pipelines' || id === 'automations' || (id === 'runs' && !hasRuns)) && interfaceMode.hides(id)) return false;
    if (id === 'pipelines') return pipelineSectionAvailable('systems');
    if (id === 'runs') return pipelineSectionAvailable('runs');
    if (id === 'automations') return pipelineSectionAvailable('schedules');
    return true;
  }));

  const phoneItems = $derived(items.filter(item => item.id !== 'runs' && item.id !== 'automations'));
  const phoneCurrent = $derived(phonePanel === 'sessions' ? 'sessions'
    : phonePanel || accessOpen ? 'more' : paletteOpen ? 'search'
    : store.route.name === 'home' || store.route.name === 'chat' ? 'home'
    : store.route.name === 'inbox' ? 'inbox'
    : store.route.name === 'pipelines' && store.route.section === 'systems' ? 'pipelines' : 'more');

  /** The phone's More panel; the desktop menu is its own chunk. */
  const phoneMore = $derived<MenuEntry[]>(remotePhone?.current ? [
    { label: $t('Projects'), icon: Folder, onSelect: () => onPanel('projects') },
    ...items.filter(item => item.id === 'runs' || item.id === 'automations').map(item => ({ label: item.label, icon: item.icon, onSelect: item.run })),
    ...railMore(store, { t: $t, go, onAccess: () => (accessOpen = true) }),
  ] : []);
</script>

{#if remotePhone?.current}
  <nav class="remote-dock" aria-label={$t('Main navigation')} style:--sections={phoneItems.length + 1}>
    <button type="button" class="dock-button dock-sessions" class:active={phonePanel === 'sessions'}
      aria-label={$t('Session list')} aria-expanded={phonePanel === 'sessions'} aria-controls={phonePanel === 'sessions' ? 'remote-session-drawer' : undefined}
      data-remote-tab="sessions" onclick={() => onPanel('sessions')}><PanelLeft size={20} /></button>
    {#each phoneItems as item (item.id)}
      <button type="button" class="dock-button" data-remote-tab={item.id} class:active={phoneCurrent === item.id}
        aria-current={phoneCurrent === item.id ? 'page' : undefined} aria-label={item.id === 'home' ? $t('Chat') : item.label}
        onclick={item.id === 'home' ? resumeChat : item.id === 'search' ? () => go(onSearch) : item.run}>
        {#if item.id === 'home'}<MessageSquare size={23} />{:else}<item.icon size={23} />{/if}
        {#if item.id === 'inbox' && inboxCount > 0}<span class="rail__count" aria-hidden="true">{inboxCount}</span>{/if}
      </button>
    {/each}
    <button type="button" class="dock-button" data-remote-tab="more" class:active={phoneCurrent === 'more'}
      aria-label={$t('More')} aria-expanded={phonePanel === 'more'} aria-controls={phonePanel === 'more' ? 'remote-more' : undefined}
      onclick={() => onPanel('more')}><Ellipsis size={23} /></button>
  </nav>
  {#if phonePanel === 'more'}
    <section class="remote-more" id="remote-more" aria-labelledby="remote-more-title">
      <header><h2 id="remote-more-title" tabindex="-1" data-remote-panel-heading>{$t('More')}</h2>
        <button type="button" aria-label={$t('Close')} onclick={() => onPanel('more')}><X size={18} /></button>
      </header>
      {#each phoneMore as entry}
        {#if entry.type === 'separator'}<hr />
        {:else if entry.type !== 'label'}
          <button type="button" disabled={entry.disabled} onclick={entry.onSelect}>
            {#if entry.icon}<entry.icon size={17} />{/if}{entry.label}
          </button>
        {/if}
      {/each}
    </section>
  {/if}
{:else}
<nav class="rail" aria-label={$t('Main navigation')}>
  {#if sidebarHidden}
    <span class="rail__cell">
      <IconButton size="lg" label={$t('Show sidebar')} shortcut="Mod+B" tooltipSide="right" onclick={() => onShowSidebar?.()}>
        <PanelLeftOpen />
      </IconButton>
    </span>
  {/if}
  {#each items as item, index (item.id)}
    <!-- New chat, Search and Inbox are always there; what follows them is a group of its own. -->
    <span class="rail__cell" class:rail__group={index === 3}>
      <IconButton
        size="lg"
        label={item.label}
        shortcut={item.shortcut}
        tooltipSide="right"
        aria-current={current === item.id ? 'page' : undefined}
        onclick={item.run}
      >
        <item.icon />
      </IconButton>
      {#if item.id === 'inbox' && inboxCount > 0}
        <span class="rail__count" aria-hidden="true">{inboxCount > 99 ? '99+' : inboxCount}</span>
      {:else if item.id === 'runs' && running}
        <span class="rail__dot"><StatusDot status="running" /></span>
      {/if}
    </span>
  {/each}
  <!-- The menus are never needed at first paint; their own chunks keep the first-paint budget. -->
  <div class="rail__group">
    {#if siteBrowserAvailable && !store.safeMode && !interfaceMode.hides('browser')}
      <IconButton size="lg" label={$t('Browser')} tooltipSide="right" onclick={openBrowser}><Globe /></IconButton>
    {/if}
    {#await import('./RailMore.svelte') then more}
      <more.default {go} onAccess={() => (accessOpen = true)} />
    {:catch}<!-- The palette opens the same views. -->{/await}
  </div>
  {#if nanoAccount.canUseCloud && !remoteMode}
    <div class="rail__end">
      {#key locationAttempt}
        {#await import('../nano/WorkLocation.svelte') then location}
          <location.default {onNavigate} />
        {:catch}
          <IconButton size="lg" label={$t('Try again')} tooltipSide="right" onclick={() => (locationAttempt += 1)}><RefreshCw /></IconButton>
        {/await}
      {/key}
    </div>
  {/if}
</nav>
{/if}

{#if accessOpen}
  {#await import('../nano/RemoteAccessDetails.svelte') then details}
    <details.default bind:open={accessOpen} />
  {/await}
{/if}

<style>
  .rail {
    --piui-control-lg: 36px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--piui-space-1);
    height: 100%;
    min-height: 0;
    /* The first entry shares its center line with the headers beside it. */
    padding-top: 6px;
    overflow-y: auto;
    scrollbar-width: none;
    background: var(--piui-bg-raised);
    border-right: 1px solid var(--piui-border-subtle);
  }
  .rail__cell {
    position: relative;
    display: inline-flex;
    flex: none;
  }
  .rail__group {
    margin-top: var(--piui-space-3);
  }
  div.rail__group {
    display: grid;
    gap: var(--piui-space-1);
  }
  .rail :global(.icon-btn) {
    border-radius: var(--piui-radius-md);
  }
  .rail :global(.icon-btn svg) {
    width: 19px;
    height: 19px;
    stroke-width: 1.75;
  }
  .rail :global(.icon-btn[data-state='open']) {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .rail :global(.icon-btn[aria-current='page']) {
    background: var(--piui-selected-strong);
    color: var(--piui-accent);
  }
  .rail :global(.icon-btn:active) {
    background: var(--piui-pressed);
  }
  /* The rail is narrower than the default focus ring offset allows. */
  .rail :global(.icon-btn:focus-visible) {
    outline-offset: 1px;
  }
  .rail__count,
  .rail__dot {
    position: absolute;
    top: 0;
    right: 0;
    border-radius: var(--piui-radius-full);
    /* Cuts the mark out of the icon under it. */
    box-shadow: 0 0 0 2px var(--piui-bg-raised);
    pointer-events: none;
  }
  .rail__count {
    min-width: 16px;
    padding: 0 4px;
    background: var(--piui-action);
    color: var(--piui-action-ink);
    font-size: var(--piui-text-xs);
    font-weight: var(--piui-weight-semibold);
    line-height: 16px;
    text-align: center;
  }
  .rail__dot {
    top: 5px;
    right: 5px;
    display: inline-flex;
  }
  /* One row with the sidebar footer. */
  .rail__end {
    display: grid;
    place-content: center;
    flex: none;
    width: calc(100% - var(--piui-space-4));
    height: 49px;
    margin-top: auto;
    border-top: 1px solid var(--piui-border-subtle);
  }
</style>
