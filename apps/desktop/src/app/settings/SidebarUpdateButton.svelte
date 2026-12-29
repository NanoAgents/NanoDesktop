<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Download from '@lucide/svelte/icons/download';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import { t } from '../../features/locale/language';
  import { appUpdateHost, type AppUpdateClient } from '../../host-api/appUpdateClient';
  import { Button, Dialog, Tooltip, toasts } from '../../lib/ui';
  import { AppUpdates, progressPercent } from './appUpdates.svelte';

  interface Props {
    /** Test seam; the desktop uses the transport-backed client. */
    client?: AppUpdateClient;
    /** Test seam: state that already loaded. */
    updates?: AppUpdates;
  }
  let { client = appUpdateHost, updates: provided = undefined }: Props = $props();
  const updates = untrack(() => provided ?? new AppUpdates(client));
  let confirming = $state(false);

  const status = $derived(updates.status);
  const offer = $derived(status?.available ?? undefined);
  const phase = $derived(status?.phase ?? 'idle');
  const working = $derived(phase === 'downloading' || phase === 'installing' || phase === 'restarting');
  const percent = $derived(phase === 'downloading' ? progressPercent(updates.progress) : undefined);
  /** Shown only while there is something to do: an offer, an install in progress or a restart. */
  const shown = $derived(updates.visible && (offer !== undefined || working || phase === 'restart-required'));
  const label = $derived.by(() => {
    if (phase === 'restart-required') return $t('Restart to update');
    if (phase === 'downloading') return percent === undefined ? $t('Downloading the update') : $t('Downloading the update, {0}%', [String(percent)]);
    if (working) return $t('Installing the update');
    return $t('Update to Nano Desktop {0}', [offer?.version ?? '']);
  });

  onMount(() => {
    if (updates.status === undefined) void updates.load();
    return () => updates.dispose();
  });

  function reportFailure(): void {
    if (updates.error) toasts.error($t('Could not update Nano Desktop'), $t(updates.error));
  }

  async function activate(): Promise<void> {
    if (phase === 'restart-required') {
      if (!(await updates.restart())) reportFailure();
      return;
    }
    if (!working && offer !== undefined) confirming = true;
  }

  async function confirmInstall(): Promise<void> {
    const version = offer?.version;
    confirming = false;
    if (version !== undefined && !(await updates.install(version))) reportFailure();
  }
</script>

{#if shown}
  <Tooltip content={label} side="top">
    {#snippet trigger(props)}
      <button
        {...props}
        type="button"
        class="update"
        class:update--working={working}
        aria-label={label}
        aria-disabled={working || undefined}
        onclick={() => void activate()}
      >
        {#if phase === 'restart-required'}<RotateCcw size={14} />{:else}<Download size={14} />{/if}
        {#if working}
          <!-- SVG attributes rather than inline styles; an unknown size turns a short arc. -->
          <svg class="ring" class:ring--spin={percent === undefined} viewBox="0 0 26 26" aria-hidden="true">
            <circle class="ring__track" cx="13" cy="13" r="12" />
            <circle class="ring__value" cx="13" cy="13" r="12" pathLength="100" stroke-dasharray="{percent ?? 25} 100" transform="rotate(-90 13 13)" />
          </svg>
        {/if}
      </button>
    {/snippet}
  </Tooltip>
{/if}

<Dialog
  bind:open={confirming}
  size="sm"
  title={$t('Install Nano Desktop {0}?', [offer?.version ?? ''])}
  description={$t('Running chats and pipeline steps stop, and Nano Desktop restarts.')}
  closeLabel={$t('Close')}
>
  <p class="muted">{$t('Finish or copy any message you are writing first.')}</p>
  {#snippet footer()}
    <Button onclick={() => (confirming = false)}>{$t('Cancel')}</Button>
    <Button variant="primary" onclick={() => void confirmInstall()}>
      {#snippet leading()}<Download />{/snippet}
      {$t('Download and restart')}
    </Button>
  {/snippet}
</Dialog>

<style>
  .update {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 26px;
    height: 26px;
    margin: 0 3px;
    padding: 0;
    border: 0;
    border-radius: var(--piui-radius-full);
    background: var(--piui-text);
    color: var(--piui-bg-raised);
    transition: background-color var(--piui-duration-fast) var(--piui-ease-out);
  }
  .update:hover {
    background: color-mix(in srgb, var(--piui-text) 86%, var(--piui-bg-raised));
  }
  .update:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 2px;
  }
  .update--working {
    position: relative;
    cursor: default;
  }
  .ring {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    fill: none;
    stroke-width: 2.5;
    pointer-events: none;
  }
  .ring__track {
    stroke: var(--piui-border-strong);
  }
  .ring__value {
    stroke: var(--piui-accent);
  }
  .ring--spin {
    animation: update-spin 1s linear infinite;
  }
  @keyframes update-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .ring--spin {
      animation: none;
    }
  }
  .muted {
    margin: 0;
    color: var(--piui-text-muted);
  }
</style>
