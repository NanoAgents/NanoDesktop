<script lang="ts">
  import CompanyServerSettings from './CompanyServerSettings.svelte';
  import { getContext, onMount, untrack } from 'svelte';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import LogIn from '@lucide/svelte/icons/log-in';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import type { CloudLocationContextV2 } from '../../../../../contracts/work-location-v2';
  import { t } from '../../features/locale/language';
  import { NANO_ACCOUNT_ERROR_COPY } from '../../host-api/nanoAccountClient';
  import { businessScopeOf } from '../../host-api/subscriptionCounters';
  import { Badge, Button, Skeleton, Spinner } from '../../lib/ui';
  import { hasCloudFamily } from '../../shared/location/cloudFamilies';
  import { LOCATION_CONTEXT, type LocationHandle } from '../location/context';
  import type { WorkLocationStore } from '../location/locationStore.svelte';
  import { nanoAccount as sharedAccount, type NanoAccount } from '../nano/nanoAccount.svelte';
  import { remoteMode } from '../nano/remoteMode';
  import { retryAction } from '../nano/nanoView';
  import {
    COMPANY_CLOUD_SECTIONS,
    WORKSPACE_ROLE_COPY,
    hasCloudBusinessFamily,
    resolveCompanyView,
    type CompanyToolAvailability,
    type CompanyToolKey,
  } from './companyModel';
  import NanoPractice from './NanoPractice.svelte';
  import NanoSubscriptionCounters from './NanoSubscriptionCounters.svelte';
  import NanoWorkText from './NanoWorkText.svelte';

  interface Props {
    /** Safe mode: Nano is not contacted and company settings stay blocked. */
    safeMode: boolean;
    /** Test seam; the settings page uses the application's account. */
    account?: NanoAccount;
    /** Test seam; defaults to the shell's work location context when present. */
    location?: WorkLocationStore | undefined;
    /** Opens Settings → Nano account. */
    onOpenNanoAccount?: () => void;
    /** Opens Settings → About when the client is too old for the server. */
    onOpenUpdates?: () => void;
    /** Opens Company cases in the cloud workbench for the offered context. */
    onOpenCompanyCases?: (offered: CloudLocationContextV2) => void;
  }
  let {
    safeMode,
    account = sharedAccount,
    location = undefined,
    onOpenNanoAccount = undefined,
    onOpenUpdates = () => {},
    onOpenCompanyCases = undefined,
  }: Props = $props();

  const locationHandle = getContext<LocationHandle | undefined>(LOCATION_CONTEXT);
  const activeLocation = $derived(location ?? locationHandle?.current);
  const status = $derived(account.status);
  const accountState = $derived(account.state);
  const workspaces = $derived(status?.workspaces ?? []);
  const currentWorkspace = $derived(workspaces.find((workspace) => workspace.id === status?.selectedWorkspaceId));
  const entitlements = $derived(account.entitlements);
  const busy = $derived(account.action !== undefined);
  const tooOld = $derived(status?.lastError === 'client-too-old');

  const businessScope = $derived(!safeMode && !remoteMode ? businessScopeOf(status) : undefined);
  const scopeKey = $derived(
    status !== undefined && businessScope !== undefined
      ? JSON.stringify([status.server.origin, businessScope.deviceId, businessScope.workspaceId, businessScope.custodyStamp])
      : undefined,
  );

  interface LocalToolsState {
    readonly key: string;
    readonly workText: CompanyToolAvailability;
    readonly counters: CompanyToolAvailability;
    readonly practice: CompanyToolAvailability;
  }
  let localTools = $state.raw<LocalToolsState | undefined>(undefined);

  function reportTool(key: string, tool: CompanyToolKey, state: CompanyToolAvailability): void {
    untrack(() => {
      if (key !== scopeKey) return;
      const base: LocalToolsState = localTools?.key === key
        ? localTools
        : { key, workText: 'loading', counters: 'loading', practice: 'loading' };
      if (base[tool] === state) return;
      localTools = { ...base, [tool]: state };
    });
  }

  const currentTools = $derived(scopeKey !== undefined && localTools?.key === scopeKey ? localTools : undefined);
  const hasLocalBusiness = $derived(
    currentTools !== undefined
      && (currentTools.workText === 'available' || currentTools.counters === 'available' || currentTools.practice === 'available'),
  );
  const localChecksPending = $derived(
    businessScope !== undefined
      && currentWorkspace !== undefined
      && currentWorkspace.id === businessScope.workspaceId
      && (currentTools === undefined
        || currentTools.workText === 'loading'
        || currentTools.counters === 'loading'
        || currentTools.practice === 'loading'),
  );

  // Only show cloud routes belonging to the currently selected workspace.
  const matchedOffered = $derived(
    !safeMode && !remoteMode && accountState === 'signed-in' && currentWorkspace !== undefined
      && activeLocation?.offered?.location.workspaceId === currentWorkspace.id
      ? activeLocation.offered
      : undefined,
  );
  const matchedCloud = $derived(
    matchedOffered !== undefined && activeLocation?.cloud?.location?.workspaceId === matchedOffered.location.workspaceId
      ? activeLocation.cloud
      : undefined,
  );
  const shortcuts = $derived(matchedCloud?.shortcuts);
  const cloudSections = $derived(shortcuts?.sections ?? []);
  const hasDepartmentAssistants = $derived(shortcuts?.available('department') === true);
  const canOpenCases = $derived(
    matchedOffered !== undefined
      && hasCloudFamily(matchedOffered, { id: 'business', version: 1 })
      && onOpenCompanyCases !== undefined,
  );
  const hasCloudRoutes = $derived(canOpenCases || cloudSections.length > 0 || hasDepartmentAssistants);
  const hasCloudBusiness = $derived(hasCloudBusinessFamily(matchedOffered) || hasCloudRoutes);

  const cloudContextPending = $derived(
    accountState === 'signed-in'
      && (status?.entitlements === null
        || (status?.entitlements?.features.cloud === true && activeLocation?.contextLoading === true)),
  );
  const checking = $derived(
    status?.busy === true
      || account.action === 'workspace'
      || account.action === 'refresh'
      || cloudContextPending
      || localChecksPending,
  );
  const localBusinessBlocked = $derived(
    accountState === 'signed-in' && currentWorkspace !== undefined && businessScope === undefined,
  );

  const view = $derived(
    resolveCompanyView({
      remoteMode,
      safeMode,
      accountState,
      workspaces,
      currentWorkspace,
      hasCloudBusiness,
      hasLocalBusiness,
      localBusinessBlocked,
      checking,
    }),
  );

  const notice = $derived(
    account.error ??
      (status?.lastError && (accountState === 'signed-out' || accountState === 'signed-in')
        ? NANO_ACCOUNT_ERROR_COPY[status.lastError]
        : undefined),
  );

  onMount(() => {
    if (!safeMode && !remoteMode) void account.start();
  });

  const switchWorkspace = (event: Event & { currentTarget: HTMLSelectElement }): void => {
    const select = event.currentTarget;
    const nextId = select.value;
    if (!nextId) return;
    void account.selectWorkspace(nextId).then((done) => {
      // A refused switch snaps the select back to the workspace the host kept.
      if (!done) select.value = account.status?.selectedWorkspaceId ?? '';
    });
  };
</script>

<div class="title-row">
  <h2>{$t('Company')}</h2>
  {#if !safeMode && !remoteMode && status?.server.development}
    <Badge tone="warning" title={status.server.origin}>{$t('Development server')}</Badge>
  {/if}
</div>

{#if notice && view !== 'blocked-safe-mode' && view !== 'blocked-remote'}
  <p class="notice notice--error" role="alert"><TriangleAlert size={14} /> <span>{$t(notice)}</span></p>
{/if}

{#if !remoteMode && !safeMode}
  <div class="company-slot" data-company-slot="server-connection">
    <CompanyServerSettings {safeMode} />
  </div>
  <h3>{$t('Nano Cloud')}</h3>
{/if}

{#if view === 'blocked-remote'}
  <p class="lead">{$t('This is not available in a remote session.')}</p>
{:else if view === 'blocked-safe-mode'}
  <p class="lead">{$t('Safe mode is on: company settings are not available.')}</p>
  {#if onOpenNanoAccount}
    <div class="actions">
      <Button variant="ghost" onclick={onOpenNanoAccount}>{$t('Open Nano account')}</Button>
    </div>
  {/if}
{:else if view === 'loading'}
  <div class="loading" aria-busy="true"><Skeleton lines={3} /></div>
{:else if view === 'signed-out'}
  <p class="lead">{$t('Sign in to choose a workspace.')}</p>
  <div class="actions">
    <Button variant="primary" onclick={() => void account.signIn()} loading={account.action === 'sign-in'} disabled={busy}>
      {#snippet leading()}<LogIn />{/snippet}
      {$t('Sign in')}
    </Button>
    {#if onOpenNanoAccount}
      <Button variant="ghost" onclick={onOpenNanoAccount} disabled={busy}>{$t('Open Nano account')}</Button>
    {/if}
  </div>
{:else if view === 'signing-in'}
  <p class="lead waiting" role="status"><Spinner size={14} /> {$t('Finish signing in in your browser.')}</p>
  <div class="actions">
    <Button onclick={() => void account.cancelSignIn()} loading={account.action === 'cancel'} disabled={busy}>{$t('Cancel')}</Button>
  </div>
{:else if view === 'blocked-expired'}
  <p class="lead">{$t('Your sign-in ended.')}</p>
  <div class="actions">
    <Button variant="primary" onclick={() => void account.signIn()} loading={account.action === 'sign-in'} disabled={busy}>
      {#snippet leading()}<LogIn />{/snippet}
      {$t('Sign in again')}
    </Button>
    {#if onOpenNanoAccount}
      <Button variant="ghost" onclick={onOpenNanoAccount} disabled={busy}>{$t('Open Nano account')}</Button>
    {/if}
  </div>
{:else if view === 'blocked-unsupported' && status}
  <p class="lead">{$t(tooOld ? NANO_ACCOUNT_ERROR_COPY['client-too-old'] : NANO_ACCOUNT_ERROR_COPY['unsupported-server'])}</p>
  <div class="actions">
    {#if tooOld}
      <Button variant="primary" onclick={onOpenUpdates}>{$t('Check for updates')}</Button>
    {:else}
      {@const retry = retryAction(status)}
      <Button onclick={() => void (retry === 'sign-in' ? account.signIn() : account.refresh())} loading={account.action === retry} disabled={busy}>
        {#snippet leading()}<RefreshCw />{/snippet}
        {$t('Try again')}
      </Button>
    {/if}
  </div>
{:else if view === 'blocked-offline' && status}
  <div class="rows">
    {#if currentWorkspace}
      <div class="row">
        <div class="row__text">
          <strong>{currentWorkspace.name}</strong>
          <small>{$t(WORKSPACE_ROLE_COPY[currentWorkspace.role])}</small>
        </div>
        <Badge tone="warning">{$t('Offline')}</Badge>
      </div>
    {:else}
      <div class="row">
        <strong>{$t('Company')}</strong>
        <Badge tone="warning">{$t('Offline')}</Badge>
      </div>
    {/if}
    {#if workspaces.length > 1}
      <div class="row">
        <label for="nano-company-workspace">{$t('Organization or workspace')}</label>
        <select id="nano-company-workspace" class="select" value={status.selectedWorkspaceId ?? ''} disabled>
          {#each workspaces as workspace (workspace.id)}
            <option value={workspace.id}>{workspace.name}</option>
          {/each}
        </select>
      </div>
    {/if}
    <div class="row">
      <span>{$t('Nano could not be reached.')}</span>
      <Button size="sm" onclick={() => void account.refresh()} loading={account.action === 'refresh'} disabled={busy}>
        {#snippet leading()}<RefreshCw />{/snippet}
        {$t('Try again')}
      </Button>
    </div>
  </div>
{:else if status}
  {#if workspaces.length > 0}
    <div class="rows">
      {#if workspaces.length > 1}
        <div class="row">
          <label for="nano-company-workspace">{$t('Organization or workspace')}</label>
          <select
            id="nano-company-workspace"
            class="select"
            value={status.selectedWorkspaceId ?? ''}
            disabled={busy}
            onchange={switchWorkspace}
          >
            {#if currentWorkspace === undefined}
              <option value="" disabled>{$t('Choose…')}</option>
            {/if}
            {#each workspaces as workspace (workspace.id)}
              <option value={workspace.id}>{workspace.name}</option>
            {/each}
          </select>
        </div>
      {/if}
      {#if currentWorkspace}
        <div class="row">
          <div class="row__text">
            {#if workspaces.length === 1}
              <strong>{currentWorkspace.name}</strong>
            {:else}
              <span>{$t('Role')}</span>
            {/if}
          </div>
          <div class="row__end">
            <Badge>{$t(WORKSPACE_ROLE_COPY[currentWorkspace.role])}</Badge>
            <Button size="sm" variant="ghost" onclick={() => void account.refresh()} loading={account.action === 'refresh'} disabled={busy}>
              {#snippet leading()}<RefreshCw />{/snippet}
              {$t('Refresh')}
            </Button>
          </div>
        </div>
      {/if}
    </div>
  {/if}

  {#if view === 'checking'}
    <div class="loading" role="status" aria-busy="true" aria-label={$t('Loading company settings…')}>
      <Skeleton lines={2} />
    </div>
  {:else if view === 'no-organization'}
    <p class="lead state-note">{$t('No company workspace is connected to this account.')}</p>
    <div class="actions">
      {#if workspaces.length === 0}
        <Button size="sm" onclick={() => void account.refresh()} loading={account.action === 'refresh'} disabled={busy}>
          {#snippet leading()}<RefreshCw />{/snippet}
          {$t('Refresh')}
        </Button>
      {/if}
      {#if onOpenNanoAccount}
        <Button size="sm" variant="ghost" onclick={onOpenNanoAccount} disabled={busy}>{$t('Open Nano account')}</Button>
      {/if}
    </div>
  {:else if view === 'workspace-unselected'}
    <p class="lead state-note">
      {$t('Choose a company workspace above.')}
    </p>
  {:else if view === 'no-company-access' && currentWorkspace}
    <p class="lead state-note">{$t('Company settings are not available in “{0}”.', [currentWorkspace.name])}</p>
  {:else if view === 'local-blocked'}
    <p class="notice notice--warning" role="status">
      <TriangleAlert size={14} />
      <span>{$t('Local company tools are unavailable in this session. Refresh or sign in again.')}</span>
    </p>
    {#if onOpenNanoAccount}
      <div class="actions">
        <Button size="sm" variant="ghost" onclick={onOpenNanoAccount} disabled={busy}>{$t('Open Nano account')}</Button>
      </div>
    {/if}
  {/if}

  {#if hasCloudRoutes}
    <section class="cloud-group" aria-labelledby="company-cloud-sections-title">
      <h3 id="company-cloud-sections-title">{$t('Company sections')}</h3>
      <div class="cloud-sections" role="group" aria-labelledby="company-cloud-sections-title">
        {#if canOpenCases && matchedOffered && onOpenCompanyCases}
          <button
            type="button"
            class="cloud-section"
            disabled={busy}
            onclick={() => onOpenCompanyCases(matchedOffered)}
          >
            <span class="cloud-section__label">{$t('Company cases')}</span>
            <ChevronRight size={14} />
          </button>
        {/if}
        {#if hasDepartmentAssistants && shortcuts}
          <button
            type="button"
            class="cloud-section"
            disabled={busy || !!shortcuts.opening}
            aria-busy={shortcuts.opening === 'department'}
            title={$t('Opens in a separate cloud window')}
            onclick={() => void shortcuts.open('department')}
          >
            <span class="cloud-section__label">{$t('Department assistants')}</span>
            <ExternalLink size={13} />
          </button>
        {/if}
        {#if shortcuts}
          {#each cloudSections as page (page)}
            <button
              type="button"
              class="cloud-section"
              disabled={busy || !!shortcuts.opening}
              aria-busy={shortcuts.opening === page}
              title={$t('Opens in a separate cloud window')}
              aria-describedby={page === 'usage' ? 'company-usage-scope' : undefined}
              onclick={() => void shortcuts.open(page)}
            >
              <span class="cloud-section__label">{$t(COMPANY_CLOUD_SECTIONS[page])}</span>
              <ExternalLink size={13} />
            </button>
          {/each}
        {/if}
      </div>
      {#if shortcuts?.available('usage')}
        <small id="company-usage-scope" class="section-note">
          {$t('Employees see their own costs. Company reports require separate access.')}
        </small>
      {/if}
      {#if shortcuts?.issue}
        <p class="notice notice--error" role="alert"><TriangleAlert size={14} /> <span>{$t(shortcuts.issue)}</span></p>
      {/if}
    </section>
  {/if}

  <!-- Single active mount for employer-paid local work tools and subscription counters. -->
  {#if businessScope && scopeKey && currentWorkspace && currentWorkspace.id === businessScope.workspaceId}
    {@const scope = businessScope}
    {@const key = scopeKey}
    {#key key}
      <NanoWorkText
        {scope}
        origin={status.server.origin}
        maxRequestBytes={entitlements?.workspaceId === scope.workspaceId ? entitlements.limits.maxRequestBytes : undefined}
        onAvailabilityChange={(state) => reportTool(key, 'workText', state)}
      />
      <NanoSubscriptionCounters
        {scope}
        workspaceName={currentWorkspace.name}
        onAvailabilityChange={(state) => reportTool(key, 'counters', state)}
      />
      <NanoPractice
        {scope}
        origin={status.server.origin}
        onAvailabilityChange={(state) => reportTool(key, 'practice', state)}
      />
    {/key}
  {/if}

  {#if status.credentialStore === 'memory'}
    <p class="notice notice--warning" role="status">
      <TriangleAlert size={14} />
      <span>{$t('Your sign-in is kept in memory only and ends when Nano Desktop closes.')}</span>
    </p>
  {/if}
{/if}

<style>
  h2 {
    margin: 0;
    font-size: var(--piui-text-xl);
    font-weight: var(--piui-weight-semibold);
  }
  h3 {
    margin: var(--piui-space-6) 0 var(--piui-space-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    font-weight: var(--piui-weight-semibold);
  }
  .title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-3);
    margin-bottom: var(--piui-space-4);
  }
  .company-slot {
    margin-bottom: var(--piui-space-4);
  }
  .lead {
    margin: 0 0 var(--piui-space-4);
    color: var(--piui-text-muted);
    line-height: var(--piui-leading-normal);
  }
  .state-note {
    margin: var(--piui-space-4) 0 0;
  }
  .waiting {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    color: var(--piui-text);
  }
  .loading {
    padding: var(--piui-space-3) 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--piui-space-2);
    margin-top: var(--piui-space-4);
  }
  .rows {
    margin: 0;
    padding: 0;
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-md);
    background: var(--piui-bg-raised);
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-4);
    padding: var(--piui-space-3) var(--piui-space-4);
  }
  .row + .row {
    border-top: 1px solid var(--piui-border-subtle);
  }
  .row__text {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .row__text small {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .row__end {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--piui-space-2);
  }
  .select {
    min-width: 180px;
    max-width: 100%;
    height: var(--piui-control-md);
    padding: 0 8px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg);
    color: var(--piui-text);
  }
  .select option {
    background: var(--piui-bg-raised);
    color: var(--piui-text);
  }
  .select:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
  .select:disabled {
    opacity: 0.5;
  }
  .cloud-group {
    display: grid;
    gap: var(--piui-space-2);
  }
  .cloud-sections {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
    gap: var(--piui-space-2);
  }
  .cloud-section {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-2);
    min-height: 36px;
    padding: var(--piui-space-2) var(--piui-space-3);
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-md);
    background: var(--piui-bg-raised);
    color: var(--piui-text);
    text-align: left;
  }
  .cloud-section:hover:not(:disabled) {
    background: var(--piui-hover);
    border-color: var(--piui-border);
  }
  .cloud-section:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
  .cloud-section:disabled {
    opacity: 0.5;
  }
  .cloud-section[aria-busy='true'] {
    cursor: progress;
  }
  .cloud-section :global(svg) {
    flex: none;
    color: var(--piui-text-muted);
  }
  .cloud-section__label {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .section-note {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-normal);
  }
  .notice {
    display: flex;
    align-items: flex-start;
    gap: var(--piui-space-2);
    margin: var(--piui-space-4) 0 0;
    padding: var(--piui-space-2) var(--piui-space-3);
    border-radius: var(--piui-radius-sm);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-normal);
  }
  .notice :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .notice--error {
    margin: 0 0 var(--piui-space-4);
    border: 1px solid var(--piui-danger-border);
    background: var(--piui-danger-surface);
    color: var(--piui-danger-text);
  }
  .notice--warning {
    border: 1px solid var(--piui-border-subtle);
    background: var(--piui-bg-sunken);
    color: var(--piui-text);
  }
  @media (max-width: 560px) {
    .row {
      flex-wrap: wrap;
      gap: var(--piui-space-2);
    }
    .select {
      width: 100%;
      min-width: 0;
    }
  }
</style>
