<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { BusinessSectionV1 } from '../../../../../contracts/nano-cloud-business-sections-v1';
  import Settings from '@lucide/svelte/icons/settings';
  import UserRoundPlus from '@lucide/svelte/icons/user-round-plus';
  import UsersRound from '@lucide/svelte/icons/users-round';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import SquarePen from '@lucide/svelte/icons/square-pen';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Workflow from '@lucide/svelte/icons/workflow';
  import { t, language } from '../../features/locale/language';
  import { Kbd, Skeleton, StatusDot } from '../../lib/ui';
  import { NANO_CLOUD_ERROR_COPY } from '../../host-api/nanoCloudErrors';
  import CloudSearchPanel from '../../shared/cloud-conversations/ui/CloudSearchPanel.svelte';
  import { relativeTime } from '../format';
  import type { CloudConversations } from './cloudConversations.svelte';

  interface Props {
    /** Undefined while the cloud owner loads. */
    cloud: CloudConversations | undefined;
    /** After a destination was opened (closes the narrow drawer). */
    onNavigate: () => void;
    onSettings?: () => void;
    /**
     * False while the cloud workbench shows another view than conversations:
     * then neither New conversation nor a conversation is the current page.
     */
    active?: boolean;
    /** The workbench's destinations, rendered after the primary actions. */
    destinations?: Snippet;
  }
  let { cloud, onNavigate, onSettings, active = true, destinations }: Props = $props();

  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  const sections = {
    knowledge: 'Case search',
    forms: 'Department forms',
    people: 'Company employees',
    usage: 'Usage and costs',
    devices: 'Company devices',
    audit: 'Company audit log',
  } as const satisfies Record<BusinessSectionV1, string>;
  const route = $derived(cloud?.route);
  const shortcuts = $derived(cloud?.shortcuts);
  const items = $derived(cloud?.conversations ?? []);
  // Search needs the owner's live policy; an owner without the rich family has none.
  const search = $derived(cloud?.rich?.search);
  // Only an owner whose context declares the pipelines and whose host serves them.
  const graphs = $derived(cloud?.graphs);
  const titleOf = (sessionId: string): string | undefined => cloud?.conversations.find((item) => item.id === sessionId)?.title?.trim() || undefined;

  function open(sessionId: string | undefined): void {
    if (cloud === undefined) return;
    cloud.open(sessionId === undefined ? { name: 'home' } : { name: 'conversation', sessionId });
    onNavigate();
  }

  function openGraphs(): void {
    if (cloud === undefined || graphs === undefined) return;
    cloud.open({ name: 'graphs' });
    onNavigate();
  }
</script>

<div class="cloud-nav">
  <div class="primary">
    <button type="button" class="nav-item nav-item--strong" disabled={!cloud?.bound} onclick={() => open(undefined)} aria-current={active && route?.name === 'home' ? 'page' : undefined}>
      <SquarePen size={16} />
      <span class="nav-item__label">{$t('New conversation')}</span>
      <Kbd keys="Mod+N" />
    </button>
    {#if graphs}
      <button type="button" class="nav-item" onclick={openGraphs} aria-current={active && route?.name === 'graphs' ? 'page' : undefined}>
        <Workflow size={16} />
        <span class="nav-item__label">{$t('Cloud pipelines')}</span>
      </button>
    {/if}
    {#if shortcuts}
      {#if shortcuts.available('new')}
        <button type="button" class="nav-item" disabled={!!shortcuts.opening} aria-busy={shortcuts.opening === 'new'}
          title={$t('Opens in a separate cloud window')} aria-describedby="cloud-assistant-scope" onclick={() => void shortcuts?.open('new')}>
          <UserRoundPlus size={16} />
          <span class="nav-item__label">{$t('Create assistant')}</span>
          <ExternalLink size={13} />
        </button>
        <!-- What sets it apart from New conversation, in the web's words; not an action of its own. -->
        <small id="cloud-assistant-scope" class="nav-note">{$t('Own role and access')}</small>
      {/if}
      {#if shortcuts.available('department')}
        <button type="button" class="nav-item" disabled={!!shortcuts.opening} aria-busy={shortcuts.opening === 'department'}
          title={$t('Opens in a separate cloud window')} onclick={() => void shortcuts?.open('department')}>
          <UsersRound size={16} />
          <span class="nav-item__label">{$t('Department assistants')}</span>
          <ExternalLink size={13} />
        </button>
      {/if}
      {#if shortcuts.sections.length}
        <div class="company-links" role="group" aria-label={$t('Company sections')}>
          {#each shortcuts.sections as page (page)}
            <button type="button" class="nav-item" disabled={!!shortcuts.opening}
              aria-busy={shortcuts.opening === page} title={$t('Opens in a separate cloud window')}
              aria-describedby={page === 'usage' ? 'cloud-usage-scope' : undefined}
              onclick={() => void shortcuts?.open(page)}>
              <span class="nav-item__label">{$t(sections[page])}</span>
              <ExternalLink size={13} />
            </button>
          {/each}
          {#if shortcuts.available('usage')}
            <small id="cloud-usage-scope">{$t('Employees see their own costs. Company reports require separate access.')}</small>
          {/if}
        </div>
      {/if}
      {#if shortcuts.issue}<p class="hint" role="alert">{$t(shortcuts.issue)}</p>{/if}
    {/if}
  </div>

  {@render destinations?.()}

  {#if search !== undefined}
    <div class="search">
      <CloudSearchPanel model={search} {titleOf} onOpen={(sessionId) => open(sessionId)} />
    </div>
  {/if}

  <div class="section-head">
    <span id="cloud-conversations-title">{$t('Conversations')}</span>
    {#if cloud?.bound}
      <button type="button" class="tiny-action" aria-label={$t('Refresh conversations')} disabled={cloud.listLoading} onclick={() => cloud.refreshList()}>
        <RefreshCw size={13} />
      </button>
    {/if}
  </div>

  <div class="tree">
    {#if cloud === undefined || !cloud.bound || (!cloud.listLoaded && cloud.listError === undefined)}
      <div class="loading"><Skeleton lines={4} height="14px" /></div>
    {:else if cloud.listError !== undefined && !cloud.listLoaded}
      <div class="hint" role="alert">
        <p>{$t(NANO_CLOUD_ERROR_COPY[cloud.listError])}</p>
        <button type="button" class="link" onclick={() => cloud.refreshList()}>{$t('Retry')}</button>
      </div>
    {:else if items.length === 0}
      <p class="hint">{$t('No conversations yet')}</p>
    {:else}
      <ul class="chats" aria-labelledby="cloud-conversations-title">
        {#each items as item (item.id)}
          {@const current = active && route?.name === 'conversation' && route.sessionId === item.id}
          {@const activity = cloud.activity(item.id)}
          {@const title = item.title?.trim() || $t('Untitled conversation')}
          <li>
            <button type="button" class="chat" class:chat--current={current} aria-current={current ? 'page' : undefined} title={title} onclick={() => open(item.id)}>
              <span class="chat__title">{title}</span>
              {#if activity}
                <StatusDot status={activity} label={activity === 'waiting' ? $t('Needs your decision') : $t('Running')} />
              {:else if item.lastActiveAtUtc}
                <span class="chat__time">{relativeTime(item.lastActiveAtUtc, $language, now)}</span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
  {#if onSettings}
    <button type="button" class="nav-item" onclick={onSettings}>
      <Settings size={16} />
      <span class="nav-item__label">{$t('Settings')}</span>
      <Kbd keys="Mod+," />
    </button>
  {/if}
</div>

<style>
  .cloud-nav {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  .primary {
    display: grid;
    gap: 1px;
    flex: none;
  }
  .company-links {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1px;
    border-top: 1px solid var(--piui-border);
    padding-top: var(--piui-space-1);
    margin-top: var(--piui-space-1);
  }
  .company-links .nav-item {
    gap: var(--piui-space-1);
    text-align: start;
    height: auto;
    min-height: 30px;
  }
  .company-links .nav-item__label {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .company-links small {
    grid-column: 1 / -1;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
    padding: 0 var(--piui-space-2) var(--piui-space-1);
  }
  .cloud-nav:has(.company-links) {
    overflow-y: auto;
  }
  .cloud-nav:has(.company-links) .tree {
    min-height: 30px;
  }
  .nav-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 30px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    text-align: left;
  }
  .nav-item:hover:not(:disabled) {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .nav-item[aria-busy='true'] {
    cursor: progress;
  }
  .nav-item[aria-current='page'] {
    background: var(--piui-selected);
    color: var(--piui-text);
  }
  .nav-item--strong {
    color: var(--piui-text);
    font-weight: var(--piui-weight-medium);
  }
  .nav-note {
    margin-top: -4px;
    padding: 0 var(--piui-space-2) var(--piui-space-1) calc(var(--piui-space-2) + 26px);
    color: var(--piui-text-faint);
    font-size: var(--piui-text-xs);
    overflow-wrap: anywhere;
  }
  .nav-item__label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nav-item :global(.kbd) {
    opacity: 0;
  }
  .nav-item:hover :global(.kbd),
  .nav-item:focus-visible :global(.kbd) {
    opacity: 1;
  }
  .search {
    margin-top: var(--piui-space-3);
    flex: none;
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 28px;
    margin-top: var(--piui-space-4);
    padding: 0 var(--piui-space-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
    font-weight: var(--piui-weight-semibold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    flex: none;
  }
  .tiny-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: var(--piui-radius-xs);
    background: transparent;
    color: var(--piui-text-muted);
  }
  .tiny-action:hover:not(:disabled) {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .tree {
    flex: 1;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    padding-bottom: var(--piui-space-3);
    scrollbar-width: thin;
  }
  .loading {
    padding: var(--piui-space-2);
  }
  .chats {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 1px;
    margin: 0;
    padding: 1px 0 4px;
    list-style: none;
  }
  .chat {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    width: 100%;
    height: 28px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    text-align: left;
  }
  .chat:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .chat--current {
    background: var(--piui-selected);
    color: var(--piui-text);
  }
  .chat__title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat__time {
    flex: none;
    color: var(--piui-text-faint);
    font-size: var(--piui-text-xs);
  }
  .hint {
    margin: 0;
    padding: var(--piui-space-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .hint p {
    margin: 0 0 var(--piui-space-2);
  }
  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--piui-accent);
  }
</style>
