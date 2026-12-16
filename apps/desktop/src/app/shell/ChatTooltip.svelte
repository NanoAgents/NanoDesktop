<script lang="ts">
  import Clock3 from '@lucide/svelte/icons/clock-3';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import type { WorkspaceSession } from '../../../../../contracts/workspace-v15';
  import { language } from '../../features/locale/language';
  import { placements } from '../worktrees/placements.svelte';
  import HarnessMark from './HarnessMark.svelte';
  import { harnessMeta } from '../harnessMeta';

  interface Props {
    session: WorkspaceSession;
    clipped: boolean;
    left: number;
    top: number;
  }
  let { session, clipped, left, top }: Props = $props();

  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });
  const worktree = $derived(placements.get(session.id)?.worktree);
  const updated = $derived(updatedLabel(session.updatedAt, $language, now));

  function updatedLabel(iso: string | undefined, locale: 'en' | 'ru', current: number): string {
    if (!iso) return '';
    const time = new Date(iso).getTime();
    if (!Number.isFinite(time)) return '';
    const tag = locale === 'ru' ? 'ru-RU' : 'en-US';
    const absolute = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }).format(time);
    const diff = time - current;
    const abs = Math.abs(diff);
    const relative = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' });
    let text: string;
    if (abs < 60_000) text = relative.format(0, 'second');
    else if (abs < 3_600_000) text = relative.format(Math.round(diff / 60_000), 'minute');
    else if (abs < 86_400_000) text = relative.format(Math.round(diff / 3_600_000), 'hour');
    else if (abs < 30 * 86_400_000) text = relative.format(Math.round(diff / 86_400_000), 'day');
    else if (abs < 365 * 86_400_000) text = relative.format(Math.round(diff / (30 * 86_400_000)), 'month');
    else text = relative.format(Math.round(diff / (365 * 86_400_000)), 'year');
    return `${absolute} · ${text}`;
  }
</script>

<div
  class="chat-tooltip"
  id="chat-tooltip"
  role="tooltip"
  style:left={`${left}px`}
  style:top={`${top}px`}
>
  {#if clipped}<div class="chat-tooltip__title">{session.title}</div>{/if}
  {#if updated}
    <div class="chat-tooltip__row">
      <Clock3 size={12} aria-hidden="true" />
      <time datetime={session.updatedAt}>{updated}</time>
    </div>
  {/if}
  <div class="chat-tooltip__row">
    <HarnessMark kind={session.harness} size={12} />
    <span>{harnessMeta(session.harness).label}</span>
    {#if session.model?.name}
      <Sparkles size={12} aria-hidden="true" />
      <span class="chat-tooltip__model">{session.model.name}</span>
    {/if}
  </div>
  {#if worktree}
    <div class="chat-tooltip__row">
      <GitBranch size={12} aria-hidden="true" />
      <span>{worktree.branch}</span>
    </div>
  {/if}
</div>

<style>
  .chat-tooltip {
    position: fixed;
    z-index: var(--piui-z-tooltip);
    display: grid;
    gap: 4px;
    max-width: min(340px, 100vw - 16px);
    padding: 8px 10px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-3);
    color: var(--piui-text);
    box-shadow: var(--piui-shadow-2);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-tight);
    transform: translateY(-50%);
    pointer-events: none;
    animation: piui-fade-in var(--piui-duration-fast) var(--piui-ease-out);
  }
  .chat-tooltip__title {
    color: var(--piui-text);
    font-weight: var(--piui-weight-medium);
    overflow-wrap: anywhere;
  }
  .chat-tooltip__row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--piui-text-muted);
  }
  .chat-tooltip__row :global(svg) {
    flex: none;
  }
  .chat-tooltip__row span,
  .chat-tooltip__row time {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-tooltip__model {
    color: var(--piui-text);
  }
</style>
