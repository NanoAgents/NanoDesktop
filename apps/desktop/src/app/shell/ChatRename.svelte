<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { t } from '../../features/locale/language';
  import type { WorkspaceSession } from '../../../../../contracts/workspace-v15';
  import { useWorkspace } from './context';

  interface Props {
    session: WorkspaceSession;
    onDone: (restoreFocus: boolean) => void;
    onBusyChange: (busy: boolean) => void;
  }
  let { session, onDone, onBusyChange }: Props = $props();
  const store = useWorkspace();

  let draft = $state(untrack(() => session.title));
  let error = $state('');
  let busy = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;

  function focusInput(): void {
    if (!alive || !input) return;
    input.focus();
    input.select();
  }

  $effect(() => {
    focusInput();
    focusTimer = setTimeout(focusInput, 0);
    return () => {
      alive = false;
      clearTimeout(focusTimer);
    };
  });

  function cancel(restoreFocus: boolean): void {
    if (busy) return;
    clearTimeout(focusTimer);
    onDone(restoreFocus);
  }

  async function save(): Promise<void> {
    if (busy) return;
    if (draft.trim() === session.title) {
      cancel(true);
      return;
    }
    busy = true;
    onBusyChange(true);
    error = '';
    const failure = await store.renameChat(session.id, draft);
    busy = false;
    onBusyChange(false);
    if (!alive) return;
    if (failure === undefined) {
      clearTimeout(focusTimer);
      onDone(true);
    } else {
      error = failure;
      await tick();
      if (alive) focusInput();
    }
  }
</script>

<div class="chat chat--renaming">
  <input
    bind:this={input}
    bind:value={draft}
    class="chat__rename-input"
    aria-label={$t('Chat title')}
    aria-invalid={error ? 'true' : undefined}
    aria-describedby={error ? `chat-rename-error-${session.id}` : undefined}
    maxlength="120"
    disabled={busy}
    onkeydown={(event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        void save();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancel(true);
      }
    }}
    onblur={(event) => {
      if (busy) return;
      const next = event.relatedTarget;
      if (next instanceof Node && !(event.currentTarget.closest('li')?.contains(next))) cancel(false);
    }}
  />
</div>
{#if error}
  <p class="chat__rename-error" id={`chat-rename-error-${session.id}`} role="alert">{$t(error)}</p>
{/if}

<style>
  .chat--renaming {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    width: 100%;
    height: 28px;
    padding: 0 4px;
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    text-align: left;
  }
  .chat--renaming:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  :global(.chats > li:has(> .chat__toggle)) > .chat--renaming {
    padding-right: 52px;
  }
  .chat__rename-input {
    width: 100%;
    height: 24px;
    padding: 0 var(--piui-space-1);
    border: 1px solid var(--piui-focus);
    border-radius: var(--piui-radius-xs);
    background: var(--piui-bg-raised);
    color: var(--piui-text);
    font: inherit;
    outline: none;
  }
  .chat__rename-error {
    margin: 2px 0;
    padding: 0 var(--piui-space-2);
    color: var(--piui-danger);
    font-size: var(--piui-text-xs);
    line-height: var(--piui-leading-tight);
  }
</style>
