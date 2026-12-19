<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { revisionCopy } from '../../features/locale/revisionReview';
  import { compareRevisions, highlight, reviewDetails, visibleSpace, type Decision, type RevisionReview } from './revisionReview';
  import { unsafeCueText } from './timedCues';
  import type { RevisionReviewOptionsV1 } from '../../../../../contracts/revision-review-v1';

  /** Present only for the separate view-only entry. Fixed for the life of the mount. */
  type ReadLabels = { readonly earlier: string; readonly later: string };
  let { language, original, revision, apply, read = undefined }: Omit<RevisionReviewOptionsV1, 'contractVersion'> & { read?: ReadLabels } = $props();
  const view = untrack(() => read);
  const text = $derived(revisionCopy[language]);
  let left = $state(untrack(() => original));
  let right = $state(untrack(() => revision));
  let terms = $state('');
  // View only: compare at once. There are no editable texts to return to.
  let review = $state.raw<RevisionReview | undefined>(untrack(() => view ? compareRevisions(original, revision) : undefined));
  const sizes = untrack(() => [original.split('\n').length, revision.split('\n').length]);
  let choices = $state<(Decision | undefined)[]>([]);
  let index = $state(0);
  let count = $state(0);
  let confirmed = $state(false);
  let applying = $state(false);
  let failed = $state(false);
  let applied = $state(false);
  let start = $state<HTMLElement>();
  let input = $state<HTMLTextAreaElement>();
  const invalid = $derived([left, right, terms].some(unsafeCueText));
  const current = $derived(review?.changes[index]);
  // View only never completes: no final text, consent or hand-off exists there.
  const complete = $derived(!view && !!review && count === review.changes.length);
  const result = $derived(complete ? review?.finish(choices) : undefined);
  const hints = $derived(current ? reviewDetails(current, terms) : []);

  /** Moves focus to the summary after the owner's explicit request. */
  export function focus() {
    start?.focus();
  }

  async function compare() {
    if (view || invalid || !left.trim() || !right.trim()) return;
    review = compareRevisions(left, right);
    index = count = 0;
    choices = [];
    confirmed = failed = false;
    await tick();
    start?.focus();
  }

  async function edit() {
    if (view || applying) return;
    review = undefined;
    choices = [];
    confirmed = failed = false;
    await tick();
    input?.focus();
  }

  function decide(value: Decision) {
    if (view || applying || !current || choices[index] === value) return;
    if (!choices[index]) count++;
    confirmed = failed = false;
    choices[index] = value;
  }

  async function handoff() {
    if (view || !confirmed || applying || !result?.trim() || invalid) return;
    applying = true;
    failed = false;
    try {
      applied = await apply(result, left);
      failed = !applied;
    } catch {
      failed = true;
    } finally {
      confirmed = applying = false;
    }
  }
</script>

{#snippet paragraph(label: string, line: number | undefined, body: string, other: string, gap?: string)}
  {@const spaces = body !== other && body.replace(/\s/gu, '') === other.replace(/\s/gu, '')}
  {@const parts = spaces ? highlight(visibleSpace(body), visibleSpace(other)) : highlight(body, other)}
  <div class="version">
    <strong>{label}{line ? ' · ' + (view ? text.fragment : text.line) + ' ' + line : ''}</strong>
    {#if spaces}<small>{text.gapKey}</small>{/if}
    {#if gap}<small>{text.gap} {visibleSpace(gap)}</small>{/if}
    <p>{parts[0]}{#if parts[1]}<mark>{parts[1]}</mark>{/if}{parts[2] || (!body ? '—' : '')}</p>
  </div>
{/snippet}

<fieldset data-nano-revision data-mode={view ? 'read' : undefined} disabled={applying}>
  <legend>{view ? text.readTitle : text.title}</legend>
  {#if applied}
    <p role="status">{text.done}</p>
    <details><summary>{text.original}</summary>
      <textarea aria-label={text.original} readonly rows="5" value={left} autocomplete="off" spellcheck={false}></textarea>
    </details>
  {:else if !review && !view}
    <p>{text.private} {text.lines}</p>
    <div class="pair">
      <label>{text.original}
        <textarea rows="6" bind:this={input} bind:value={left} autocomplete="off" {...{ autocorrect: 'off', autocapitalize: 'off' }} spellcheck={false}></textarea>
      </label>
      <label>{text.revision}
        <textarea rows="6" bind:value={right} autocomplete="off" {...{ autocorrect: 'off', autocapitalize: 'off' }} spellcheck={false}></textarea>
      </label>
    </div>
    <details>
      <summary>{text.extra}</summary>
      <label>{text.words}
        <textarea rows="3" bind:value={terms} autocomplete="off" {...{ autocorrect: 'off', autocapitalize: 'off' }} spellcheck={false}></textarea>
      </label>
      <small>{text.hint}</small>
    </details>
    {#if invalid}<p role="alert">{text.invalid}</p>{/if}
    <button type="button" class="primary" disabled={invalid || !left.trim() || !right.trim()} onclick={() => void compare()}>{text.run}</button>
  {:else if review}
    {#if view}
      <p>{text.readScope}</p>
      <ul>
        <li>{view.earlier} · {text.fragments} {sizes[0]}</li>
        <li>{view.later} · {text.fragments} {sizes[1]}</li>
      </ul>
    {/if}
    <div class="bar">
      {#if view}
        <strong tabindex="-1" bind:this={start}>{review.changes.length ? text.count + ' ' + review.changes.length : text.readSame}</strong>
      {:else}
        <strong tabindex="-1" bind:this={start} role="status">{review.changes.length ? text.progress + ' ' + count + ' / ' + review.changes.length : text.same}</strong>
        <button type="button" onclick={() => void edit()}>{text.edit}</button>
      {/if}
    </div>
    {#if current}
      <div class="bar navigation">
        <button type="button" disabled={index === 0} onclick={() => index--}>{text.back}</button>
        <select aria-label={text.change} bind:value={index}>
          {#each review.changes as _, i}
            <option value={i}>{choices[i] ? '✓ ' : ''}{i + 1}</option>
          {/each}
        </select>
        <button type="button" disabled={index === review.changes.length - 1} onclick={() => index++}>{text.forward}</button>
        <strong role="status">{text[current.kind]}</strong>
      </div>
      <div class="pair" aria-live="polite">
        {@render paragraph(view ? text.old + ' · ' + view.earlier : text.old, current.before?.line, current.before?.text ?? '', current.after?.text ?? '', current.gapChanged ? current.before?.gap : undefined)}
        {@render paragraph(view ? text.next + ' · ' + view.later : text.next, current.after?.line, current.after?.text ?? '', current.before?.text ?? '', current.gapChanged ? current.after?.gap : undefined)}
      </div>
      {#if current.gapChanged || current.kind === 'spacing'}<small>{text.gapKey}</small>{/if}
      {#if hints.length}
        <dl>
          {#each hints as hint}
            <dt>{text[hint.key]}</dt>
            <dd>{hint.old.join(' · ') || '—'} → {hint.next.join(' · ') || '—'}</dd>
          {/each}
        </dl>
      {/if}
      {#if view}
        <small>{text.readWarning}</small>
      {:else}
        <div role="group" aria-label={text.change + ' ' + (index + 1)} class="bar">
          <button type="button" aria-pressed={choices[index] === 'keep'} onclick={() => decide('keep')}>{text.no}</button>
          <button type="button" aria-pressed={choices[index] === 'take'} onclick={() => decide('take')}>{text.yes}</button>
        </div>
        <small role="status">{choices[index] ? text.chosen + ' · ' + (choices[index] === 'take' ? text.yes : text.no) : text.none}</small>
        {#if !complete && choices[index] && index === review.changes.length - 1}
          <button type="button" onclick={() => { index = review!.changes.findIndex((_, i) => !choices[i]); }}>{text.pending}</button>
        {/if}
      {/if}
    {/if}
    {#if complete && result !== undefined}
      <label>{text.result}<textarea rows="6" value={result} readonly spellcheck={false} autocomplete="off"></textarea></label>
      {#if result.trim()}
        <small>{text.warning}</small>
        <small>{text.effect}</small>
        <label class="check"><input type="checkbox" bind:checked={confirmed} />{text.confirm}</label>
        <button type="button" class="primary" disabled={!confirmed || applying} onclick={() => void handoff()}>{text.commit}</button>
        {#if failed}<p role="alert">{text.failed}</p>{/if}
      {:else}
        <p role="alert">{text.empty}</p>
      {/if}
    {/if}
  {/if}
</fieldset>

<style>
  [data-nano-revision] {
    --edge: var(--piui-border, var(--hermes-line, currentColor));
    --active: var(--piui-focus, var(--hermes-accent, Highlight));
    --unit: var(--piui-space-2, .5rem);
    display: grid;
    gap: calc(var(--unit) * 1.5);
    margin: 0;
    border: 1px solid var(--edge);
    border-radius: var(--piui-radius-md, .5rem);
    padding: calc(var(--unit) * 1.5);
    color: inherit;
    text-align: start;
    overflow-wrap: anywhere;
  }
  [data-nano-revision], [data-nano-revision] * { min-width: 0; box-sizing: border-box; }
  [data-nano-revision] legend { padding-inline: var(--unit); font-weight: 600; }
  [data-nano-revision] :is(label, .pair, .version) { display: grid; gap: var(--unit); align-content: start; }
  [data-nano-revision] .pair { grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); }
  [data-nano-revision] .bar, [data-nano-revision] label.check { display: flex; align-items: center; gap: var(--unit); }
  [data-nano-revision] .bar { flex-wrap: wrap; justify-content: space-between; }
  [data-nano-revision] :is(p, dd, dl, ul) { margin: 0; }
  [data-nano-revision] ul { padding-inline-start: 1.25em; }
  [data-nano-revision] :is(p, dd) { white-space: pre-wrap; }
  [data-nano-revision] .version { border-inline-start: 2px solid var(--edge); padding-inline-start: var(--unit); }
  [data-nano-revision] mark { color: inherit; background: color-mix(in srgb, var(--active) 16%, transparent); text-decoration: underline; }
  [data-nano-revision] dt { font-size: .9em; font-weight: 600; }
  [data-nano-revision] dd + dt { margin-top: var(--unit); }
  [data-nano-revision] :is(button, textarea, select, option) {
    max-width: 100%;
    padding: var(--unit);
    font: inherit;
    color: var(--piui-text, var(--hermes-text, CanvasText));
    background: var(--piui-bg, var(--hermes-panel, Canvas));
    border: 1px solid var(--edge);
    border-radius: var(--piui-radius-md, .5rem);
  }
  [data-nano-revision] textarea { resize: vertical; width: 100%; }
  [data-nano-revision] .navigation { justify-content: flex-start; }
  [data-nano-revision] .navigation :is(button, select) { padding-inline: calc(var(--unit) * .75); }
  [data-nano-revision] .navigation select { flex: none; width: auto; }
  [data-nano-revision] .navigation strong { flex: 1 0 auto; }
  [data-nano-revision] input { flex: none; }
  [data-nano-revision] :is(button, summary) { cursor: pointer; }
  [data-nano-revision] button { white-space: normal; justify-self: start; }
  [data-nano-revision] button[aria-pressed] { flex: 1 1 auto; }
  [data-nano-revision] :is(button[aria-pressed="true"], button.primary:enabled) {
    background: color-mix(in srgb, var(--active) 12%, transparent); border-color: var(--active); font-weight: 600;
  }
  [data-nano-revision] button:disabled { cursor: default; opacity: .55; }
  [data-nano-revision] :is(button:enabled:hover, summary:hover) { text-decoration: underline; }
  [data-nano-revision] :focus-visible { outline: 2px solid var(--active); outline-offset: 1px; }
</style>
