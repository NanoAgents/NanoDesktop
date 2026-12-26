<script lang="ts">
  import { tick, untrack } from 'svelte';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import Check from '@lucide/svelte/icons/check';
  import CornerUpLeft from '@lucide/svelte/icons/corner-up-left';
  import Hourglass from '@lucide/svelte/icons/hourglass';
  import Megaphone from '@lucide/svelte/icons/megaphone';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import MarkdownContent from '../../components/MarkdownContent.svelte';
  import { language, t } from '../../features/locale/language';
  import type { SwarmActivityV2, SwarmEntryV2, SwarmRunV2, SwarmSpeakerV2 } from '../../host-api/swarmClient';
  import { Button, Spinner } from '../../lib/ui';
  import { openLinkInHost } from '../chat/openChatLink';
  import { agentDoing, agentModel, speakerName } from './agentText';
  import type { SwarmFeedStore } from './feed.svelte';
  import type { Cast } from './bots';
  import { figureId } from './stage';
  import SwarmFigure from './SwarmFigure.svelte';
  import { harnessMeta } from '../harnessMeta';
  import HarnessMark from '../shell/HarnessMark.svelte';

  interface Props {
    feed: SwarmFeedStore;
    run: SwarmRunV2;
    /** By attempt. */
    activity: Readonly<Record<string, SwarmActivityV2>>;
    cast: Cast;
    onAgent: (id: string, element: HTMLElement) => void;
    onTask: (id: string, element: HTMLElement) => void;
    onTasks: () => void;
    onPoint: (id: string | undefined) => void;
  }
  let { feed, run, activity, cast, onAgent, onTask, onTasks, onPoint }: Props = $props();

  const STATUS = { paused: 'Paused', resumed: 'Resumed', stopped: 'Stopped', done: 'Done', failed: 'Failed', applied: 'Added to project' } as const;
  const LONG = 420;
  const LINES = 7;
  const MAX_LIVE = 12;

  let scroller = $state<HTMLDivElement | null>(null);
  let column = $state<HTMLDivElement | null>(null);
  let following = $state(true);
  let seen = $state(0);
  let open = $state<Record<number, boolean>>({});
  let top = 0;

  /** A verdict without words is a tick on the report it is about. */
  const accepted = $derived(new Set(feed.entries.filter((entry) => entry.kind === 'accepted').map((entry) => entry.taskId)));
  const reported = $derived(new Set(feed.entries.filter((entry) => entry.kind === 'report').map((entry) => entry.taskId)));
  /** The last report of a task: the one that was accepted. */
  const lastReport = $derived(new Map(feed.entries.filter((entry) => entry.kind === 'report').map((entry) => [entry.taskId, entry.seq])));
  const shown = $derived(feed.entries.filter((entry) => !(entry.kind === 'accepted' && !entry.text && reported.has(entry.taskId))));
  const last = $derived(feed.entries.at(-1)?.seq ?? 0);
  const news = $derived(following ? 0 : shown.filter((entry) => entry.seq > seen).length);

  const busy = $derived(run.agents.filter((agent) => agent.busy));
  const titles = $derived(new Map(run.tasks.map((task) => [task.id, task.title])));

  function toEnd(smooth = false): void {
    following = true;
    scroller?.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }

  function onscroll(): void {
    if (!scroller) return;
    const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    // Entries that grow move the end away; only the person scrolls up.
    const up = scroller.scrollTop < top - 1;
    top = scroller.scrollTop;
    if (near) following = true;
    else if (up) {
      if (following) seen = last;
      following = false;
    }
    if (scroller.scrollTop < 240 && feed.more) void older();
  }

  $effect(() => {
    if (!following || !feed.entries.length) return;
    untrack(() => feed.trim());
    // A shorter column moves up by itself: that is not the person scrolling.
    top = 0;
  });

  let paging = false;
  async function older(): Promise<void> {
    if (paging || !scroller) return;
    paging = true;
    const [height, top] = [scroller.scrollHeight, scroller.scrollTop];
    await feed.older();
    await tick();
    // Browsers with scroll anchoring have already moved.
    if (scroller && scroller.scrollTop === top) scroller.scrollTop = top + scroller.scrollHeight - height;
    paging = false;
  }

  // Text, code and pictures settle after the entry is in: the end stays the end.
  $effect(() => {
    if (!column || !scroller) return;
    const observer = new ResizeObserver(() => {
      if (following) toEnd();
      else if (scroller && scroller.scrollHeight <= scroller.clientHeight && feed.more) void older();
    });
    observer.observe(column);
    observer.observe(scroller);
    return () => observer.disconnect();
  });

  const time = (at: string): string => new Date(at).toLocaleTimeString($language === 'ru' ? 'ru' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const isAgent = (from: SwarmSpeakerV2): from is SwarmSpeakerV2 & { role: 'lead' | 'work' | 'check' } => from.role !== 'person' && from.role !== 'host';
  const idOf = (from: SwarmSpeakerV2): string | undefined => (isAgent(from) ? figureId(from.role, from.number ?? 1) : undefined);
  const long = (entry: SwarmEntryV2): boolean =>
    entry.kind !== 'answer' && entry.kind !== 'goal' && !!entry.text && (!!entry.cut || entry.text.length > LONG || entry.text.split('\n').length > LINES);

  function expand(entry: SwarmEntryV2): void {
    open = { ...open, [entry.seq]: !open[entry.seq] };
    if (entry.cut) void feed.whole(entry.seq);
  }
</script>

{#snippet speaker(from: SwarmSpeakerV2)}
  {@const id = idOf(from)}
  {#if from.harness}<span class="mark"><HarnessMark kind={from.harness} size={16} decorative={false} /></span>{/if}
  {#if id}
    <button
      type="button"
      class="name"
      style:--hue={from.harness ? harnessMeta(from.harness).hue : undefined}
      onclick={(event) => onAgent(id, event.currentTarget)}
      onpointerenter={() => onPoint(id)}
      onpointerleave={() => onPoint(undefined)}>{speakerName(from, $t)}</button>
  {:else}
    <span class="name">{speakerName(from, $t)}</span>
  {/if}
{/snippet}

{#snippet taskLink(entry: SwarmEntryV2)}
  {#if entry.taskId && entry.taskTitle}
    <button type="button" class="task" onclick={(event) => entry.taskId && onTask(entry.taskId, event.currentTarget)}>{entry.taskTitle}</button>
  {/if}
{/snippet}

{#snippet body(entry: SwarmEntryV2)}
  {#if entry.text}
    {@const folds = long(entry)}
    <div class="text" class:text--folded={folds && !open[entry.seq]}>
      <MarkdownContent source={entry.text} compact={entry.kind !== 'answer'} onOpenLink={openLinkInHost} />
    </div>
    {#if folds}
      <button type="button" class="more" aria-expanded={!!open[entry.seq]} onclick={() => expand(entry)}>{open[entry.seq] ? $t('Show less') : $t('Show all')}</button>
    {/if}
  {/if}
{/snippet}

<div class="feed">
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="scroller" bind:this={scroller} {onscroll} role="log" aria-label={$t('Feed')} tabindex="0">
    <div class="column" bind:this={column}>
      {#if feed.more}<div class="center"><Spinner size={14} /></div>{/if}
      {#if !feed.ready && !feed.error}<div class="center"><Spinner size={16} /></div>{/if}
      {#each shown as entry (entry.seq)}
        {#if entry.kind === 'status'}
          <p class="status"><span>{$t(entry.status ? STATUS[entry.status] : 'Paused')}</span> <time datetime={entry.at}>{time(entry.at)}</time></p>
        {:else if entry.from.role === 'person'}
          <article class="mine">
            {#if entry.text}<MarkdownContent source={entry.text} compact onOpenLink={openLinkInHost} />{/if}
            {#if entry.kind === 'plan' && entry.titles && !entry.text}
              <ul>{#each entry.titles as title, index (index)}<li>{title}</li>{/each}</ul>
              {#if (entry.count ?? 0) > entry.titles.length}<button type="button" class="more" onclick={onTasks}>{$t('{0} more', [(entry.count ?? 0) - entry.titles.length])}</button>{/if}
            {/if}
          </article>
        {:else}
          <article
            class="entry entry--{entry.kind}"
            style:--hue={entry.from.harness ? harnessMeta(entry.from.harness).hue : undefined}
            aria-label={speakerName(entry.from, $t)}
          >
            <span class="face"><SwarmFigure role={entry.from.role} harness={entry.from.harness} shape={entry.from.harness ? cast(entry.from.harness, entry.from.modelName) : undefined} size={32} mood={entry.kind === 'answer' ? 'happy' : 'busy'} /></span>
            <div class="content">
              <div class="meta">
                {@render speaker(entry.from)}
                {#if entry.from.harness}<span class="muted ellipsis">{agentModel({ harness: entry.from.harness, ...(entry.from.modelName ? { modelName: entry.from.modelName } : {}) })}</span>{/if}
                {#if entry.about}<span class="to" aria-hidden="true">→</span>{@render speaker(entry.about)}{/if}
                <time datetime={entry.at}>{time(entry.at)}</time>
              </div>
              {#if entry.kind === 'plan'}
                <p>{$t('New tasks: {0}', [entry.count ?? entry.titles?.length ?? 0])}</p>
                {#if entry.titles?.length}
                  <ul>{#each entry.titles as title, index (index)}<li>{title}</li>{/each}</ul>
                  {#if (entry.count ?? 0) > entry.titles.length}<button type="button" class="more" onclick={onTasks}>{$t('{0} more', [(entry.count ?? 0) - entry.titles.length])}</button>{/if}
                {/if}
              {:else if entry.kind === 'report'}
                <div class="subject">
                  {@render taskLink(entry)}
                  {#if accepted.has(entry.taskId) && lastReport.get(entry.taskId) === entry.seq}<span class="good" role="img" aria-label={$t('Accepted')} title={$t('Accepted')}><Check size={14} /></span>{/if}
                </div>
              {:else if entry.kind === 'note'}
                <div class="subject"><Megaphone size={14} aria-hidden="true" /><span class="muted">{$t('To everyone')}</span></div>
              {:else if entry.kind === 'returned'}
                <div class="subject subject--bad"><CornerUpLeft size={14} aria-hidden="true" /><span>{$t('Do it again')}</span>{@render taskLink(entry)}</div>
              {:else if entry.kind === 'accepted'}
                <div class="subject"><span class="good"><Check size={14} aria-hidden="true" /></span><span>{$t('Accepted')}</span>{@render taskLink(entry)}</div>
              {:else if entry.kind === 'failed'}
                <div class="subject subject--bad"><TriangleAlert size={14} aria-hidden="true" /><span>{$t('It did not work out')}</span>{@render taskLink(entry)}</div>
              {:else if entry.kind === 'limited'}
                <div class="subject subject--bad"><Hourglass size={14} aria-hidden="true" /><span>{$t('Limit reached')}</span>{@render taskLink(entry)}</div>
              {/if}
              {@render body(entry)}
            </div>
          </article>
        {/if}
      {/each}
      {#if feed.ready && busy.length}
        <!-- Changes every second: read out only when a person comes to it. -->
        <ul class="live" aria-label={$t('At work')} aria-live="off">
          {#each busy.slice(0, MAX_LIVE) as agent (agent.attemptId)}
            {@const title = agent.taskId ? titles.get(agent.taskId) : undefined}
            {@const doing = agentDoing(agent, activity[agent.attemptId], run, $t)}
            <li>
              <span class="face"><SwarmFigure role={agent.role} harness={agent.harness} shape={cast(agent.harness, agent.modelName)} size={24} mood="busy" /></span>
              {@render speaker(agent)}
              {#if title}<button type="button" class="task" onclick={(event) => agent.taskId && onTask(agent.taskId, event.currentTarget)}>{title}</button>{/if}
              {#if doing !== title}<span class="muted ellipsis doing" title={doing}>{doing}</span>{/if}
            </li>
          {/each}
          {#if busy.length > MAX_LIVE}<li><button type="button" class="more" onclick={onTasks}>{$t('{0} more', [busy.length - MAX_LIVE])}</button></li>{/if}
        </ul>
      {/if}
      {#if feed.error}<p class="error" role="alert">{$t(feed.error)}</p>{/if}
    </div>
  </div>
  {#if !following}
    <div class="jump">
      <Button size="sm" onclick={() => toEnd(true)}>
        {#snippet leading()}<ArrowDown />{/snippet}
        {news ? $t('New: {0}', [news]) : $t('To the end')}
      </Button>
    </div>
  {/if}
</div>

<style>
  .feed {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }
  .scroller {
    height: 100%;
    overflow-y: auto;
  }
  .scroller:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: -2px;
  }
  .column {
    display: flex;
    flex-direction: column;
    gap: var(--piui-space-5);
    width: min(var(--piui-chat-column-width), 100%);
    margin: 0 auto;
    padding: var(--piui-space-4) var(--piui-chat-inline-padding) var(--piui-space-5);
  }
  .live {
    display: grid;
    gap: var(--piui-space-2);
    padding: 0;
    list-style: none;
  }
  .live li {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-width: 0;
  }
  .live .face {
    flex: none;
    height: 24px;
  }
  .live .task {
    flex: 0 1 auto;
    max-width: 45%;
  }
  .doing {
    flex: 1;
    min-width: 0;
    font-size: var(--piui-text-sm);
  }
  .center {
    display: flex;
    justify-content: center;
  }
  p,
  ul {
    margin: 0;
  }
  ul {
    padding-left: 1.2em;
  }
  .entry {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr);
    gap: var(--piui-space-3);
    content-visibility: auto;
    contain-intrinsic-height: auto 96px;
  }
  .face {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
  }
  .content {
    display: grid;
    justify-items: start;
    gap: 3px;
    min-width: 0;
    line-height: var(--piui-leading-normal);
  }
  .content > .text {
    width: 100%;
  }
  .meta,
  .subject {
    display: flex;
    align-items: baseline;
    gap: 6px;
    max-width: 100%;
    min-width: 0;
  }
  .subject {
    align-items: center;
  }
  .meta .muted,
  time {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
  }
  .muted {
    color: var(--piui-text-muted);
  }
  .to {
    color: var(--piui-text-muted);
  }
  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name,
  .task,
  .more {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
  }
  .mark {
    display: inline-flex;
    align-self: center;
  }
  .name {
    flex: none;
    color: var(--piui-text);
    font-weight: var(--piui-weight-semibold);
  }
  button.name {
    color: var(--hue, var(--piui-text));
  }
  :global(:root[data-theme='light']) button.name {
    color: color-mix(in srgb, var(--hue, var(--piui-text)) 55%, #202020);
  }
  @media (prefers-color-scheme: light) {
    :global(:root[data-theme='system']) button.name {
      color: color-mix(in srgb, var(--hue, var(--piui-text)) 55%, #202020);
    }
  }
  .task {
    min-width: 0;
    overflow: hidden;
    color: var(--piui-text);
    font-weight: var(--piui-weight-medium);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .more {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  button:hover {
    text-decoration: underline;
  }
  .more:hover {
    color: var(--piui-text);
  }
  .name:focus-visible,
  .task:focus-visible,
  .more:focus-visible {
    border-radius: 2px;
    outline: 2px solid var(--piui-focus);
    outline-offset: 2px;
  }
  .good {
    display: inline-flex;
    flex: none;
    color: var(--piui-success);
  }
  .subject--bad :global(svg) {
    flex: none;
    color: var(--piui-danger-text);
  }
  .text {
    min-width: 0;
  }
  /* A report is one message of many: its headings do not outrank the task it is about. */
  .entry:not(.entry--answer) .text :global(:is(h1, h2, h3, h4)) {
    margin: 0 0 var(--piui-space-1);
    font-size: inherit;
    letter-spacing: normal;
  }
  .text--folded {
    max-height: 9.2em;
    overflow: hidden;
    mask-image: linear-gradient(#000 60%, transparent);
  }
  .entry--note .text {
    padding: var(--piui-space-2) var(--piui-space-3);
    border-radius: var(--piui-radius-md);
    background: color-mix(in srgb, var(--hue, var(--piui-text)) 10%, transparent);
  }
  .entry--answer .text {
    margin-top: var(--piui-space-1);
    padding: var(--piui-space-4);
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-lg);
    background: var(--piui-bg-raised);
  }
  .mine {
    align-self: flex-end;
    max-width: min(80%, var(--piui-chat-reading-width));
    padding: 10px 16px;
    border-radius: 18px;
    background: var(--piui-user-surface);
    overflow-wrap: anywhere;
  }
  .status {
    align-self: center;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .error {
    color: var(--piui-danger-text);
  }
  .jump {
    position: absolute;
    bottom: var(--piui-space-3);
    left: 50%;
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg);
    box-shadow: var(--piui-shadow-1);
    transform: translateX(-50%);
  }
</style>
