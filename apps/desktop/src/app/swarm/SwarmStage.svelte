<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { SwarmActivityV2, SwarmRecipeV2, SwarmRunV2 } from '../../../../../contracts/swarm-v2';
  import { t } from '../../features/locale/language';
  import { harnessMeta } from '../harnessMeta';
  import { agentModel, activityText, speakerName } from './agentText';
  import { castOf } from './bots';
  import { flightsBetween, pack, type Point, type StageFigure, type StageModel } from './stage';
  import { StagePainter } from './stagePainter';
  import SwarmFigure from './SwarmFigure.svelte';

  interface Props {
    model: StageModel;
    recipe: SwarmRecipeV2;
    /** Absent before the start: the stage is then a picture of the settings. */
    run?: SwarmRunV2 | undefined;
    /** By attempt. */
    activity?: Readonly<Record<string, SwarmActivityV2>>;
    selectedId?: string | undefined;
    /** Named elsewhere on the screen right now, e.g. under the pointer in the feed. */
    pointedId?: string | undefined;
    onSelect?: ((figure: StageFigure, element: HTMLElement) => void) | undefined;
    onFailed?: (() => void) | undefined;
  }
  let { model, recipe, run = undefined, activity = {}, selectedId = undefined, pointedId = undefined, onSelect = undefined, onFailed = undefined }: Props = $props();

  const CAPTION = 38;
  const LINE = 19;
  const PAD = 10;
  const TURN_MS = 2_800;
  const MAX_FLIGHTS = 24;

  let width = $state(0);
  let height = $state(0);
  let stage = $state<HTMLDivElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let ring = $state<HTMLDivElement | null>(null);

  interface Zone { x: number; y: number; w: number; h: number; size: number; points: Point[] }
  interface Plan { source: Zone; work: Zone; check: Zone | undefined; result: Zone | undefined }

  const caption = $derived(run ? CAPTION + (recipe.work.length > 3 && width > 480 ? LINE : 0) : 0);
  const plan = $derived.by((): Plan => {
    const high = Math.max(0, height - caption - PAD * 2);
    const middle = PAD + high / 2;
    const side = Math.min(132, Math.max(64, width * 0.15));
    const gap = Math.min(84, Math.max(20, width * 0.07));
    const hasCheck = model.check.length > 0;
    const hasResult = model.result !== undefined;
    const check = hasCheck ? Math.min(210, Math.max(56, width * 0.17)) : 0;
    const room = Math.max(60, width - PAD * 2 - side - gap - (hasCheck ? check + gap : 0) - (hasResult ? side + gap : 0));
    // Few agents stand together instead of floating in a wide empty field.
    const blob = Math.min(room, Math.max(high * 1.15, high * (0.9 + model.work.length * 0.09)));
    let left = PAD + (width - PAD * 2 - side - gap - blob - (hasCheck ? check + gap : 0) - (hasResult ? side + gap : 0)) / 2;
    const zone = (w: number, h: number, count: number, inset: number): Zone => {
      const packing = pack(count, w * inset, h * inset);
      const made: Zone = { x: left + w / 2, y: middle, w, h, size: packing.size, points: packing.points };
      left += w + gap;
      return made;
    };
    const source = zone(side, Math.min(high, side), 1, 0.56);
    // One of a kind, so the largest.
    source.size = Math.min(source.w, source.h) * 0.62;
    const work = zone(blob, high, model.work.length, 0.8);
    const checking = hasCheck ? zone(check, Math.min(high, Math.max(check * 0.9, high * 0.7)), model.check.length, 0.72) : undefined;
    return { source, work, check: checking, result: hasResult ? zone(side, Math.min(high, side), 0, 1) : undefined };
  });

  interface Placed { figure: StageFigure; x: number; y: number; size: number }
  const placed = $derived.by((): Placed[] => {
    const put = (figures: readonly StageFigure[], zone: Zone | undefined): Placed[] =>
      zone ? figures.map((figure, index) => ({ figure, size: zone.size, x: zone.x + (zone.points[index]?.x ?? 0), y: zone.y + (zone.points[index]?.y ?? 0) })) : [];
    return [...put(model.lead ? [model.lead] : [], plan.source), ...put(model.work, plan.work), ...put(model.check, plan.check)];
  });
  const byId = $derived(new Map(placed.map((item) => [item.figure.id, item])));

  // -- wires --------------------------------------------------------------

  interface Wire { from: Point; bend: Point; to: Point; path: string; label: string; x: number; y: number; tip: string; on: boolean }
  const wires = $derived.by((): Wire[] => {
    const wire = (from: Zone, to: Zone, label: string, on: boolean): Wire => {
      const [x1, x2] = [from.x + from.w / 2 + 3, to.x - to.w / 2 - 7];
      const bend = Math.min(16, (x2 - x1) * 0.22);
      const curve = { from: { x: x1, y: from.y }, bend: { x: (x1 + x2) / 2, y: from.y - bend }, to: { x: x2, y: to.y } };
      return { ...curve, path: `M${x1} ${from.y}Q${curve.bend.x} ${curve.bend.y} ${x2} ${to.y}`, label, x: (x1 + x2) / 2, y: from.y - bend / 2 - 10, tip: `translate(${x2} ${to.y}) rotate(12)`, on };
    };
    const { result } = model;
    const active = run !== undefined && run.status === 'working';
    const busy = (figures: readonly StageFigure[]): boolean => active && figures.some((figure) => figure.mood === 'busy');
    const last = plan.check ?? plan.work;
    return [
      wire(plan.source, plan.work, result?.queued ? String(result.queued) : '', busy(model.work)),
      ...(plan.check ? [wire(plan.work, plan.check, result?.checking ? String(result.checking) : '', busy(model.check))] : []),
      ...(plan.result ? [wire(last, plan.result, '', false)] : []),
    ];
  });

  // -- words ----------------------------------------------------------------

  interface Named { name: string; harness: string; shape: string }
  const caps = $derived.by(() => {
    const cast = castOf(recipe);
    const names = (rows: readonly { harness: string; model?: { name: string } }[]): Named[] => rows.map((row) => ({ name: row.model?.name ?? harnessMeta(row.harness).label, harness: row.harness, shape: cast(row.harness, row.model?.name) }));
    const all = [
      { role: 'lead' as const, zone: plan.source, title: recipe.lead ? $t('Lead') : $t('You'), models: recipe.lead ? names([recipe.lead]) : [] },
      { role: 'work' as const, zone: plan.work, title: $t('Agents'), models: names(recipe.work) },
      ...(plan.check ? [{ role: 'check' as const, zone: plan.check, title: $t('Reviewers'), models: names(recipe.check) }] : []),
    ];
    return all.map((cap, index) => {
      // Up to the middle of the way to a neighbour, and more where the neighbour is short.
      const beside = [all[index - 1], all[index + 1], ...(plan.result && index === all.length - 1 ? [{ zone: plan.result, models: [] }] : [])].filter((item) => item !== undefined);
      const reach = Math.min(...beside.map((item) => Math.abs(item.zone.x - cap.zone.x) * (item.models.length > 1 ? 0.4 : 0.66)));
      const wide = Math.max(96, 2 * reach);
      const need = cap.models.reduce((sum, item) => sum + 31 + item.name.length * 6.4, 0);
      return { ...cap, wide, named: need < wide * (caption > CAPTION ? 1.7 : 1) };
    });
  });

  function doing(figure: StageFigure): string {
    const { agent } = figure;
    if (!agent?.busy) return '';
    const now = activity[agent.attemptId];
    const task = run?.tasks.find((item) => item.id === agent.taskId)?.title;
    if (now && (now.kind === 'tool' || !task)) return activityText(now, $t);
    return task ?? $t(run?.status === 'planning' ? 'Splits the task' : run?.status === 'summing' ? 'Writes the result' : 'Thinking…');
  }
  function label(figure: StageFigure): string {
    const parts = [speakerName(figure, $t), figure.agent ? agentModel(figure.agent) : '', doing(figure) || (figure.mood === 'asleep' ? $t('Waits') : '')];
    return parts.filter(Boolean).join(' · ');
  }

  let hovered = $state<string>();
  let turn = $state(0);
  $effect(() => {
    if (!run) return;
    const timer = setInterval(() => (turn += 1), TURN_MS);
    return () => clearInterval(timer);
  });

  let said = { turn: -1, ids: new Set<string>() };
  /** Who speaks now: the pointed figure, else the lead at work and two agents in turn. */
  const speakers = $derived.by((): Placed[] => {
    if (!run) return [];
    const pointed = byId.get(hovered ?? pointedId ?? '');
    if (pointed) return [pointed];
    const lead = byId.get('lead');
    const chosen = lead?.figure.mood === 'busy' ? [lead] : [];
    const busy = placed.filter((item) => item.figure.mood === 'busy' && item !== lead);
    // Whoever speaks finishes the turn; a new one starts with the next.
    if (turn === said.turn) return [...chosen, ...busy.filter((item) => said.ids.has(item.figure.id))];
    const start = (turn * 7) % Math.max(1, busy.length);
    for (let step = 0; step < busy.length && chosen.length < (width > 620 ? 3 : 1); step += 1) {
      const next = busy[(start + step * 3) % busy.length];
      if (next && !chosen.includes(next) && chosen.every((item) => Math.abs(item.x - next.x) > 190 || Math.abs(item.y - next.y) > next.size + 26)) chosen.push(next);
    }
    if (chosen.length) said = { turn, ids: new Set(chosen.map((item) => item.figure.id)) };
    return chosen;
  });
  const bubbles = $derived(
    speakers.map((item) => {
      const pointed = item.figure.id === hovered || item.figure.id === pointedId;
      const text = pointed ? doing(item.figure) || (item.figure.mood === 'asleep' ? $t('Waits') : '') : doing(item.figure);
      const below = item.y - item.size / 2 < 34;
      return { id: item.figure.id, name: pointed ? speakerName(item.figure, $t) : '', model: pointed && item.figure.agent ? agentModel(item.figure.agent) : '', text, below, y: below ? item.y + item.size / 2 + 6 : item.y - item.size / 2 - 6, x: Math.min(Math.max(item.x, 112), Math.max(112, width - 112)), tail: item.x };
    }).filter((bubble) => bubble.text || bubble.name),
  );

  // -- flights ----------------------------------------------------------------

  let before: SwarmRunV2 | undefined;
  $effect(() => {
    const next = run;
    untrack(() => {
      const old = before;
      before = next;
      if (!old || !next || old.id !== next.id || old.revision === next.revision) return;
      const flights = flightsBetween(old, next).slice(0, MAX_FLIGHTS);
      void tick().then(() => flights.forEach((flight, index) => {
        const [from, to] = [spot(flight.from), spot(flight.to)];
        if (from && to) painter?.fly(from, to, flight.harness && harnessMeta(flight.harness).hue, flight.bad === true, index, flight.to === 'result' ? land : undefined);
      }));
    });
  });

  function spot(name: string): Point | undefined {
    const zone = name === 'source' ? plan.source : name === 'work' ? plan.work : name === 'result' ? plan.result : undefined;
    return zone ?? byId.get(name);
  }

  const still = (): boolean => {
    const setting = document.documentElement.dataset.reducedMotion;
    return document.hidden || setting === 'reduce' || (setting === 'system' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  };

  function land(): void {
    // In a big swarm results come one upon another: the ring beats once at a time.
    if (!ring?.getAnimations().length) ring?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.07)' }, { transform: 'scale(1)' }], { duration: 320, easing: 'ease-out' });
  }

  // -- the bots: one canvas, the seats above it only take the pointer and the keyboard ------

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
    if (!canvas) return;
    painter?.show(
      placed.map(({ figure, ...place }) => ({ ...place, id: figure.id, role: figure.role, shape: figure.shape, color: harnessMeta(figure.harness).hue, mood: figure.mood, ...(run && figure.role !== 'lead' ? {} : { light: 0.92 }) })),
      wires.filter((wire) => wire.on),
      width,
      height,
    );
  });

  // -- the result ----------------------------------------------------------------

  const RADIUS = 42;
  const ROUND = 2 * Math.PI * RADIUS;
  const share = (value: number): number => (model.result?.total ? (value / model.result.total) * ROUND : 0);

  // -- keyboard: one stop, arrows inside ------------------------------------------

  let focusId = $state<string>();
  const seats = $derived(placed.filter((item) => item.figure.agent));
  const stop = $derived(seats.some((item) => item.figure.id === focusId) ? focusId : seats[0]?.figure.id);
  function keydown(event: KeyboardEvent): void {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step || !seats.length) return;
    event.preventDefault();
    const index = seats.findIndex((item) => item.figure.id === stop);
    focusId = seats[(index + step + seats.length) % seats.length]?.figure.id;
    void tick().then(() => stage?.querySelector<HTMLElement>(`[data-figure="${focusId}"]`)?.focus());
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="stage"
  class:stage--preview={!run}
  bind:this={stage}
  bind:clientWidth={width}
  bind:clientHeight={height}
  role={run ? 'group' : undefined}
  aria-label={run ? $t('Agents') : undefined}
  aria-hidden={run ? undefined : 'true'}
  onkeydown={keydown}
>
  {#if width > 0 && height > 0}
    <svg class="wires" {width} {height} aria-hidden="true">
      {#each wires as wire, index (index)}
        <path class="wire" d={wire.path} />
        <path class="tip" d="M-6 -4L0 0L-6 4" transform={wire.tip} />
      {/each}
    </svg>
    {#each [{ zone: plan.work, role: 'work' }, ...(plan.check ? [{ zone: plan.check, role: 'check' }] : []), ...(model.lead ? [{ zone: plan.source, role: 'lead' }] : [])] as blob (blob.role)}
      <span class="blob blob--{blob.role}" style:left="{blob.zone.x - blob.zone.w / 2}px" style:top="{blob.zone.y - blob.zone.h / 2}px" style:width="{blob.zone.w}px" style:height="{blob.zone.h}px"></span>
    {/each}
    {#each wires as wire, index (index)}
      {#if wire.label}<span class="load" style:left="{wire.x}px" style:top="{wire.y}px" aria-hidden="true">{wire.label}</span>{/if}
    {/each}

    <canvas bind:this={canvas} aria-hidden="true"></canvas>
    {#if !model.lead}
      <span class="person" style:left="{plan.source.x}px" style:top="{plan.source.y}px"><SwarmFigure role="person" size={Math.min(50, plan.source.h * 0.56)} mood="idle" /></span>
    {/if}
    {#each onSelect ? seats : [] as item (item.figure.id)}
      <button
        type="button"
        class="seat"
        class:seat--selected={item.figure.id === selectedId}
        class:seat--pointed={item.figure.id === pointedId}
        style:transform="translate({item.x - item.size / 2}px, {item.y - item.size / 2}px)"
        style:width="{item.size}px"
        style:height="{item.size}px"
        data-figure={item.figure.id}
        tabindex={item.figure.id === stop ? 0 : -1}
        aria-label={label(item.figure)}
        aria-pressed={item.figure.id === selectedId}
        onclick={(event) => onSelect?.(item.figure, event.currentTarget)}
        onpointerenter={() => (hovered = item.figure.id)}
        onpointerleave={() => (hovered = undefined)}
        onfocus={() => { focusId = item.figure.id; hovered = item.figure.id; }}
        onblur={() => (hovered = undefined)}
      ></button>
    {/each}

    {#if plan.result && model.result}
      {@const size = Math.min(104, plan.result.h, plan.result.w)}
      <div class="result" bind:this={ring} style:left="{plan.result.x - size / 2}px" style:top="{plan.result.y - size / 2}px" style:width="{size}px" style:height="{size}px">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle class="track" cx="50" cy="50" r={RADIUS} />
          {#if model.result.done}<circle class="arc arc--done" cx="50" cy="50" r={RADIUS} stroke-dasharray="{share(model.result.done)} {ROUND}" />{/if}
          {#if model.result.failed}<circle class="arc arc--failed" cx="50" cy="50" r={RADIUS} stroke-dasharray="{share(model.result.failed)} {ROUND}" stroke-dashoffset={-share(model.result.done)} />{/if}
        </svg>
        <span class="score" role="progressbar" aria-label={$t('Progress')} aria-valuemin={0} aria-valuemax={model.result.total} aria-valuenow={model.result.done}>
          <strong>{model.result.done}</strong><span class="muted">/ {model.result.total}</span>
        </span>
      </div>
    {/if}

    {#if run}
      {#each caps as cap (cap.title)}
        <div class="cap" style:left="{cap.zone.x}px" style:top="{height - caption}px" style:width="{cap.wide}px">
          <span>{cap.title}</span>
          {#if cap.models.length && width > 480}
            <span class="models muted" title={cap.named ? undefined : cap.models.map((item) => item.name).join(', ')}>
              {#each cap.models as item, index (index)}
                <span class="model"><SwarmFigure role={cap.role} harness={item.harness} shape={item.shape} size={cap.role === 'lead' ? 21 : 17} />{#if cap.named}<span class="ellipsis">{item.name}</span>{/if}</span>
              {/each}
            </span>
          {/if}
        </div>
      {/each}
      {#if plan.result && model.result}
        <div class="cap" style:left="{plan.result.x}px" style:top="{height - caption}px">
          <span>{$t('Done')}</span>
          {#if model.result.failed}<button type="button" class="failed" onclick={() => onFailed?.()}>{$t('{0} failed', [model.result.failed])}</button>{/if}
        </div>
      {/if}
    {/if}

    {#each bubbles as bubble (bubble.id)}
      <div class="bubble" class:bubble--below={bubble.below} style:left="{bubble.x}px" style:top="{bubble.y}px" style:--tail="{bubble.tail - bubble.x}px" aria-hidden="true">
        {#if bubble.name}<strong>{bubble.name}</strong>{#if bubble.model}<span class="muted">{bubble.model}</span>{/if}{/if}
        {#if bubble.text}<span class="ellipsis">{bubble.text}</span>{/if}
      </div>
    {/each}
  {/if}
</div>

<style>
  .stage {
    position: relative;
    flex: none;
    width: 100%;
    height: clamp(176px, 32vh, 300px);
    overflow: hidden;
    user-select: none;
  }
  .stage--preview {
    height: 104px;
  }
  .wires,
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  canvas {
    /* The colour of the work that flows along a wire. */
    color: var(--piui-text-muted);
  }
  .wire,
  .tip {
    fill: none;
    stroke: var(--piui-border-strong);
    stroke-width: 1.4;
    stroke-linecap: round;
    opacity: 0.55;
  }
  .blob {
    --tone: var(--piui-text);
    position: absolute;
    border-radius: 56% 44% 52% 48% / 58% 50% 50% 42%;
    background: radial-gradient(closest-side, color-mix(in srgb, var(--tone) 9%, transparent), color-mix(in srgb, var(--tone) 4.5%, transparent));
    transition: left 320ms var(--piui-ease-out), width 320ms var(--piui-ease-out);
  }
  .blob--lead {
    border-radius: 48% 52% 57% 43% / 52% 45% 55% 48%;
  }
  .blob--check {
    border-radius: 44% 56% 46% 54% / 50% 56% 44% 50%;
  }
  .load {
    position: absolute;
    padding: 0 6px;
    border-radius: var(--piui-radius-full);
    background: var(--piui-surface-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
    font-variant-numeric: tabular-nums;
    transform: translate(-50%, -50%);
  }
  .person {
    position: absolute;
    display: flex;
    transform: translate(-50%, -50%);
  }
  .seat {
    position: absolute;
    top: 0;
    left: 0;
    display: flex;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: none;
  }
  button.seat::after {
    content: '';
    position: absolute;
    inset: -3px;
    border: 2px solid transparent;
    border-radius: 50%;
  }
  button.seat:hover::after,
  .seat--pointed::after {
    border-color: var(--piui-border-strong);
  }
  .seat--selected::after {
    border-color: var(--piui-accent) !important;
  }
  button.seat:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 3px;
  }
  .result {
    position: absolute;
    display: grid;
    place-items: center;
  }
  .result svg {
    position: absolute;
    inset: 0;
    transform: rotate(-90deg);
  }
  .track,
  .arc {
    fill: none;
    stroke: var(--piui-surface-2);
    stroke-width: 9;
  }
  .arc--done {
    stroke: var(--piui-mark-green);
  }
  .arc--failed {
    stroke: var(--piui-danger);
  }
  .score {
    position: relative;
    display: grid;
    justify-items: center;
    font-size: var(--piui-text-sm);
    font-variant-numeric: tabular-nums;
    line-height: 1.15;
  }
  .score strong {
    font-size: var(--piui-text-2xl);
  }
  .cap {
    position: absolute;
    display: grid;
    justify-items: center;
    font-size: var(--piui-text-sm);
    font-weight: var(--piui-weight-medium);
    line-height: 1.3;
    text-align: center;
    transform: translateX(-50%);
  }
  .cap .muted {
    max-width: 100%;
    font-size: var(--piui-text-xs);
    font-weight: var(--piui-weight-regular);
  }
  .models {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 2px 10px;
    line-height: 17px;
  }
  .model {
    display: flex;
    gap: 4px;
    align-items: center;
    min-width: 0;
  }
  .muted {
    color: var(--piui-text-muted);
  }
  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .failed {
    padding: 0;
    border: 0;
    background: none;
    color: var(--piui-danger-text);
    font-size: var(--piui-text-xs);
  }
  .failed:hover {
    text-decoration: underline;
  }
  .failed:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 2px;
  }
  .bubble {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 6px;
    max-width: 216px;
    padding: 3px 9px;
    border: 1px solid var(--piui-border);
    border-radius: 11px;
    background: var(--piui-surface-1);
    box-shadow: var(--piui-shadow-1);
    font-size: var(--piui-text-xs);
    white-space: nowrap;
    pointer-events: none;
    transform: translate(-50%, -100%);
    animation: say 180ms var(--piui-ease-out);
  }
  .bubble:has(strong) {
    max-width: min(420px, 90%);
  }
  .bubble::after {
    content: '';
    position: absolute;
    bottom: -4px;
    left: clamp(12px, calc(50% + var(--tail)), calc(100% - 12px));
    width: 7px;
    height: 7px;
    border: solid var(--piui-border);
    border-width: 0 1px 1px 0;
    background: var(--piui-surface-1);
    transform: translateX(-50%) rotate(45deg);
  }
  .bubble--below {
    transform: translate(-50%, 0);
  }
  .bubble--below::after {
    top: -4px;
    bottom: auto;
    border-width: 1px 0 0 1px;
  }
  @keyframes say {
    from { opacity: 0; }
  }
  :global(:root[data-reduced-motion='reduce']) .stage .bubble {
    animation: none;
  }
  :global(:root[data-reduced-motion='reduce']) .stage .blob {
    transition: none;
  }
</style>
