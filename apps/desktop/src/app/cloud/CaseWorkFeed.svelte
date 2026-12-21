<script lang="ts">
  import { onDestroy } from 'svelte';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import FilePlus2 from '@lucide/svelte/icons/file-plus-2';
  import type { CaseDesk, CaseView } from '../../../../../contracts/nano-cloud-cases-v2';
  import type {
    WorkAppendCommand,
    WorkCaseFeed,
    WorkEntry,
    WorkEntryOrigin,
    WorkPickedMaterial,
    WorkReferenceInput,
    WorkReferenceKind,
    WorkReferenceView,
  } from '../../../../../contracts/nano-cloud-work-cases-v1';
  import { language, t } from '../../features/locale/language';
  import { Button, Input, Textarea } from '../../lib/ui';
  import { caseMoney } from '../../shared/work/caseFact';
  import { formatWorkBytes, validWorkReferenceInput } from '../../host-api/nanoCloudWorkCases';
  import { describeWorkCaseProblem, type CaseFeed } from './caseFeed.svelte';

  let { feed, desk, view, workFeed }: {
    feed: CaseFeed;
    desk: CaseDesk;
    view: CaseView;
    workFeed: WorkCaseFeed;
  } = $props();

  type AttachMode = 'none' | 'file' | 'reference';

  let message = $state('');
  let attach = $state<AttachMode>('none');
  let picked = $state.raw<WorkPickedMaterial | undefined>();
  let picking = $state(false);
  let refKind = $state<WorkReferenceKind | ''>('');
  let refId = $state('');
  let refRevision = $state('');
  let refPosition = $state('');
  let refPolicyVersion = $state('');
  let problem = $state<string | undefined>();
  // Frozen unconfirmed request kept in memory only; explicit retry reuses its exact requestId.
  let frozen = $state.raw<WorkAppendCommand | undefined>();
  let unconfirmed = $state(false);
  let mounted = true;

  const canAppend = $derived(workFeed.state === 'open' && workFeed.actions.includes('append'));
  const canReference = $derived(workFeed.scope !== 'case' && desk.canUseDepartment);
  const pendingEntry = $derived(
    frozen ? feed.pending.find((entry) => entry.requestId === frozen?.requestId) : undefined,
  );
  const blockedOther = $derived(
    feed.blockedWork('work-append', workFeed.caseId, frozen?.requestId),
  );
  const locked = $derived(
    feed.writing || feed.checking || feed.opening || picking || !!feed.savingMaterial || blockedOther,
  );
  const entries = $derived([...workFeed.entries].reverse());

  $effect(() => {
    if (!canReference && attach === 'reference') {
      attach = 'none';
      clearReference();
    }
  });

  // A newer feed version can come from another device or a handover, so it does
  // not prove that this request was saved. Only its server receipt clears the draft.
  const verified = new Set<string>();
  $effect(() => {
    if (!unconfirmed || !frozen || feed.writing) return;
    if (feed.confirmedRequest === frozen.requestId) {
      clearDraft();
    } else if (!pendingEntry) {
      // The reminder was removed without a receipt: unlock and keep the text.
      unconfirmed = false;
      frozen = undefined;
    } else if (workFeed.version !== frozen.version && !feed.checking && !verified.has(frozen.requestId)) {
      verified.add(frozen.requestId);
      void feed.check(pendingEntry, true);
    }
  });

  function clearDraft() {
    const prior = picked;
    message = '';
    attach = 'none';
    picked = undefined;
    clearReference();
    frozen = undefined;
    unconfirmed = false;
    problem = undefined;
    void releaseFile(prior);
  }

  function clearReference() {
    refKind = '';
    refId = '';
    refRevision = '';
    refPosition = '';
    refPolicyVersion = '';
  }

  function positiveInt(raw: string): number | undefined {
    const trimmed = raw.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
    const value = Number(trimmed);
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }

  function buildReference(): WorkReferenceInput | undefined {
    const id = refId.trim().toLowerCase();
    switch (refKind) {
      case 'department_document': {
        const revision = positiveInt(refRevision);
        const position = positiveInt(refPosition);
        const policyVersion = refPolicyVersion.trim().toLowerCase();
        if (!revision || !position) return undefined;
        const candidate: WorkReferenceInput = {
          kind: 'department_document',
          id,
          revision,
          position,
          policyVersion,
        };
        return validWorkReferenceInput(candidate) ? candidate : undefined;
      }
      case 'department_publication': {
        const position = refPosition.trim() ? positiveInt(refPosition) : undefined;
        if (refPosition.trim() && position === undefined) return undefined;
        const candidate: WorkReferenceInput = position === undefined
          ? { kind: 'department_publication', id }
          : { kind: 'department_publication', id, position };
        return validWorkReferenceInput(candidate) ? candidate : undefined;
      }
      case 'department_source_row': {
        const policyVersion = refPolicyVersion.trim().toLowerCase();
        const candidate: WorkReferenceInput = {
          kind: 'department_source_row',
          id,
          policyVersion,
        };
        return validWorkReferenceInput(candidate) ? candidate : undefined;
      }
      case 'department_guide': {
        const revision = positiveInt(refRevision);
        if (!revision) return undefined;
        const candidate: WorkReferenceInput = {
          kind: 'department_guide',
          id,
          revision,
        };
        return validWorkReferenceInput(candidate) ? candidate : undefined;
      }
      default:
        return undefined;
    }
  }

  async function releaseFile(item: WorkPickedMaterial | undefined) {
    if (item) await feed.workClient?.release(item.handle).catch(() => undefined);
  }

  function setAttach(next: AttachMode) {
    if (locked || unconfirmed || attach === next) return;
    attach = next;
    problem = undefined;
    if (next !== 'file') {
      const prior = picked;
      picked = undefined;
      void releaseFile(prior);
    }
    if (next !== 'reference') clearReference();
  }

  async function chooseFile() {
    if (locked || unconfirmed || !feed.workClient) return;
    picking = true;
    problem = undefined;
    try {
      const next = await feed.workClient.pick();
      if (!next) return;
      if (!mounted) {
        await releaseFile(next);
        return;
      }
      const prior = picked;
      picked = next;
      await releaseFile(prior);
    } catch (error) {
      if (mounted) problem = describeWorkCaseProblem(error);
    } finally {
      picking = false;
    }
  }

  function removeFile() {
    if (locked || unconfirmed) return;
    const prior = picked;
    picked = undefined;
    problem = undefined;
    void releaseFile(prior);
  }

  async function submit() {
    if (locked || !canAppend || !mounted) return;
    problem = undefined;
    let command = frozen;
    if (!unconfirmed || !command) {
      const cleanMessage = message.trim() ? message : undefined;
      let reference: WorkReferenceInput | undefined;
      if (attach === 'reference' && canReference) {
        reference = buildReference();
        if (!reference) {
          problem = 'Check the department material details before continuing.';
          return;
        }
      }
      const materialHandle = attach === 'file' ? picked?.handle : undefined;
      if (attach === 'file' && !materialHandle) {
        problem = 'Choose a file or switch to no attachment.';
        return;
      }
      if (!cleanMessage && !reference && !materialHandle) {
        problem = 'Write a message or add an attachment.';
        return;
      }
      command = {
        id: workFeed.caseId,
        requestId: crypto.randomUUID(),
        deskVersion: workFeed.deskVersion,
        version: workFeed.version,
        ...(cleanMessage !== undefined ? { message: cleanMessage } : {}),
        ...(reference !== undefined ? { reference } : {}),
        ...(materialHandle !== undefined ? { materialHandle } : {}),
      };
    }
    const outcome = await feed.appendWork(command);
    if (!mounted) return;
    if (outcome === 'confirmed') {
      clearDraft();
    } else if (outcome === 'unconfirmed') {
      frozen = command;
      unconfirmed = true;
    } else {
      frozen = undefined;
      unconfirmed = false;
    }
  }

  async function checkReceipt() {
    if (!pendingEntry || feed.checking || feed.writing) return;
    await feed.check(pendingEntry);
  }

  function originLabel(origin: WorkEntryOrigin): string {
    switch (origin) {
      case 'department_document': return 'Department document';
      case 'department_publication': return 'Department publication';
      case 'department_source_row': return 'Department source row';
      case 'department_guide': return 'Department guide';
      case 'case_material': return 'Case file';
      default: return 'Message';
    }
  }

  function entryTitle(entry: WorkEntry): string {
    switch (entry.entryKind) {
      case 'reference': return `${$t('Department material')} · ${$t(originLabel(entry.originKind))}`;
      case 'material': return $t('Case file');
      default: return $t('Message');
    }
  }

  function place(format: string | null, position: number): string {
    return format === 'pdf' ? $t('Page {0}', [position]) : $t('Paragraph {0}', [position]);
  }

  function period(from: string | null, through: string | null): string {
    if (!from) return '';
    return through ? $t('from {0} through {1}', [from, through]) : $t('from {0}', [from]);
  }

  function referenceHeading(reference: WorkReferenceView): string {
    const base = reference.title ?? $t(originLabel(reference.originKind));
    return reference.revision !== null ? `${base} · ${$t('Revision {0}', [reference.revision])}` : base;
  }

  function date(value: string): string {
    const instant = new Date(value);
    return Number.isFinite(instant.getTime())
      ? instant.toLocaleString($language, { dateStyle: 'medium', timeStyle: 'short' })
      : '—';
  }

  onDestroy(() => {
    mounted = false;
    void releaseFile(picked);
  });
</script>

<section class="work-feed" aria-label={$t('Work feed')}>
  <div class="feed-head">
    <h2>{$t('Work feed')}</h2>
    <p class="caption">
      {$t('Version {0} · entries {1} · files {2}', [workFeed.version, workFeed.entries.length, workFeed.materials.length])}
      · {$t('Organization server. You can continue on another device.')}
    </p>
  </div>

  {#if canAppend}
    <div class="composer" role="group" aria-label={$t('New feed entry')}>
      <label for="work-entry-message">{$t('Work message')}</label>
      <Textarea
        id="work-entry-message"
        bind:value={message}
        minRows={3}
        disabled={locked || unconfirmed}
        placeholder={$t('What was done, next steps, agreements')}
      />

      <fieldset class="attach-modes" disabled={locked || unconfirmed}>
        <legend>{$t('Attachment')}</legend>
        <label class="choice">
          <input type="radio" name="work-append-attach" checked={attach === 'none'} onchange={() => setAttach('none')} />
          <span>{$t('No attachment')}</span>
        </label>
        <label class="choice">
          <input type="radio" name="work-append-attach" checked={attach === 'file'} onchange={() => setAttach('file')} />
          <span>{$t('File')}</span>
        </label>
        {#if canReference}
          <label class="choice">
            <input
              type="radio"
              name="work-append-attach"
              checked={attach === 'reference'}
              onchange={() => setAttach('reference')}
            />
            <span>{$t('Department material')}</span>
          </label>
        {/if}
      </fieldset>

      {#if attach === 'file'}
        <div class="file">
          <Button size="sm" disabled={locked || unconfirmed} loading={picking} onclick={() => void chooseFile()}>
            <FilePlus2 size={15} />{$t('Choose file')}
          </Button>
          {#if picked}
            <span>{picked.name} · {formatWorkBytes(picked.size, $language)}</span>
            <Button size="sm" variant="ghost" disabled={locked || unconfirmed} onclick={removeFile}>
              {$t('Remove file')}
            </Button>
          {/if}
        </div>
        {#if picked}
          <p class="caption">
            {$t('The file is stored inside this organization case and stays available to the responsible person.')}
          </p>
        {/if}
      {:else if attach === 'reference' && canReference}
        <div class="ref-box">
          <label for="work-append-ref-kind">{$t('Material type')}</label>
          <select id="work-append-ref-kind" bind:value={refKind} disabled={locked || unconfirmed}>
            <option value="" disabled>{$t('Select material type')}</option>
            <option value="department_guide">{$t('Department guide')}</option>
            <option value="department_document">{$t('Department document')}</option>
            <option value="department_publication">{$t('Department publication')}</option>
            <option value="department_source_row">{$t('Department source row')}</option>
          </select>
          {#if refKind}
            <label for="work-append-ref-id">{$t('Material ID')}</label>
            <Input id="work-append-ref-id" bind:value={refId} disabled={locked || unconfirmed} placeholder="00000000-0000-0000-0000-000000000000" />
            {#if refKind === 'department_guide' || refKind === 'department_document'}
              <label for="work-append-ref-rev">{$t('Material revision')}</label>
              <Input id="work-append-ref-rev" bind:value={refRevision} disabled={locked || unconfirmed} inputmode="numeric" placeholder="1" />
            {/if}
            {#if refKind === 'department_document' || refKind === 'department_publication'}
              <label for="work-append-ref-pos">
                {$t(refKind === 'department_publication' ? 'Line number (optional)' : 'Fragment or page number')}
              </label>
              <Input id="work-append-ref-pos" bind:value={refPosition} disabled={locked || unconfirmed} inputmode="numeric" placeholder="1" />
            {/if}
            {#if refKind === 'department_document' || refKind === 'department_source_row'}
              <label for="work-append-ref-policy">{$t('Rules version ID')}</label>
              <Input id="work-append-ref-policy" bind:value={refPolicyVersion} disabled={locked || unconfirmed} placeholder="00000000-0000-0000-0000-000000000000" />
            {/if}
          {/if}
          <div class="actions">
            <span class="caption">
              {$t('Only a reference is stored in the feed. The server checks department permissions on every read.')}
            </span>
            <Button size="sm" variant="ghost" disabled={feed.writing || feed.opening} onclick={() => void feed.openInCloud(view.card.id)}>
              <ExternalLink size={14} />{$t('Browse department materials in Nano Cloud')}
            </Button>
          </div>
        </div>
      {/if}

      {#if unconfirmed && frozen}
        <div class="unconfirmed" role="status">
          <p>{$t('No confirmation from the server yet. Check the receipt first. Sending the same data again will not create a duplicate.')}</p>
          <div class="actions">
            <Button size="sm" disabled={feed.checking || feed.writing || !pendingEntry} onclick={() => void checkReceipt()}>
              {$t('Check receipt')}
            </Button>
            <Button size="sm" variant="primary" disabled={locked} onclick={() => void submit()}>
              {$t('Send again')}
            </Button>
          </div>
        </div>
      {/if}

      {#if problem}<p class="error" role="alert">{$t(problem)}</p>{/if}

      <div class="actions">
        {#if !unconfirmed}
          <Button variant="primary" disabled={locked} onclick={() => void submit()}>
            {$t('Add to case')}
          </Button>
        {/if}
        <span class="caption">{$t('Saved under your name. Nano does not run and no credits are used.')}</span>
      </div>
    </div>
  {:else}
    <p class="caption">{$t('Adding new entries to this case is currently unavailable.')}</p>
  {/if}

  {#if entries.length === 0}
    <p class="caption">{$t('No entries in this feed yet.')}</p>
  {:else}
    <ol class="entries">
      {#each entries as entry (entry.id)}
        <li class="entry">
          <div class="entry__main">
            <strong>{entryTitle(entry)}</strong>
            <p class="caption">
              {$t(entry.isOwnAuthor ? 'You' : 'Colleague')} · {$t('Entry {0}', [entry.sequence])}
            </p>
            {#if entry.body}
              <p class="body">{entry.body}</p>
            {/if}
            {#if entry.entryKind === 'reference'}
              {#if entry.status === 'available' && entry.reference?.status === 'available'}
                {@const ref = entry.reference}
                <div class="ref-view">
                  <span class="ref-view__title">{referenceHeading(ref)}</span>
                  {#if ref.originKind === 'department_document' && ref.position !== null}
                    {@const span = period(ref.from, ref.through)}
                    <span class="caption">
                      {span ? `${place(ref.format, ref.position)} · ${span}` : place(ref.format, ref.position)}
                    </span>
                    {#if ref.text}<blockquote>{ref.text}</blockquote>{/if}
                  {:else if ref.originKind === 'department_guide'}
                    {#if ref.text}
                      <details>
                        <summary>{$t('Guide text')}</summary>
                        <p class="body">{ref.text}</p>
                      </details>
                    {/if}
                  {:else if ref.row}
                    <span class="caption">
                      {ref.position !== null ? `${$t('Line {0}', [ref.position])} · ` : ''}{ref.row.reference} · {ref.row.date} · {ref.row.service}
                    </span>
                  {:else if ref.fact}
                    {@const span = period(ref.fact.from, ref.fact.through)}
                    <span class="caption">
                      {span ? `${ref.fact.service} · ${span}` : ref.fact.service}
                    </span>
                  {:else if ref.report}
                    <span class="caption">
                      {$t('Lines in calculation · {0}', [ref.report.rows.length])} · {caseMoney(ref.report.billed, ref.report.currency, $language)}
                    </span>
                  {/if}
                </div>
              {:else}
                <p class="caption">
                  {$t('Material unavailable: it was withdrawn, expired, or you no longer have access. Content is hidden.')}
                </p>
              {/if}
            {:else if entry.entryKind === 'material'}
              {#if entry.status === 'available' && entry.material}
                {@const item = entry.material}
                <div class="actions">
                  <span>{item.name} · {formatWorkBytes(item.sizeBytes, $language)}</span>
                  <Button
                    size="sm"
                    disabled={feed.writing || !!feed.savingMaterial}
                    loading={feed.savingMaterial === item.id}
                    aria-label={$t('Save {0}', [item.name])}
                    onclick={() => void feed.saveWorkMaterial(workFeed, item)}
                  >
                    {$t('Save')}
                  </Button>
                </div>
              {:else}
                <p class="caption">{$t('File unavailable.')}</p>
              {/if}
            {/if}
          </div>
          <time class="caption">{date(entry.atUtc)}</time>
        </li>
      {/each}
    </ol>
  {/if}

  {#if workFeed.materials.length > 0}
    <details class="all-files">
      <summary>{$t('All case files · {0}', [workFeed.materials.length])}</summary>
      <ul class="materials">
        {#each workFeed.materials as item (item.id)}
          <li class="material">
            <div class="material__info">
              <strong>{item.name}</strong>
              <p class="caption">
                {formatWorkBytes(item.sizeBytes, $language)} · {$t(item.isOwnAuthor ? 'You' : 'Colleague')} · {date(item.atUtc)}
              </p>
              <details class="checksum">
                <summary>{$t('SHA-256 checksum')}</summary>
                <code>{item.sha256}</code>
              </details>
            </div>
            <Button
              size="sm"
              disabled={feed.writing || !!feed.savingMaterial}
              loading={feed.savingMaterial === item.id}
              aria-label={$t('Save {0}', [item.name])}
              onclick={() => void feed.saveWorkMaterial(workFeed, item)}
            >
              {$t('Save')}
            </Button>
          </li>
        {/each}
      </ul>
    </details>
  {/if}
</section>

<style>
  .work-feed { display: grid; gap: var(--piui-space-4); margin-top: var(--piui-space-4); }
  .feed-head { display: grid; gap: var(--piui-space-1); }
  h2 { margin: 0; font-size: var(--piui-text-md); }
  .caption { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .error { margin: 0; color: var(--piui-danger-text); font-size: var(--piui-text-sm); }
  .composer, .ref-box, .unconfirmed, .ref-view { display: grid; gap: var(--piui-space-2); }
  .composer { padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); }
  .ref-box, .unconfirmed { padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); }
  .unconfirmed p { margin: 0; font-size: var(--piui-text-sm); }
  select, option { background: var(--piui-surface-1); color: var(--piui-text); }
  select { max-width: 100%; height: var(--piui-control-md); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); padding-inline: var(--piui-space-2); }
  select:focus-visible, summary:focus-visible { outline: 2px solid var(--piui-focus); }
  fieldset.attach-modes { display: flex; flex-wrap: wrap; gap: var(--piui-space-3); border: 0; padding: 0; margin: var(--piui-space-1) 0; }
  fieldset.attach-modes legend { font-size: var(--piui-text-sm); color: var(--piui-text-muted); margin-bottom: var(--piui-space-1); }
  .choice { display: inline-flex; align-items: center; gap: var(--piui-space-1); font-size: var(--piui-text-sm); cursor: pointer; }
  .file, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--piui-space-2); }
  .file span { color: var(--piui-text-muted); font-size: var(--piui-text-sm); overflow-wrap: anywhere; }
  .entries, .materials { list-style: none; padding: 0; margin: 0; display: grid; }
  .entry, .material { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--piui-space-3); padding: var(--piui-space-3) 0; border-bottom: 1px solid var(--piui-border); flex-wrap: wrap; }
  .entry__main, .material__info { flex: 1; min-width: 0; display: grid; gap: var(--piui-space-1); overflow-wrap: anywhere; }
  .body { margin: 0; white-space: pre-wrap; color: var(--piui-text); }
  .ref-view { padding-left: var(--piui-space-3); border-left: 2px solid var(--piui-border); }
  .ref-view__title { font-weight: var(--piui-weight-medium); }
  blockquote { margin: 0; padding-left: var(--piui-space-3); border-left: 2px solid var(--piui-border-strong); white-space: pre-wrap; }
  .all-files summary, .checksum summary { cursor: pointer; width: fit-content; }
  .all-files summary { font-weight: var(--piui-weight-medium); }
  .checksum code { display: block; font-size: var(--piui-text-xs); overflow-wrap: anywhere; margin-top: var(--piui-space-1); }
</style>
