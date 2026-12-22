<script lang="ts">
  import Settings from '@lucide/svelte/icons/settings';
  import UserRound from '@lucide/svelte/icons/user-round';
  import { t, language } from '../../features/locale/language';
  import { IconButton } from '../../lib/ui';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { chipFor, creditsText } from '../nano/nanoView';

  interface Props {
    /** The open settings section, if settings are the current view. */
    section?: string;
    onOpen: (section: 'nano' | 'general') => void;
  }
  let { section, onOpen }: Props = $props();

  const chip = $derived(chipFor(nanoAccount.status));
  let UpdateButton = $state<typeof import('../settings/SidebarUpdateButton.svelte').default | undefined>();
  // Loaded after first paint; until then no update shows.
  $effect(() => {
    let alive = true;
    void import('../settings/SidebarUpdateButton.svelte').then((loaded) => alive && (UpdateButton = loaded.default), () => undefined);
    return () => {
      alive = false;
    };
  });
</script>

<div class="footer">
  <button type="button" class="account" data-tone={chip.tone} onclick={() => onOpen('nano')} aria-current={section === 'nano' ? 'page' : undefined}>
    <UserRound size={16} />
    <span class="label">{chip.translate ? $t(chip.label) : chip.label}</span>
    {#if chip.credits !== undefined}
      <span class="credits">{creditsText(chip.credits, $language === 'ru' ? 'ru-RU' : 'en-US', true)}<span class="visually-hidden"> {$t('credits')}</span></span>
    {/if}
  </button>
  {#if UpdateButton}
    <UpdateButton />
  {/if}
  <IconButton label={$t('Settings')} shortcut="Mod+," aria-current={section && section !== 'nano' ? 'page' : undefined} onclick={() => onOpen('general')}><Settings /></IconButton>
</div>

<style>
  .footer {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
    margin-top: auto;
    padding: var(--piui-space-2) 0;
    border-top: 1px solid var(--piui-border-subtle);
  }
  .account {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-width: 0;
    height: 30px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    text-align: left;
  }
  .account:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .footer :global([aria-current='page']) {
    background: var(--piui-selected);
    color: var(--piui-text);
  }
  .account[data-tone='warning'] :global(svg) {
    color: var(--piui-warning);
  }
  .account[data-tone='danger'] :global(svg),
  .account[data-tone='danger'] .credits {
    color: var(--piui-danger);
  }
  .credits {
    flex: none;
    font-size: var(--piui-text-xs);
    font-variant-numeric: tabular-nums;
  }
  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
