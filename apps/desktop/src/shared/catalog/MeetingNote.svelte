<script lang="ts">
  import { meetingCopy } from '../../features/locale/meetingNote';
  import { readTimedCues, unsafeCueText, type TimedCue } from './timedCues';
  import type { MeetingNoteOptionsV1 } from '../../../../../contracts/meeting-note-v1';

  let { language, append }: Pick<MeetingNoteOptionsV1, 'language' | 'append'> = $props();
  const labels = $derived(meetingCopy[language]);
  let source = $state('');
  let cues = $state.raw<TimedCue[]>([]);
  let invalid = $state(false);
  let chosen = $state('');
  let supporting = $state('');
  let speaker = $state('');
  let confirmed = $state(false);
  let decision = $state('');
  let owner = $state('');
  let deadline = $state('');
  let adding = $state(false);
  let added = $state('');
  let failed = $state(false);
  const main = $derived(chosen ? cues[Number(chosen)] : undefined);
  const due = $derived(supporting && deadline.trim() ? cues[Number(supporting)] : undefined);
  const unsafe = $derived([speaker, decision, owner, deadline].some(unsafeCueText));
  const preview = $derived(makeNote());

  function resetSource(): void {
    cues = [];
    chosen = supporting = '';
    speaker = decision = owner = deadline = added = '';
    confirmed = invalid = failed = false;
  }

  function parse(): void {
    cues = readTimedCues(source) ?? [];
    invalid = !cues.length;
  }

  function quotation(cue: TimedCue): string {
    return '[' + cue.interval + ']\n' + cue.text.split('\n').map(line => '> ' + line).join('\n');
  }

  function makeNote(): string {
    if (!main || unsafe || !decision.trim() || (deadline.trim() && !due) || (speaker.trim() && !confirmed)) return '';
    return [
      labels.decision + ' · ' + decision.trim(),
      labels.owner + ' · ' + (owner.trim() || labels.missing),
      labels.deadline + ' · ' + (deadline.trim() || labels.missing),
      labels.decisionCue + ' ' + quotation(main),
      speaker.trim() ? labels.speakerNote + ' · ' + speaker.trim() : labels.unverified,
      due ? (due === main ? labels.same : labels.deadlineCue + ' ' + quotation(due)) : '',
    ].filter(Boolean).join('\n');
  }

  async function add(): Promise<void> {
    if (!preview || adding || added === preview) return;
    const note = preview;
    adding = true;
    failed = false;
    try {
      if (await append(note)) added = note;
      else failed = true;
    } catch { failed = true; }
    finally { adding = false; }
  }
</script>

{#snippet options()}
  <option value="">{labels.choose}</option>
  {#each cues as cue, index}
    <option value={String(index)}>{cue.interval} · {cue.text}</option>
  {/each}
{/snippet}

{#snippet evidence(cue: TimedCue)}
  <div>
    <small>{cue.voice ? labels.voice + ' · ' + cue.voice : labels.unknown}</small>
    <p>{cue.interval}</p>
    <p>{cue.text}</p>
  </div>
{/snippet}

<fieldset data-nano-meeting="" disabled={adding} oninput={() => { failed = false; }}>
  <legend>{labels.title}</legend>
  <p>{labels.hint}</p>
  <label>
    {labels.source}
    <textarea rows="5" bind:value={source} oninput={resetSource} spellcheck={false} autocomplete="off"></textarea>
  </label>
  <button type="button" disabled={!source.trim() || !!cues.length} onclick={parse}>{labels.read}</button>
  {#if invalid}<p role="alert">{labels.invalid}</p>{/if}
  {#if cues.length}
    <label>
      {labels.decisionCue}
      <select bind:value={chosen} onchange={() => { confirmed = false; }}>
        {@render options()}
      </select>
    </label>
    {#if main}
      {@render evidence(main)}
      <p>{labels.optional}</p>
      <label>
        {labels.speaker}
        <input bind:value={speaker} oninput={() => { confirmed = false; }} spellcheck={false} autocomplete="off" />
      </label>
      {#if speaker.trim()}
        <label class="confirm"><input type="checkbox" bind:checked={confirmed} />{labels.checked}</label>
      {/if}
      <label>{labels.decision}<input bind:value={decision} autocomplete="off" spellcheck={false} /></label>
      <label>{labels.owner}<input bind:value={owner} autocomplete="off" spellcheck={false} /></label>
      <label>{labels.deadline}<input bind:value={deadline} autocomplete="off" spellcheck={false}
        oninput={() => { supporting = ''; }} /></label>
      {#if deadline.trim()}
        <label>
          {labels.deadlineCue}
          <select bind:value={supporting}>{@render options()}</select>
        </label>
        {#if due}{@render evidence(due)}{/if}
      {/if}
      {#if unsafe}<p role="alert">{labels.controls}</p>{/if}
      {#if preview}
        <label>{labels.preview}<textarea readonly rows="7" value={preview} autocomplete="off" spellcheck={false}></textarea></label>
      {/if}
      <button type="button" disabled={!preview || added === preview} onclick={() => void add()}>{labels.add}</button>
      {#if preview && added === preview}<p role="status">{labels.added}</p>{/if}
      {#if failed}<p role="alert">{labels.failed}</p>{/if}
    {/if}
  {/if}
</fieldset>

<style>
  [data-nano-meeting], [data-nano-meeting] label {
    display: grid;
    min-width: 0;
    gap: var(--piui-space-2, .5rem);
    overflow-wrap: anywhere;
  }
  [data-nano-meeting] {
    padding: var(--piui-space-3, .75rem);
    border: 1px solid var(--piui-border, var(--hermes-line, currentColor));
    border-radius: var(--piui-radius-md, .5rem);
    color: inherit;
    text-align: start;
  }
  [data-nano-meeting] label.confirm { display: flex; align-items: start; }
  [data-nano-meeting] p { white-space: pre-wrap; margin: 0; }
  [data-nano-meeting] :is(input, select, option, textarea, button) {
    min-width: 0; max-width: 100%; box-sizing: border-box; font: inherit;
    color: var(--piui-text, var(--hermes-text, CanvasText));
    background: var(--piui-bg, var(--hermes-panel, Canvas));
    padding: var(--piui-space-2, .5rem);
    border: 1px solid var(--piui-border, var(--hermes-line, currentColor));
    border-radius: var(--piui-radius-md, .5rem);
  }
  [data-nano-meeting] textarea { resize: vertical; }
  [data-nano-meeting] button { justify-self: start; white-space: normal; cursor: pointer; }
  [data-nano-meeting] button:disabled { opacity: .55; cursor: default; }
  [data-nano-meeting] :focus-visible { outline: 2px solid var(--piui-focus, Highlight); }
</style>
