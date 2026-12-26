<script lang="ts">
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import UserRound from '@lucide/svelte/icons/user-round';
  import Cpu from '@lucide/svelte/icons/cpu';
  import Route from '@lucide/svelte/icons/route';
  import { t, language } from '../../features/locale/language';
  import type { BoardActorV1, CardCommentV1, CardV1 } from '../../host-api/boardClient';
  import type { TeammateV1 } from '../../host-api/teammatesClient';
  import { harnessMeta } from '../harnessMeta';
  import { relativeTime } from '../format';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import TeammateAvatar from '../team/TeammateAvatar.svelte';
  import MarkdownContent from '../../components/MarkdownContent.svelte';
  import { openLinkInHost } from '../chat/openChatLink';
  import { actorView, changeCopy, STATUS_LABEL, timelineOf } from './boardModel';
  import { hostText } from './hostText';

  interface Props {
    card: CardV1;
    teammates: readonly TeammateV1[];
    busy: boolean;
    onUndo?: (activityId: string) => void;
    onOpenChat: (sessionId: string) => void;
    onOpenRun?: (runId: string) => void;
  }
  let { card, teammates, busy, onUndo, onOpenChat, onOpenRun }: Props = $props();

  const entries = $derived(timelineOf(card));
  const handleOf = (teammateId: string | undefined): string => {
    const teammate = teammateId === undefined ? undefined : teammates.find((item) => item.id === teammateId);
    return teammate ? `@${teammate.handle}` : $t('a removed teammate');
  };

  const STATUS_NAMES = new Set<string>(Object.values(STATUS_LABEL));
  /** Status names and the host's own reasons are UI copy; handles and field names stay as written. */
  function params(values: readonly (string | number)[], actor: BoardActorV1): (string | number)[] {
    return values.map((value) => (typeof value !== 'string' ? value : STATUS_NAMES.has(value) ? $t(value) : actor.kind === 'host' ? hostText(value, translate) : value));
  }
  const translate = (key: string, values: readonly (string | number)[] = []): string => $t(key, [...values]);

  /** Mentions are stored by teammate id, so a rename shows the new handle. */
  function source(comment: CardCommentV1): string {
    if (comment.actor.kind === 'host') return hostText(comment.body, translate);
    return segments(comment).map((part) => (part.mention ? `**${part.text}**` : part.text)).join('');
  }
  /** Longer texts open on demand. */
  const LONG = 900;
  let opened = $state<readonly string[]>([]);

  function segments(comment: CardCommentV1): { text: string; mention: boolean }[] {
    const spans = [...(comment.mentions ?? [])].sort((left, right) => left.start - right.start);
    const parts: { text: string; mention: boolean }[] = [];
    let cursor = 0;
    for (const span of spans) {
      if (span.start < cursor || span.start + span.length > comment.body.length) continue;
      if (span.start > cursor) parts.push({ text: comment.body.slice(cursor, span.start), mention: false });
      parts.push({ text: handleOf(span.teammateId), mention: true });
      cursor = span.start + span.length;
    }
    if (cursor < comment.body.length) parts.push({ text: comment.body.slice(cursor), mention: false });
    return parts;
  }
</script>

{#snippet actor(value: BoardActorV1)}
  {@const view = actorView(value, teammates)}
  {#if view.kind === 'person'}
    <span class="actor"><UserRound size={13} aria-hidden="true" /><strong>{$t('You')}</strong></span>
  {:else if view.kind === 'chatAgent'}
    <span class="actor">
      <HarnessMark kind={view.harness} size={14} />
      <button type="button" class="actor__link" onclick={() => onOpenChat(view.sessionId)} title={$t('Open the chat')}>
        {$t('{0} in a chat', [harnessMeta(view.harness).label])}
      </button>
    </span>
  {:else if view.kind === 'teammate'}
    <span class="actor"><TeammateAvatar avatar={view.teammate.avatar} color={view.teammate.color} size={16} /><strong>@{view.teammate.handle}</strong></span>
  {:else if view.kind === 'runMember'}
    <span class="actor">
      <Route size={13} aria-hidden="true" />
      {#if onOpenRun}<button type="button" class="actor__link" onclick={() => onOpenRun?.(view.runId)}>{$t('A pipeline run')}</button>
      {:else}<strong>{$t('A pipeline run')}</strong>{/if}
    </span>
  {:else}
    <span class="actor"><Cpu size={13} aria-hidden="true" /><strong>{$t('Nano Desktop')}</strong></span>
  {/if}
{/snippet}

<ol class="timeline" aria-label={$t('Activity and comments')}>
  {#each entries as entry (entry.kind === 'comment' ? `c:${entry.comment.id}` : `a:${entry.activity.id}`)}
    {#if entry.kind === 'comment'}
      <li class="entry entry--comment">
        <div class="entry__head">
          {@render actor(entry.comment.actor)}
          <time datetime={entry.at} class="entry__time">{relativeTime(entry.at, $language)}</time>
        </div>
        {#if entry.comment.body.length > LONG && !opened.includes(entry.comment.id)}
          <div class="comment comment--cut"><MarkdownContent source={source(entry.comment)} compact rich widgets={false} onOpenLink={openLinkInHost} /></div>
          <button type="button" class="more" onclick={() => (opened = [...opened, entry.comment.id])}>{$t('Show all')}</button>
        {:else}
          <div class="comment"><MarkdownContent source={source(entry.comment)} compact rich widgets={false} onOpenLink={openLinkInHost} /></div>
        {/if}
      </li>
    {:else}
      {@const copy = changeCopy(entry.activity.change, handleOf)}
      <li class="entry entry--activity">
        <span class="entry__dot" aria-hidden="true"></span>
        {@render actor(entry.activity.actor)}
        <span class="entry__text">{$t(copy.text, params(copy.params, entry.activity.actor))}</span>
        <time datetime={entry.at} class="entry__time">{relativeTime(entry.at, $language)}</time>
        {#if onUndo && entry.activity.undoable}
          <button type="button" class="undo" onclick={() => onUndo?.(entry.activity.id)} disabled={busy} aria-label={$t('Undo: {0}', [$t(copy.text, params(copy.params, entry.activity.actor))])}>
            <Undo2 size={12} aria-hidden="true" />{$t('Undo')}
          </button>
        {/if}
      </li>
    {/if}
  {/each}
</ol>

<style>
  .timeline {
    display: grid;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .entry {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: var(--piui-text-sm);
  }
  .entry--comment {
    display: grid;
    gap: 4px;
    padding: 8px 10px;
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg-raised);
  }
  .entry__head {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .entry--activity {
    padding: 0 2px;
    color: var(--piui-text-muted);
  }
  .entry__dot {
    width: 5px;
    height: 9px;
    background: color-mix(in srgb, var(--piui-decoration-primary) 55%, transparent);
    clip-path: var(--piui-decoration-marker-shape);
    border-radius: var(--piui-decoration-radius);
  }
  .entry__text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .entry__time {
    color: var(--piui-text-faint);
    font-size: var(--piui-text-xs);
  }
  .actor {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--piui-text);
  }
  .actor strong {
    font-weight: var(--piui-weight-medium);
  }
  .actor__link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--piui-text);
    font-weight: var(--piui-weight-medium);
    text-decoration: underline;
    text-decoration-color: var(--piui-border-strong);
    text-underline-offset: 2px;
  }
  .comment {
    min-width: 0;
    overflow-x: auto;
    color: var(--piui-text);
    overflow-wrap: anywhere;
    line-height: var(--piui-leading-normal);
  }
  .comment--cut {
    max-height: 220px;
    overflow: hidden;
    mask-image: linear-gradient(#000 75%, transparent);
  }
  .more {
    justify-self: start;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--piui-accent-text, var(--piui-text));
    font-size: var(--piui-text-xs);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .undo {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-left: auto;
    padding: 1px 6px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
  }
  .undo:hover:not(:disabled) {
    color: var(--piui-text);
    border-color: var(--piui-decoration-primary);
  }
</style>
