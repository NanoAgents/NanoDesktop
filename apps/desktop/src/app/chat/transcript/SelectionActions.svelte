<script lang="ts">
  import { tick } from 'svelte';
  import MessageCircleQuestion from '@lucide/svelte/icons/message-circle-question-mark';
  import Reply from '@lucide/svelte/icons/reply';
  import { t } from '../../../features/locale/language';
  import { Button } from '../../../lib/ui';
  import { answerSelection, placeActions, visibleBounds, visiblePart, type AnswerSelection } from './selectionQuote';

  interface Props {
    /** The feed whose answers can be quoted. */
    root: HTMLElement | null;
    /** A change of chat hides the buttons. */
    resetKey: string;
    onAsk?: ((text: string, blockId: string) => void) | undefined;
    onReply?: ((text: string) => void) | undefined;
    /** Whether this answer can be asked about; every answer when omitted. */
    canAsk?: ((blockId: string) => boolean) | undefined;
    /** Only the active pane has the buttons and takes keys for them. */
    active?: boolean;
  }
  let { root, resetKey, onAsk = undefined, onReply = undefined, canAsk = undefined, active = true }: Props = $props();

  let picked = $state<AnswerSelection | undefined>();
  let position = $state({ top: 0, left: 0 });
  let toolbar = $state<HTMLDivElement | null>(null);
  let pressed = false;
  // Set by a selection change: after the buttons were put away, only a new selection brings them back.
  let fresh = false;
  // The selection moved on from the shown one. Kept here: the feed collapses it on a click, before the button hears of it.
  let stale = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const asks = $derived(!!picked && !!onAsk && (canAsk?.(picked.blockId) ?? true));
  const shown = $derived(!!picked && (asks || !!onReply));
  const inside = (target: EventTarget | null) => target instanceof Node && !!toolbar?.contains(target);

  function hide(): void {
    clearTimeout(timer);
    fresh = false;
    picked = undefined;
  }
  const focusFeed = () => root?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
  /** Scrolling and resizing put the buttons away, shown or about to be; a selection still being made is left alone. */
  function drop(): void {
    if (pressed) return;
    if (inside(document.activeElement)) focusFeed();
    hide();
  }
  /** Whether the selection, unless collapsed, is no longer `shownFor`. */
  function movedOn(shownFor: AnswerSelection): boolean {
    const selection = document.getSelection();
    if (!root || !selection || selection.isCollapsed) return false;
    const live = answerSelection(selection, root);
    return live?.blockId !== shownFor.blockId || live.text !== shownFor.text;
  }

  async function show(): Promise<void> {
    if (!fresh || !active) return;
    const selection = document.getSelection();
    const next = root && (onAsk || onReply) ? answerSelection(selection, root) : undefined;
    const range = next ? selection!.getRangeAt(0) : undefined;
    const start = range?.startContainer;
    const element = start instanceof Element ? start : start?.parentElement;
    const box = element ? visiblePart(range!.getBoundingClientRect(), element) : undefined;
    if (!next || !box) {
      // Using a button may collapse the selection: that alone does not take the buttons away.
      if (selection?.isCollapsed && inside(document.activeElement)) return;
      picked = undefined;
      return;
    }
    picked = next;
    stale = false;
    await tick();
    if (!toolbar) return;
    // The feed around the answers: a code block's own scroller does not bound the buttons.
    const feed = element!.closest('[data-timeline-block]')?.parentElement ?? element!;
    position = placeActions(box, { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      visibleBounds(feed), window.matchMedia('(pointer: coarse)').matches);
  }

  function later(delay: number): void {
    clearTimeout(timer);
    timer = setTimeout(() => void show(), delay);
  }

  function run(action: (text: string, blockId: string) => void): void {
    const current = picked;
    if (!current || !root) return;
    // A selection made since the buttons appeared makes them stale; a collapsed one is the press itself.
    const outdated = stale || movedOn(current);
    hide();
    if (outdated) return;
    document.getSelection()?.removeAllRanges();
    action(current.text, current.blockId);
  }

  function keydown(event: KeyboardEvent): void {
    if (!shown || !toolbar) return;
    const focused = document.activeElement;
    // Keys of other panels stay theirs.
    if (!inside(focused) && focused !== document.body && !root?.contains(focused)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (inside(focused)) focusFeed();
      hide();
    } else if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !inside(focused)) {
      // The buttons sit after the feed in the page: Tab from the selection goes straight to them.
      event.preventDefault();
      toolbar.querySelector('button')?.focus({ preventScroll: true });
    }
  }

  $effect(() => {
    void resetKey;
    hide();
  });

  $effect(() => {
    if (!active) hide();
  });

  $effect(() => {
    const down = (event: PointerEvent) => {
      if (inside(event.target)) return;
      pressed = true;
      hide();
    };
    const up = (event: PointerEvent) => {
      pressed = false;
      if (!inside(event.target)) later(0);
    };
    const changed = () => {
      fresh = true;
      if (picked && !document.getSelection()?.isCollapsed) stale = movedOn(picked);
      if (!pressed) later(150);
    };
    const keyup = (event: KeyboardEvent) => {
      if (!inside(event.target) && (event.key === 'Shift' || event.shiftKey || event.key.toLowerCase() === 'a')) later(0);
    };
    const scrolled = (event: Event) => {
      if (root && event.target instanceof Node && (event.target.contains(root) || root.contains(event.target))) drop();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('selectionchange', changed);
    document.addEventListener('keyup', keyup);
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', drop);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('selectionchange', changed);
      document.removeEventListener('keyup', keyup);
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', drop);
    };
  });
</script>

{#if shown}
  <!-- svelte-ignore a11y_interactive_supports_focus (Its buttons take the focus.) -->
  <!-- A press keeps the selection on screen. -->
  <div class="selection-actions" role="toolbar" aria-label={$t('Selection actions')} bind:this={toolbar}
    style:top="{position.top}px" style:left="{position.left}px" onpointerdown={(event) => event.preventDefault()}>
    {#if asks}
      <Button size="sm" variant="ghost" onclick={() => run(onAsk!)}>
        {#snippet leading()}<MessageCircleQuestion />{/snippet}
        {$t('Ask')}
      </Button>
    {/if}
    {#if onReply}
      <Button size="sm" variant="ghost" onclick={() => run(onReply!)}>
        {#snippet leading()}<Reply />{/snippet}
        {$t('Reply to this')}
      </Button>
    {/if}
  </div>
{/if}

<style>
  .selection-actions {
    position: fixed;
    z-index: var(--piui-z-dropdown);
    display: flex;
    gap: var(--piui-space-1);
    padding: var(--piui-space-1);
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-2);
    box-shadow: var(--piui-shadow-2);
    user-select: none;
  }
  .selection-actions :global(.btn) {
    color: var(--piui-text);
  }
  @media (pointer: coarse), (max-width: 760px) {
    .selection-actions :global(.btn) {
      min-width: 44px;
      height: 44px;
    }
  }
</style>
