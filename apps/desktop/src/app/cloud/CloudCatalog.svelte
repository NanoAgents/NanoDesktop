<script lang="ts">
  import { onDestroy } from 'svelte';
  import Bot from '@lucide/svelte/icons/bot';
  import Clock from '@lucide/svelte/icons/clock';
  import ListChecks from '@lucide/svelte/icons/list-checks';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import Workflow from '@lucide/svelte/icons/workflow';
  import { Dialog, Skeleton } from '../../lib/ui';
  import type { CatalogDestinationV1 } from '../../../../../contracts/nano-cloud-schedules-v3';
  import WorkLine from '../../shared/catalog/WorkLine.svelte';
  import { language, t } from '../../features/locale/language';
  import { mountWorkCatalog } from '../../shared/catalog/workCatalog';
  import { nanoCloudError } from '../../host-api/nanoCloudErrors';
  import { NEW_CONVERSATION } from './cloudDrafts';
  import { cloudErrorCopy, type CloudConversations, type CloudCatalog } from './cloudConversations.svelte';
  import { catalogRows, insertSkill, type CatalogPage, type CatalogRow } from './cloudCatalog';

  let { cloud, catalog, conversation, attachments, locked, onPick }: {
    cloud: CloudConversations;
    catalog: CloudCatalog;
    conversation: string;
    attachments: boolean;
    locked: boolean;
    onPick: () => void;
  } = $props();
  let page = $state<CatalogPage>();
  let rows = $state.raw<readonly CatalogRow[]>([]);
  let issue = $state<string>();
  let loading = $state(false);
  let opening = $state(false);
  let launchIssue = $state<string>();
  let sequence = 0;
  let selectedForRead = $state<number | undefined>();
  const isNew = $derived(conversation === NEW_CONVERSATION);
  const agentId = $derived(cloud.agentId(conversation));
  const current = $derived(cloud.selectedAgent);
  const labels = { agents: 'Choose a cloud agent', skills: 'Cloud skills', tasks: 'Cloud tasks', schedules: 'Cloud schedules' };
  const lockedSelection = $derived(locked || attachments || cloud.rich?.temporaryActive || cloud.rich?.picking !== undefined
    || cloud.status(NEW_CONVERSATION)?.phase === 'unconfirmed');

  function close(): void {
    sequence++;
    page = undefined;
    issue = undefined;
    rows = [];
    loading = false;
  }
  onDestroy(() => { sequence++; });

  async function show(kind: CatalogPage): Promise<void> {
    const ticket = ++sequence;
    page = kind;
    launchIssue = undefined;
    loading = true;
    issue = undefined;
    rows = [];
    selectedForRead = agentId;
    try {
      const result = await catalogRows(catalog, kind, selectedForRead, $language, $t);
      if (sequence === ticket && catalog === cloud.catalog) rows = result;
    } catch (error) {
      if (sequence === ticket && catalog === cloud.catalog) {
        const code = nanoCloudError(error).code;
        issue = cloudErrorCopy(code);
        cloud.catalogFailed(catalog, code);
      }
    } finally {
      if (sequence === ticket) loading = false;
    }
  }

  function canOpen(destination: CatalogDestinationV1): boolean {
    if (!catalog.open) return false;
    if (catalog.canOpen) return catalog.canOpen(destination);
    return destination === 'graphs' ? !!catalog.schedulesV2 : true;
  }

  const hasLaunchAction = $derived(
    page === 'skills' ? canOpen('skills')
      : page === 'tasks' ? canOpen('tasks')
      : page === 'schedules' ? canOpen('schedule') || canOpen('graphs')
      : false,
  );

  async function open(destination: CatalogDestinationV1): Promise<void> {
    if (opening || !canOpen(destination) || !catalog.open || cloud.catalog !== catalog) return;
    const ticket = sequence;
    opening = true;
    launchIssue = undefined;
    try {
      await catalog.open(destination);
    } catch (error) {
      const code = nanoCloudError(error).code;
      if (sequence === ticket && catalog === cloud.catalog) launchIssue = cloudErrorCopy(code);
      cloud.catalogFailed(catalog, code);
    } finally {
      opening = false;
    }
  }

  function pick(row: CatalogRow): void {
    if (catalog !== cloud.catalog || locked || selectedForRead !== agentId || !rows.includes(row)) return;
    if (row.agent && isNew) {
      if (lockedSelection || rows.some(other => other !== row && other.agent?.id === row.agent?.id)
        || !cloud.selectAgent(catalog, row.agent)) return;
    } else if (row.skill && cloud.canSend(conversation)) {
      cloud.setDraft(conversation, insertSkill(row.skill, cloud.draft(conversation)));
    } else return;
    close();
    onPick();
  }

  /** The pipelines of this owner in the main window; a schedule's own pipeline when named. */
  function openGraphs(draftId: string | undefined = undefined): void {
    if (catalog !== cloud.catalog || cloud.graphs === undefined) return;
    close();
    // The composer leaves the screen: its focus is not asked for (`onPick`).
    cloud.open({ name: 'graphs' }, draftId);
  }

  function attach(target: HTMLElement, kind: CatalogPage) {
    const mounted = mountWorkCatalog(target, { contractVersion: 1, kind, search: $t('Filter this list'), empty: $t('No matches') });
    return { destroy: () => mounted.dispose() };
  }
</script>

<div class="catalog-actions">
  {#if isNew && catalog.agents}
    <button type="button" disabled={lockedSelection} title={$t('Choose a cloud agent')} onclick={() => void show('agents')}>
      <Bot size={15} /><span>{current?.name ?? $t('Main agent')}</span>
    </button>
  {/if}
  {#if catalog.skills && agentId !== undefined && (agentId === 0 || catalog.agents)}
    <button type="button" disabled={locked} onclick={() => void show('skills')}><Sparkles size={15} />{$t('Skills')}</button>
  {/if}
  {#if catalog.tasks}
    <button type="button" onclick={() => void show('tasks')}><ListChecks size={15} />{$t('Tasks')}</button>
  {/if}
  {#if catalog.schedules || catalog.schedulesV2}
    <button type="button" onclick={() => void show('schedules')}><Clock size={15} />{$t('Schedule')}</button>
  {/if}
</div>

{#if page}
  <Dialog open title={$t(labels[page])} closeLabel={$t('Close')} onOpenChange={(next) => { if (!next) close(); }}>
    {#if page === 'schedules' && cloud.graphs}
      <div class="catalog-actions">
        <button type="button" onclick={() => openGraphs()}><Workflow size={15} />{$t('Open cloud pipelines here')}</button>
      </div>
    {/if}
    {#if hasLaunchAction}
      <div class="catalog-actions">
        {#if page === 'skills' && canOpen('skills')}
          <button type="button" title={$t('Opens in a separate cloud window')} disabled={opening} onclick={() => void open('skills')}>{$t('Open skill settings')}</button>
        {:else if page === 'tasks' && canOpen('tasks')}
          <button type="button" title={$t('Opens in a separate cloud window')} disabled={opening} onclick={() => void open('tasks')}>{$t('Open task board')}</button>
        {:else if page === 'schedules'}
          {#if canOpen('schedule')}
            <button type="button" title={$t('Opens in a separate cloud window')} disabled={opening} onclick={() => void open('schedule')}>{$t('Manage schedules')}</button>
          {/if}
          {#if canOpen('graphs')}
            <button type="button" title={$t('Opens in a separate cloud window')} disabled={opening} onclick={() => void open('graphs')}>{$t('Open cloud graphs')}</button>
          {/if}
        {/if}
      </div>
      {#if launchIssue}<p role="alert">{$t(launchIssue)}</p>{/if}
    {/if}
    {#if loading}
      <Skeleton lines={4} />
    {:else if issue}
      <p role="alert">{$t(issue)}</p>
      <button type="button" class="catalog-retry" onclick={() => { if (page) void show(page); }}>{$t('Retry')}</button>
    {:else if !rows.length}
      <p class="catalog-info">{$t('Nothing to show here yet.')}</p>
    {:else}
      <div data-nano-catalog="scope">
        {#key $language}
          <div use:attach={page}></div>
        {/key}
        {#if page === 'skills'}
          <p class="catalog-info">{$t('Choose a skill to add it to your draft. You decide when to send.')}</p>
        {:else if page === 'agents'}
          <p class="catalog-info">{$t('Each agent has a separate draft. Extra agent drafts stay in this window only.')}</p>
        {/if}
        <ul class="catalog-list">
          {#each rows as row (row)}
            <li data-catalog-row={[row.title, row.detail, row.sourceLabel, row.graph?.draftId, row.graph?.id].filter(Boolean).join(' ')}>
              {#if row.agent || row.skill}
                <button type="button" data-catalog-action="choose" aria-current={row.agent && row.agent.id === agentId ? 'true' : undefined}
                        disabled={locked || selectedForRead !== agentId || (!!row.agent && !!lockedSelection)} onclick={() => pick(row)}>
                  {#if row.line}
                    <WorkLine line={row.line} />
                  {:else}
                    <strong><span data-choice-label>{row.title}</span><span data-choice-suffix></span></strong>
                    {#if row.detail}<small>{row.detail}</small>{/if}
                  {/if}
                </button>
              {:else}
                <div>
                  {#if row.sourceLabel}<small>{row.sourceLabel}</small>{/if}
                  {#if row.line}
                    <WorkLine line={row.line} />
                  {:else}
                    <strong>{row.title}</strong>
                    <small>{row.detail}</small>
                  {/if}
                  {#if row.graph}
                    <details>
                      <summary>{$t('Schedule details')}</summary>
                      <dl>
                        <dt>{$t('Graph ID')}</dt><dd><bdi>{row.graph.draftId}</bdi></dd>
                        <dt>{$t('Schedule ID')}</dt><dd><bdi>{row.graph.id}</bdi></dd>
                        {#if row.graph.timeZone}
                          <dt>{$t('Schedule time zone')}</dt><dd><bdi>{row.graph.timeZone}</bdi></dd>
                        {/if}
                      </dl>
                    </details>
                    {#if cloud.graphs}
                      {@const draftId = row.graph.draftId}
                      <button type="button" class="catalog-open" onclick={() => openGraphs(draftId)}>{$t('Open this pipeline')}</button>
                    {/if}
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  </Dialog>
{/if}

<style>
  .catalog-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--piui-space-1); margin: 0 0 var(--piui-space-2); }
  .catalog-actions button, .catalog-retry {
    display: inline-flex;
    align-items: center;
    gap: var(--piui-space-1);
    max-width: 100%;
    min-height: 2rem;
    padding: .3rem .6rem;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-1);
    color: inherit;
    font-size: var(--piui-text-sm);
  }
  .catalog-actions span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .catalog-list .catalog-open {
    width: fit-content;
    padding: .3rem .6rem;
    border: 1px solid var(--piui-border);
    font-size: var(--piui-text-sm);
  }
  .catalog-info { margin: var(--piui-space-2) 0; font-size: var(--piui-text-sm); }
  .catalog-list { padding: 0; margin: var(--piui-space-2) 0 0; list-style: none; }
  .catalog-list li + li { border-top: 1px solid var(--piui-border); }
  .catalog-list li > div, .catalog-list button {
    width: 100%;
    padding: .7rem;
    display: grid;
    gap: .25rem;
    color: inherit;
    background: transparent;
    border: 0;
    border-radius: var(--piui-radius-md);
    text-align: left;
    overflow-wrap: anywhere;
  }
  .catalog-list small { font-size: var(--piui-text-sm); color: var(--piui-text-secondary); }
  .catalog-list details { font-size: var(--piui-text-sm); }
  .catalog-list summary { cursor: pointer; width: fit-content; }
  .catalog-list dl, .catalog-list dd { margin: 0; }
  .catalog-list dt { color: var(--piui-text-secondary); margin-top: var(--piui-space-2); }
  button:not(:disabled) { cursor: pointer; }
  button:disabled { opacity: .6; }
  button:not(:disabled):hover, .catalog-list button[aria-current] { background: var(--piui-surface-2); }
</style>
