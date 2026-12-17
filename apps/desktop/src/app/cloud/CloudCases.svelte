<script lang="ts">
  import { onMount, tick } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import FileText from '@lucide/svelte/icons/file-text';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import type { NanoCloudCaseCardV1, NanoCloudCaseDetailV1 } from '../../../../../contracts/nano-cloud-cases-v1';
  import type { WorkStatusV1 } from '../../../../../contracts/work-status-v1';
  import { language, t } from '../../features/locale/language';
  import { cloudCaseClient } from '../../host-api/nanoCloudCases';
  import { nanoCloudError, NANO_CLOUD_ERROR_COPY } from '../../host-api/nanoCloudErrors';
  import { Button, EmptyState, IconButton, Skeleton } from '../../lib/ui';
  import { requestFence } from '../../shared/location/workLocation';
  import WorkStatus from '../../shared/work/WorkStatus.svelte';
  import type { WorkLocationStore } from '../location/locationStore.svelte';

  let { owner, workspaceName }: { owner: WorkLocationStore; workspaceName: string | undefined } = $props();
  let cards = $state.raw<readonly NanoCloudCaseCardV1[]>([]);
  let detail = $state.raw<NanoCloudCaseDetailV1 | undefined>();
  let issue = $state<string | undefined>();
  let loading = $state(true);
  let opening = $state(false);
  let heading = $state<HTMLElement>();
  let mounted = false;
  let sequence = 0;
  const client = cloudCaseClient(() => {
    const fence = owner.cloudFence;
    return mounted && owner.casesShown && owner.canReadCases && fence
      ? requestFence(fence, owner.cloudOwnerGeneration) : undefined;
  });

  const label = (state: string) => {
    switch (state) {
      case 'queued': return 'Queued';
      case 'running': return 'Running';
      case 'review': return 'Needs review';
      case 'stopped': return 'Stopped';
      case 'failed': return 'Failed';
      case 'approved': return 'Approved';
      case 'returned': return 'Returned for revision';
      default: return 'Check status in the web app';
    }
  };

  const activity = (action: string) => {
    switch (action) {
      case 'created': return 'Case created';
      case 'started': return 'Calculation started';
      case 'draft-ready': return 'Draft ready for review';
      case 'approve': return 'Approved';
      case 'reject': return 'Returned for revision';
      case 'transfer': return 'Case handed over';
      case 'return': return 'Case returned to its owner';
      case 'access-changed': return 'Access updated';
      case 'stop': return 'Stopped';
      case 'retry': return 'Calculation requested again';
      case 'replace': return 'Source files updated';
      case 'comment': return 'Comment added';
      case 'publish': return 'Published';
      case 'unpublish': return 'Publication withdrawn';
      default: return 'Case updated';
    }
  };

  function status(state: string): WorkStatusV1 {
    const states: Record<string, WorkStatusV1['state']> = {
      queued: 'pending', running: 'running', review: 'review', stopped: 'stopped',
      failed: 'failed', approved: 'completed', returned: 'waiting',
    };
    return { host: 'managed', state: Object.hasOwn(states, state) ? states[state]! : 'unknown', dependency: 'unknown' };
  }

  function date(value: string): string {
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? instant.toLocaleString($language, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  }

  function unavailable(error: unknown): void {
    const { code } = nanoCloudError(error);
    detail = undefined;
    cards = [];
    if (['stale-fence', 'workspace-not-found', 'profile-unavailable', 'sign-in-required', 'device-revoked'].includes(code)) {
      owner.refreshContext();
      return;
    }
    issue = code === 'not-found' ? 'This case is no longer available.'
      : code === 'invalid' ? 'The case changed. Refresh the list to continue.' : NANO_CLOUD_ERROR_COPY[code];
  }

  async function refresh(id?: string, focus = false): Promise<void> {
    if (!mounted || opening) return;
    const request = ++sequence;
    loading = true;
    issue = undefined;
    try {
      const answer = id ? await client.read(id) : await client.list();
      if (!mounted || request !== sequence) return;
      if ('card' in answer) detail = answer;
      else { cards = answer; detail = undefined; }
    } catch (error) {
      if (mounted && request === sequence) unavailable(error);
    } finally {
      if (mounted && request === sequence) {
        loading = false;
        if (focus) {
          await tick();
          if (mounted && request === sequence) heading?.focus();
        }
      }
    }
  }

  async function openInCloud(id: string): Promise<void> {
    if (!mounted || loading || opening || detail?.card.id !== id) return;
    opening = true;
    try {
      await client.open('business', id);
    } catch (error) {
      if (mounted) unavailable(error);
    } finally {
      opening = false;
    }
  }

  onMount(() => {
    mounted = true;
    void refresh();
    const resume = () => { if (!loading && !opening) void refresh(detail?.card.id); };
    window.addEventListener('focus', resume);
    return () => {
      mounted = false;
      window.removeEventListener('focus', resume);
    };
  });
</script>

<section class="cases" aria-labelledby="case-heading">
  <header>
    {#if detail}
      <IconButton label={$t('Company cases')} onclick={() => void refresh(undefined, true)} disabled={opening}><ArrowLeft size={16} /></IconButton>
    {/if}
    <div>
      {#if workspaceName}<p>{workspaceName}</p>{/if}
      <h1 id="case-heading" bind:this={heading} tabindex="-1">{detail?.card.title ?? $t('Company cases')}</h1>
    </div>
    <IconButton label={$t('Refresh cases')} disabled={loading || opening} onclick={() => void refresh(detail?.card.id)}><RefreshCw size={16} /></IconButton>
  </header>
  {#if loading}
    <div role="status" aria-label={$t('Reading Nano Cloud…')}><Skeleton lines={5} /></div>
  {:else if issue}
    <p role="alert">{$t(issue)}</p>
    <Button size="sm" onclick={() => void refresh()}>{$t('Refresh cases')}</Button>
  {:else if detail}
    {@const current = detail}
    <div class="facts">
      <WorkStatus status={status(current.card.state)} />
      <p>{$t('Revision {0}', [current.card.revision])} · {$t(label(current.card.state))}</p>
      <Button variant={current.card.canDecide ? 'primary' : 'secondary'} loading={opening} onclick={() => void openInCloud(current.card.id)}>
        <ExternalLink size={15} />{$t(current.card.canDecide ? 'Review in Nano Cloud' : 'Open case in Nano Cloud')}
      </Button>
    </div>
    {#if current.question}<p class="question">{current.question}</p>{/if}
    {#if current.summary}
      {@const report = current.summary}
      <h2>{$t('Reconciliation')}</h2>
      <dl>
        <dt>{$t('Billed')}</dt><dd>{report.billed} {report.currency}</dd>
        <dt>{$t('Verified charges')}</dt><dd>{report.verifiedBilled} {report.currency}</dd>
        <dt>{$t('Expected charges')}</dt><dd>{report.expected} {report.currency}</dd>
        <dt>{$t('Difference')}</dt><dd>{report.difference} {report.currency}</dd>
        <dt>{$t('Unresolved items')}</dt><dd>{report.unresolved}</dd>
      </dl>
    {/if}
    {#if current.files.length}
      <h2>{$t('Case files')}</h2>
      <ul>
        {#each current.files as file}
          <li><FileText size={16} /><span>{file.name}</span><small>{$t('Revision {0}', [file.revision])}</small></li>
        {/each}
      </ul>
    {/if}
    <h2>{$t('Case history')}</h2>
    <ol>
      {#each current.history as item}
        <li><span>{$t(activity(item.action))}</span><small>{$t('Revision {0}', [item.revision])} · {date(item.atUtc)}</small></li>
      {/each}
    </ol>
    {#if current.receiptId}<p>{$t('Receipt')} · <bdi>{current.receiptId}</bdi></p>{/if}
  {:else if cards.length === 0}
    <EmptyState title={$t('No company cases available')} />
  {:else}
    <ul>
      {#each cards as item (item.id)}
        <li>
          <button type="button" onclick={() => void refresh(item.id, true)}>
            <span><strong>{item.title}</strong><small>{$t(label(item.state))} · {date(item.updatedAtUtc)}</small></span>
            <ChevronRight size={16} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .cases {
    height: 100%;
    overflow-y: auto;
    width: min(100%, 780px);
    margin-inline: auto;
    box-sizing: border-box;
    padding: var(--piui-space-5);
    overflow-wrap: anywhere;
  }
  header, .facts, li, button { display: flex; align-items: center; gap: var(--piui-space-3); }
  header { margin-bottom: var(--piui-space-4); }
  header div, span { flex: 1; min-width: 0; }
  h1, h2, p, dd { margin: 0; }
  h1 { font-size: var(--piui-text-xl); }
  h2 { margin-top: var(--piui-space-6); font-size: var(--piui-text-md); }
  small, p { display: block; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .facts, li { flex-wrap: wrap; }
  .facts > p { margin-right: auto; }
  .question { padding-block: var(--piui-space-3); font-size: inherit; color: inherit; white-space: pre-wrap; }
  dl { display: grid; grid-template-columns: 1fr auto; gap: var(--piui-space-2); }
  dd { font-variant-numeric: tabular-nums; text-align: right; }
  ol, ul { list-style: none; padding: 0; }
  li { border-bottom: 1px solid var(--piui-border); padding: var(--piui-space-2) 0; }
  button { width: 100%; color: inherit; background: transparent; padding: var(--piui-space-2); border: 0; border-radius: var(--piui-radius-sm); text-align: left; }
  button:hover { background: var(--piui-hover); }
  button:focus-visible { outline: 2px solid var(--piui-focus); }
</style>
