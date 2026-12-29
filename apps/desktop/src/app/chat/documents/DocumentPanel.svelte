<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import X from '@lucide/svelte/icons/x';
  import { t } from '../../../features/locale/language';
  import { CHAT_DOCUMENT_ERRORS, readChatDocument, writeChatDocument } from '../../../host-api/chatDocumentsClient';
  import { decideDocx, readDocx, type DocxDocument } from '../../../lib/ooxml/docx';
  import { readXlsx, type Sheet, type Workbook } from '../../../lib/ooxml/xlsx';
  import { Button, IconButton, Spinner } from '../../../lib/ui';
  import { errorMessage } from '../../workspaceStore.svelte';
  import { describeChange } from './describeChange';
  import { documentKind } from './documentKind';
  import DocxBlocks from './DocxBlocks.svelte';
  import SheetView from './SheetView.svelte';

  interface Props {
    sessionId: string;
    fileId: string;
    name: string;
    onClose: () => void;
    onSave: () => void;
    onReveal?: () => void;
  }
  let { sessionId, fileId, name, onClose, onSave, onReveal }: Props = $props();

  let doc = $state.raw<DocxDocument>();
  let book = $state.raw<Workbook>();
  let sheet = $state.raw<Sheet>();
  let sheetIndex = $state(0);
  let images = $state.raw(new Map<string, string>());
  let active = $state('');
  let failed = $state(false);
  let notice = $state('');
  let busy = $state(true);
  let body = $state<HTMLElement>();
  /** The file as shown; a decision is computed from these bytes and written only over this revision. */
  let loaded: { bytes: Uint8Array; revision: string } | undefined;
  let closed = false;

  function revoke(): void {
    for (const url of images.values()) URL.revokeObjectURL(url);
    images = new Map();
  }
  onDestroy(() => {
    closed = true;
    revoke();
  });

  async function show(bytes: Uint8Array, revision: string): Promise<void> {
    if (documentKind(name) === 'xlsx') {
      const workbook = await readXlsx(bytes);
      const first = await workbook.sheet(0);
      if (closed) return;
      book = workbook;
      sheet = first;
      sheetIndex = 0;
    } else {
      const parsed = await readDocx(bytes);
      if (closed) return;
      revoke();
      images = new Map([...parsed.images].map(([path, image]) => [path, URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: image.type }))]));
      doc = parsed;
    }
    loaded = { bytes, revision };
  }

  async function load(): Promise<void> {
    busy = true;
    failed = false;
    try {
      const file = await readChatDocument(sessionId, fileId);
      await show(file.bytes, file.revision);
    } catch {
      if (!closed) failed = true;
    }
    if (!closed) busy = false;
  }
  void load();

  async function openSheet(index: number): Promise<void> {
    if (!book || index === sheetIndex) return;
    sheetIndex = index;
    sheet = undefined;
    try {
      const next = await book.sheet(index);
      if (!closed && sheetIndex === index) sheet = next;
    } catch {
      if (!closed) failed = true;
    }
  }

  async function decide(ids: readonly string[] | null, accept: boolean): Promise<void> {
    if (busy || !loaded) return;
    busy = true;
    notice = '';
    try {
      const bytes = await decideDocx(loaded.bytes, ids, accept);
      const revision = await writeChatDocument(sessionId, fileId, loaded.revision, bytes);
      await show(bytes, revision);
    } catch (error) {
      const message = errorMessage(error);
      if (closed) return;
      // Show what is on disk now, then say why nothing was written.
      await load();
      notice = Object.values(CHAT_DOCUMENT_ERRORS).includes(message) ? message : 'The file action could not be completed.';
    }
    if (!closed) busy = false;
  }

  async function focus(key: string): Promise<void> {
    active = key;
    await tick();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    for (const node of body?.querySelectorAll(`[data-key="${CSS.escape(key)}"], [data-card="${CSS.escape(key)}"]`) ?? []) {
      node.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    }
  }

  const day = (value: string): string => (/^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '');
  const hasRail = $derived(doc !== undefined && (doc.changes.length > 0 || doc.comments.length > 0));
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape closes the panel that has the focus.) -->
<aside class="document" aria-label={name} bind:this={body} onkeydown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose(); }}>
  <header>
    <h2 title={name}>{name}</h2>
    <Button size="sm" variant="ghost" onclick={onSave}>{$t('Save as…')}</Button>
    <IconButton label={$t('Close document')} size="sm" onclick={onClose}><X /></IconButton>
  </header>
  {#if notice}<p class="notice" role="alert">{$t(notice)}</p>{/if}
  {#if failed}
    <div class="failed">
      <p role="alert">{$t('This document cannot be shown.')}</p>
      {#if onReveal}<Button size="sm" onclick={onReveal}>{$t('Open containing folder')}</Button>{/if}
    </div>
  {:else if doc}
    {#if doc.changes.length}
      <div class="all">
        <span>{$t('Changes ({0})', [doc.changes.length])}</span>
        <Button size="sm" variant="ghost" disabled={busy} onclick={() => void decide(null, false)}>{$t('Reject all')}</Button>
        <Button size="sm" disabled={busy} onclick={() => void decide(null, true)}>{$t('Accept all')}</Button>
      </div>
    {/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll region must support keyboard scrolling.) -->
    <div class="page" tabindex="0" role="region" aria-label={$t('Document')}>
      {#each doc.sections as section, index (index)}
        <section class={section.name}><DocxBlocks blocks={section.blocks} {images} {active} onPick={(key) => void focus(key)} /></section>
      {/each}
    </div>
    {#if hasRail}
      <ul class="rail" aria-label={$t('Changes and comments')}>
        {#each doc.changes as change (change.key)}
          {@const text = describeChange(change, $t)}
          <li class:active={active === change.key} data-card={change.key}>
            <button type="button" class="card" onclick={() => void focus(change.key)}>
              <span class="who">{change.author} <time>{day(change.date)}</time></span>
              <span>{text}</span>
            </button>
            <IconButton label={`${$t('Reject change')}: ${text}`} size="sm" disabled={busy} onclick={() => void decide(change.ids, false)}><X /></IconButton>
            <IconButton label={`${$t('Accept change')}: ${text}`} size="sm" disabled={busy} onclick={() => void decide(change.ids, true)}><Check /></IconButton>
          </li>
        {/each}
        {#each doc.comments as comment (comment.id)}
          <li class:active={active === `c${comment.id}`} data-card={`c${comment.id}`}>
            <button type="button" class="card" onclick={() => void focus(`c${comment.id}`)}>
              <span class="who">{comment.author} <time>{day(comment.date)}</time></span>
              <span>{comment.text}</span>
              {#each comment.replies as reply (reply.id)}
                <span class="who reply">{reply.author} <time>{day(reply.date)}</time></span>
                <span>{reply.text}</span>
              {/each}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {:else if book}
    {#if book.sheets.length > 1}
      <div class="sheets" role="group" aria-label={$t('Sheets')}>
        {#each book.sheets as item, index (index)}
          <Button size="sm" variant={index === sheetIndex ? 'secondary' : 'ghost'} aria-pressed={index === sheetIndex} onclick={() => void openSheet(index)}>{item.name}</Button>
        {/each}
      </div>
    {/if}
    {#if sheet}
      {#if sheet.truncated}<p class="notice">{$t('Only part of the sheet is shown.')}</p>{/if}
      {#key sheetIndex}<SheetView {sheet} label={book.sheets[sheetIndex]?.name ?? name} />{/key}
    {:else}
      <div class="failed"><Spinner /></div>
    {/if}
  {:else}
    <div class="failed"><Spinner /></div>
  {/if}
</aside>

<style>
  .document {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-left: 1px solid var(--piui-border-subtle);
    background: var(--piui-bg-raised);
  }
  header, .all {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    flex: none;
    padding: 0 var(--piui-space-2) 0 var(--piui-space-4);
    border-bottom: 1px solid var(--piui-border-subtle);
  }
  header { height: var(--piui-header-height); }
  .all { min-height: var(--piui-header-height); }
  h2, .all span {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  h2 { font-size: var(--piui-text-md); font-weight: var(--piui-weight-semibold); }
  .all span { color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .notice { margin: 0; padding: var(--piui-space-2) var(--piui-space-4); color: var(--piui-warning-text); font-size: var(--piui-text-sm); }
  .failed { display: grid; justify-items: center; gap: var(--piui-space-3); padding: var(--piui-space-6); }
  .page {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: var(--piui-space-6);
    background: var(--piui-surface-1);
    color: var(--piui-text);
    line-height: 1.5;
  }
  .header, .footer, .notes { color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .rail {
    flex: none;
    max-height: 40%;
    margin: 0;
    padding: var(--piui-space-2);
    overflow-y: auto;
    border-top: 1px solid var(--piui-border-subtle);
    list-style: none;
  }
  li { display: flex; align-items: start; gap: var(--piui-space-1); border-radius: var(--piui-radius-sm); }
  li.active { background: var(--piui-surface-1); }
  .card {
    display: grid;
    flex: 1;
    min-width: 0;
    padding: var(--piui-space-2);
    border: 0;
    background: transparent;
    color: var(--piui-text);
    font: inherit;
    font-size: var(--piui-text-sm);
    text-align: start;
    overflow-wrap: anywhere;
    white-space: pre-line;
    cursor: pointer;
  }
  .who { color: var(--piui-text-muted); font-size: var(--piui-text-xs); }
  .reply { margin-block-start: var(--piui-space-2); }
  .sheets { display: flex; flex: none; gap: var(--piui-space-1); padding: var(--piui-space-1) var(--piui-space-2); overflow-x: auto; }
</style>
