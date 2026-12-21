<script lang="ts">
  import { onDestroy } from 'svelte';
  import FilePlus2 from '@lucide/svelte/icons/file-plus-2';
  import type { CaseDesk, CaseScope } from '../../../../../contracts/nano-cloud-cases-v2';
  import type {
    WorkCreateCommand,
    WorkPickedMaterial,
    WorkReferenceInput,
    WorkReferenceKind,
  } from '../../../../../contracts/nano-cloud-work-cases-v1';
  import { language, t } from '../../features/locale/language';
  import { Button, Input, Textarea } from '../../lib/ui';
  import { formatWorkBytes, validWorkReferenceInput } from '../../host-api/nanoCloudWorkCases';
  import { describeWorkCaseProblem, type CaseFeed } from './caseFeed.svelte';

  let { feed, desk }: { feed: CaseFeed; desk: CaseDesk } = $props();

  type AttachMode = 'none' | 'file' | 'reference';

  let title = $state('');
  let scope = $state<CaseScope | ''>('');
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
  // Frozen request retained in memory only while awaiting confirmation so
  // explicit "Send again" reuses the exact same requestId with zero duplicates.
  let frozen = $state.raw<WorkCreateCommand | undefined>();
  let unconfirmed = $state(false);
  let mounted = true;

  const canReference = $derived(scope !== '' && scope !== 'case' && desk.canUseDepartment);
  const pendingEntry = $derived(
    frozen ? feed.pending.find((entry) => entry.requestId === frozen?.requestId) : undefined,
  );
  const blockedOther = $derived(
    feed.blockedWork('work-create', undefined, frozen?.requestId),
  );
  const locked = $derived(feed.writing || feed.checking || picking || blockedOther);

  $effect(() => {
    if (!canReference && attach === 'reference') {
      attach = 'none';
      clearReference();
    }
  });

  $effect(() => {
    // If the user cleared the reminder in CaseRecovery, unlock this form cleanly.
    if (unconfirmed && frozen && !pendingEntry && !feed.writing) {
      unconfirmed = false;
      frozen = undefined;
    }
  });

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
    if (locked || !mounted) return;
    problem = undefined;
    let command = frozen;
    if (!unconfirmed || !command) {
      const cleanTitle = title.trim();
      const cleanMessage = message.trim() ? message : undefined;
      if (!cleanTitle || /[\u0000-\u001f\u007f]/.test(cleanTitle) || !scope
        || (scope === 'department' && !desk.canUseDepartment)) {
        problem = 'Enter a case title and select a transfer rule.';
        return;
      }
      let reference: WorkReferenceInput | undefined;
      if (attach === 'reference') {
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
        problem = 'Add a first message, a file, or a department material reference.';
        return;
      }
      command = {
        requestId: crypto.randomUUID(),
        deskVersion: desk.deskVersion,
        title: cleanTitle,
        scope,
        ...(cleanMessage !== undefined ? { message: cleanMessage } : {}),
        ...(reference !== undefined ? { reference } : {}),
        ...(materialHandle !== undefined ? { materialHandle } : {}),
      };
    }
    const outcome = await feed.createWork(command);
    if (!mounted) return;
    if (outcome === 'confirmed') {
      const prior = picked;
      title = '';
      scope = '';
      message = '';
      attach = 'none';
      picked = undefined;
      clearReference();
      frozen = undefined;
      unconfirmed = false;
      problem = undefined;
      void releaseFile(prior);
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

  onDestroy(() => {
    mounted = false;
    void releaseFile(picked);
  });
</script>

<details>
  <summary>{$t('New work case')}</summary>
  <div class="fields">
    <p class="caption">
      {$t('Discussion, files, and department materials for one work topic. No tables or team needed. Nano does not run and no credits are used.')}
    </p>
    <label for="work-case-title">{$t('Case title')}</label>
    <Input
      id="work-case-title"
      bind:value={title}
      disabled={locked || unconfirmed}
      placeholder={$t('For example, client delivery terms')}
    />
    <label for="work-case-scope">{$t('Who can receive this case?')}</label>
    <select id="work-case-scope" bind:value={scope} disabled={locked || unconfirmed}>
      <option value="" disabled>{$t('Select a transfer rule')}</option>
      <option value="case">{$t('An employee of this organization')}</option>
      {#if desk.canUseDepartment}
        <option value="department">{$t('My department only')}</option>
      {/if}
      <option value="restricted">{$t('No one')}</option>
    </select>
    <label for="work-case-message">{$t('First message')}</label>
    <Textarea
      id="work-case-message"
      bind:value={message}
      minRows={3}
      disabled={locked || unconfirmed}
      placeholder={$t('What needs to be done, agreements, deadlines')}
    />

    <fieldset class="attach-modes" disabled={locked || unconfirmed}>
      <legend>{$t('Attachment')}</legend>
      <label class="choice">
        <input type="radio" name="work-create-attach" checked={attach === 'none'} onchange={() => setAttach('none')} />
        <span>{$t('No attachment')}</span>
      </label>
      <label class="choice">
        <input type="radio" name="work-create-attach" checked={attach === 'file'} onchange={() => setAttach('file')} />
        <span>{$t('File')}</span>
      </label>
      {#if canReference}
        <label class="choice">
          <input
            type="radio"
            name="work-create-attach"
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
    {:else if attach === 'reference' && canReference}
      <div class="ref-box">
        <label for="work-create-ref-kind">{$t('Material type')}</label>
        <select id="work-create-ref-kind" bind:value={refKind} disabled={locked || unconfirmed}>
          <option value="" disabled>{$t('Select material type')}</option>
          <option value="department_guide">{$t('Department guide')}</option>
          <option value="department_document">{$t('Department document')}</option>
          <option value="department_publication">{$t('Department publication')}</option>
          <option value="department_source_row">{$t('Department source row')}</option>
        </select>
        {#if refKind}
          <label for="work-create-ref-id">{$t('Material ID')}</label>
          <Input id="work-create-ref-id" bind:value={refId} disabled={locked || unconfirmed} placeholder="00000000-0000-0000-0000-000000000000" />
          {#if refKind === 'department_guide' || refKind === 'department_document'}
            <label for="work-create-ref-rev">{$t('Material revision')}</label>
            <Input id="work-create-ref-rev" bind:value={refRevision} disabled={locked || unconfirmed} inputmode="numeric" placeholder="1" />
          {/if}
          {#if refKind === 'department_document' || refKind === 'department_publication'}
            <label for="work-create-ref-pos">
              {$t(refKind === 'department_publication' ? 'Line number (optional)' : 'Fragment or page number')}
            </label>
            <Input id="work-create-ref-pos" bind:value={refPosition} disabled={locked || unconfirmed} inputmode="numeric" placeholder="1" />
          {/if}
          {#if refKind === 'department_document' || refKind === 'department_source_row'}
            <label for="work-create-ref-policy">{$t('Rules version ID')}</label>
            <Input id="work-create-ref-policy" bind:value={refPolicyVersion} disabled={locked || unconfirmed} placeholder="00000000-0000-0000-0000-000000000000" />
          {/if}
        {/if}
        <p class="caption">
          {$t('Only a reference is stored in the feed. The server checks department permissions on every read.')}
        </p>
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
          {$t('Open work case')}
        </Button>
      {/if}
      <span class="caption">{$t('Only the responsible person reads the case. You can add files and department materials after opening.')}</span>
    </div>
  </div>
</details>

<style>
  details { margin-block: var(--piui-space-4); }
  summary { cursor: pointer; font-weight: var(--piui-weight-medium); width: fit-content; }
  summary:focus-visible, select:focus-visible { outline: 2px solid var(--piui-focus); }
  .fields, .ref-box { display: grid; gap: var(--piui-space-2); margin-top: var(--piui-space-3); max-width: 100%; min-width: 0; }
  .ref-box { padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); }
  .caption { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .error { margin: 0; color: var(--piui-danger-text); font-size: var(--piui-text-sm); }
  select, option { background: var(--piui-surface-1); color: var(--piui-text); }
  select { max-width: 100%; height: var(--piui-control-md); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); padding-inline: var(--piui-space-2); }
  fieldset.attach-modes { display: flex; flex-wrap: wrap; gap: var(--piui-space-3); border: 0; padding: 0; margin: var(--piui-space-1) 0; }
  fieldset.attach-modes legend { font-size: var(--piui-text-sm); color: var(--piui-text-muted); margin-bottom: var(--piui-space-1); }
  .choice { display: inline-flex; align-items: center; gap: var(--piui-space-1); font-size: var(--piui-text-sm); cursor: pointer; }
  .file, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--piui-space-2); }
  .file span { color: var(--piui-text-muted); font-size: var(--piui-text-sm); overflow-wrap: anywhere; }
  .unconfirmed { display: grid; gap: var(--piui-space-2); padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); }
  .unconfirmed p { margin: 0; font-size: var(--piui-text-sm); }
</style>
