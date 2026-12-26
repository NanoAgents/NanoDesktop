<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { t } from '../../features/locale/language';
  import type { BoardV1, CardV1 } from '../../host-api/boardClient';
  import type { Point } from '../swarm/stage';
  import { StagePainter, type Actor } from '../swarm/stagePainter';
  import { solidColor } from './botColor';
  import { liveRunOf, situationOf } from './situation';
  import { STRIP_LIVE, STRIP_QUIET, stripOf, teamFlights, type Seat, type TeamFigure, type TeamScene } from './teamScene';

  interface Props {
    board: BoardV1 | undefined;
    scene: TeamScene;
    activityOf: (card: CardV1) => string;
    /** Teammate the board looks at now. */
    selectedId?: string | undefined;
    onSelect: (figure: TeamFigure) => void;
    onOpenCard: (card: CardV1) => void;
  }
  let { board, scene, activityOf, selectedId = undefined, onSelect, onOpenCard }: Props = $props();

  let width = $state(0);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let stage = $state<HTMLDivElement | null>(null);
  let ring = $state<HTMLDivElement | null>(null);

  const height = $derived(scene.live ? STRIP_LIVE : STRIP_QUIET);
  /** What stands at the right end: the count and the call to the person. */
  let endWidth = $state(0);
  const strip = $derived(stripOf(scene, Math.max(0, width - endWidth - 16)));
  const byId = $derived(new Map(strip.seats.map((item) => [item.figure.teammate.id, item])));
  const source = $derived<Point>(byId.get(scene.lead?.teammate.id ?? '') ?? { x: 0, y: height / 2 });
  const result = $derived<Point>({ x: width - endWidth + 14, y: height / 2 });

  // -- the bots: one canvas, buttons above it take the pointer and the keyboard ----------------

  const still = (): boolean => {
    const setting = document.documentElement.dataset.reducedMotion;
    return document.hidden || setting === 'reduce' || (setting === 'system' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  };
  let painter: StagePainter | undefined;
  $effect(() => {
    if (!canvas) return;
    const made = new StagePainter(canvas, still);
    painter = made;
    return () => {
      made.destroy();
      painter = undefined;
    };
  });
  $effect(() => {
    if (!canvas || !width) return;
    const actors = strip.seats.map(({ figure, x, y, size, lead }): Actor => ({
      id: figure.teammate.id, x, y, size, shape: figure.shape, color: solidColor(figure.teammate.color),
      role: lead ? (scene.reviewing ? 'check' : 'lead') : 'work', mood: figure.mood, light: figure.card ? 1 : figure.mood === 'asleep' ? 0.3 : 0.6,
    }));
    painter?.show(actors, [], width, height);
  });

  // -- flights -----------------------------------------------------------------------------------

  let before: BoardV1 | undefined;
  $effect(() => {
    const next = board;
    untrack(() => {
      const old = before;
      before = next;
      if (!old || !next || old.revision === next.revision) return;
      const flights = teamFlights(old, next).slice(0, 24);
      void tick().then(() => flights.forEach((flight, index) => {
        const [from, to] = [spot(flight.from), spot(flight.to)];
        const owner = flight.of ? byId.get(flight.of) : undefined;
        if (from && to) painter?.fly(from, to, owner && solidColor(owner.figure.teammate.color), flight.bad, index, flight.to === 'result' ? land : undefined);
      }));
    });
  });
  const spot = (name: string): Point | undefined => (name === 'source' ? source : name === 'result' ? result : byId.get(name));
  function land(): void {
    if (!ring?.getAnimations().length) ring?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.09)' }, { transform: 'scale(1)' }], { duration: 320, easing: 'ease-out' });
  }

  // -- words --------------------------------------------------------------------------------------

  let now = $state(Date.now());
  $effect(() => {
    if (!scene.live) return;
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  function since(card: CardV1): string {
    const run = liveRunOf(card);
    const link = card.links.find((item) => item.kind === 'run' && item.runId === run);
    const seconds = Math.max(0, Math.floor((now - Date.parse(card.claim?.claimedAt ?? link?.since ?? '')) / 1000));
    if (!Number.isFinite(seconds)) return '';
    const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60)];
    const tail = String(seconds % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`;
  }
  function doing(figure: TeamFigure): string {
    if (!figure.card || !board) return '';
    const situation = situationOf(board, figure.card, () => '');
    return activityOf(figure.card) || (situation ? $t(situation.text, [...situation.params]) : '');
  }
  function label(item: Seat): string {
    const { figure } = item;
    return [`@${figure.teammate.handle}`, figure.card ? `#${figure.card.number} ${figure.card.title}` : '', doing(figure), figure.queued ? $t('{0} waiting', [figure.queued]) : '', figure.delivered ? $t('{0} delivered', [figure.delivered]) : ''].filter(Boolean).join(' · ');
  }
  const RADIUS = 40;
  const ROUND = 2 * Math.PI * RADIUS;

  // -- keyboard: one stop, arrows inside -----------------------------------------------------------

  let focusId = $state<string>();
  const stop = $derived(byId.has(focusId ?? '') ? focusId : strip.seats[0]?.figure.teammate.id);
  function keydown(event: KeyboardEvent): void {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step || !(event.target instanceof HTMLElement) || !event.target.dataset.figure) return;
    event.preventDefault();
    event.stopPropagation();
    const index = strip.seats.findIndex((item) => item.figure.teammate.id === stop);
    focusId = strip.seats[(index + step + strip.seats.length) % strip.seats.length]?.figure.teammate.id;
    void tick().then(() => stage?.querySelector<HTMLElement>(`[data-figure="${CSS.escape(focusId ?? '')}"]`)?.focus());
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="stage" bind:this={stage} bind:clientWidth={width} style:height="{height}px" role="group" aria-label={$t('Team at work')} onkeydown={keydown}>
  {#if width > 0}
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
    {#each strip.seats as item (item.figure.teammate.id)}
      {@const { figure } = item}
      <button
        type="button"
        class="seat"
        class:seat--selected={selectedId === figure.teammate.id}
        style:left="{item.x - item.size / 2 - 4}px"
        style:width="{item.size + 8 + (item.caption ? item.caption + 6 : 0)}px"
        style:height="{Math.min(height, item.size + 12)}px"
        data-figure={figure.teammate.id}
        tabindex={figure.teammate.id === stop ? 0 : -1}
        aria-label={label(item)}
        title={item.caption ? undefined : label(item)}
        onfocus={() => (focusId = figure.teammate.id)}
        onclick={() => onSelect(figure)}
      >
        {#if item.caption && figure.card}
          <span class="caption" style:width="{item.caption}px">
            <span class="who"><span class="ellipsis">@{figure.teammate.handle}</span><span class="time">{since(figure.card)}</span></span>
            <span class="ellipsis doing">{doing(figure)}</span>
          </span>
        {/if}
      </button>
    {/each}
    <div class="end" bind:clientWidth={endWidth}>
      {#if strip.hidden}<span class="more">+{strip.hidden}</span>{/if}
      {#if scene.total}
        <div class="result" bind:this={ring}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle class="track" cx="50" cy="50" r={RADIUS} />
            {#if scene.done}<circle class="arc" cx="50" cy="50" r={RADIUS} stroke-dasharray="{(scene.done / scene.total) * ROUND} {ROUND}" />{/if}
          </svg>
          <span role="progressbar" aria-label={$t('Delivered results')} aria-valuemin={0} aria-valuemax={scene.total} aria-valuenow={scene.done}>{scene.done}/{scene.total}</span>
        </div>
      {/if}
      {#if scene.waiting[0]}
        {@const first = scene.waiting[0]}
        <button type="button" class="call" onclick={() => onOpenCard(first)}>{$t('Waiting for you: {0}', [scene.waiting.length])}</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .stage {
    position: relative;
    flex: none;
    margin: 0 var(--piui-space-6) var(--piui-space-2);
    overflow: hidden;
    user-select: none;
    transition: height var(--piui-duration) var(--piui-ease-out);
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    color: var(--piui-decoration-primary);
    pointer-events: none;
  }
  .seat {
    position: absolute;
    top: 50%;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--piui-radius-md);
    background: none;
    transform: translateY(-50%);
  }
  .seat:hover {
    background: var(--piui-hover);
  }
  .seat--selected {
    border-color: var(--piui-accent);
  }
  .caption {
    display: grid;
    min-width: 0;
    padding-right: 6px;
    color: var(--piui-text);
    font-size: var(--piui-text-xs);
    line-height: 1.4;
    text-align: left;
  }
  .who {
    display: flex;
    gap: 6px;
    min-width: 0;
    font-weight: var(--piui-weight-medium);
  }
  .time,
  .doing {
    color: var(--piui-text-muted);
    font-weight: normal;
  }
  .time,
  .result {
    font-variant-numeric: tabular-nums;
  }
  .ellipsis {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .end {
    position: absolute;
    top: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    height: 100%;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
    white-space: nowrap;
  }
  .result {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .result svg {
    width: 20px;
    height: 20px;
    transform: rotate(-90deg);
  }
  .result circle {
    fill: none;
    stroke-width: 16;
  }
  .track {
    stroke: var(--piui-surface-2);
  }
  .arc {
    stroke: var(--piui-success);
    transition: stroke-dasharray 500ms var(--piui-ease-out);
  }
  .call {
    padding: 2px 10px;
    border: 1px solid color-mix(in srgb, var(--piui-warning) 55%, var(--piui-border));
    border-radius: var(--piui-radius-full);
    background: none;
    color: var(--piui-text);
    font-size: var(--piui-text-xs);
  }
  .call:hover {
    border-color: var(--piui-warning);
  }
  @media (max-width: 600px) {
    .stage { margin-inline: var(--piui-space-3); }
  }
</style>
