<script lang="ts">
  import { tick } from 'svelte';
  import { language, setLanguage, t, type Language } from '../../features/locale/language';
  import { Button, Dialog, Segmented, matchesShortcut } from '../../lib/ui';
  import InterfacePreview from './InterfacePreview.svelte';
  import { interfaceMode, type InterfaceMode } from './interfaceMode.svelte';

  /** The first-run question (ADR-098). It closes with an answer only, so it asks again after a restart. */
  let choice = $state<InterfaceMode>(interfaceMode.value);
  const options: { value: InterfaceMode; label: string; detail: string }[] = [
    { value: 'simple', label: 'Simple', detail: 'Just a chat with an agent.' },
    { value: 'full', label: 'Full', detail: 'Plus pipelines, automations and agent teams.' },
  ];

  /** In a short window the scrolling body would take the first focus. */
  function focusChoice(event: Event): void {
    event.preventDefault();
    document.querySelector<HTMLElement>('#interface-mode input:checked')?.focus();
  }

  /** No other shortcut acts behind the question; stopping a reply still does. */
  function holdShortcuts(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey || event.altKey || event.key === 'F6') && !matchesShortcut(event, 'Mod+.')) event.stopPropagation();
  }

  function answer(event: SubmitEvent): void {
    event.preventDefault();
    interfaceMode.set(choice);
    // The dialog returns focus to whatever had it, which is nothing on a first run.
    void tick().then(() =>
      requestAnimationFrame(() =>
        (document.querySelector<HTMLElement>('[data-nano-composer="root"] textarea') ?? document.getElementById('main'))?.focus(),
      ),
    );
  }
</script>

<svelte:window onkeydowncapture={holdShortcuts} />

<Dialog open title={$t('Choose an interface')} size="lg" dismissible={false} onOpenAutoFocus={focusChoice}>
  <form id="interface-mode" onsubmit={answer}>
    <fieldset>
      <legend class="visually-hidden">{$t('Interface')}</legend>
      {#each options as option (option.value)}
        <label class="card">
          <span class="card__picture"><InterfacePreview mode={option.value} /></span>
          <span class="card__name">
            <input type="radio" name="interface-mode" value={option.value} bind:group={choice} aria-describedby="interface-mode-{option.value}" aria-label={$t(option.label)} />
            {$t(option.label)}
          </span>
          <span class="card__detail" id="interface-mode-{option.value}">{$t(option.detail)}</span>
        </label>
      {/each}
    </fieldset>
  </form>
  {#snippet footer()}
    <div class="foot">
      <Segmented
        label={$t('Language')}
        value={$language}
        options={[{ value: 'en', label: 'English' }, { value: 'ru', label: 'Русский' }]}
        onValueChange={(value: Language) => setLanguage(value)}
      />
      <Button variant="primary" type="submit" form="interface-mode">{$t('Continue')}</Button>
    </div>
  {/snippet}
</Dialog>

<style>
  fieldset {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin: 0;
    padding: 2px;
    border: 0;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 12px;
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-lg);
    cursor: pointer;
  }
  .card:hover {
    background: var(--piui-hover);
  }
  .card:has(input:checked) {
    border-color: var(--piui-action);
    box-shadow: 0 0 0 1px var(--piui-action);
  }
  .card:has(input:focus-visible) {
    outline: 2px solid var(--piui-focus);
    outline-offset: 3px;
  }
  .card__picture {
    overflow: hidden;
    margin-bottom: 8px;
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-md);
  }
  .card__name {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 15px;
    font-weight: 600;
  }
  .card__name input {
    margin: 0;
    accent-color: var(--piui-action);
    outline: none;
  }
  .card__detail {
    color: var(--piui-text-muted);
  }
  .foot {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  @media (max-width: 560px) {
    fieldset {
      grid-template-columns: 1fr;
    }
  }
</style>
