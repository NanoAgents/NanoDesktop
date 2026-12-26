<script lang="ts">
  import { Tooltip as TooltipPrimitive } from 'bits-ui';
  import { onMount, tick, untrack } from 'svelte';
  import Menu from '@lucide/svelte/icons/menu';
  import { t } from '../../features/locale/language';
  import type { WorkspaceSummary } from '../../../../../contracts/workspace-v15';
  import { Button, IconButton, Toaster, matchesShortcut, toasts } from '../../lib/ui';
  import { WorkspaceStore, errorMessage } from '../workspaceStore.svelte';
  import HomeView from './HomeView.svelte';
  import NavRail from './NavRail.svelte';
  import Sidebar from './Sidebar.svelte';
  import SidebarFooter from './SidebarFooter.svelte';
  import RemoteSessionList from './RemoteSessionList.svelte';
  import { remotePhone } from '../nano/remotePhone.svelte';
  import { lazyViews, type LazyView } from './lazyViews.svelte';
  import { EmptyState, Skeleton } from '../../lib/ui';
  import { provideWorkspace } from './context';
  import { interfaceMode } from './interfaceMode.svelte';
  import { marks } from '../marks/marks.svelte';
  import { runLauncher } from '../triggers/runLauncher.svelte';
  import { syncTrayLabels } from '../settings/trayLabels';
  import { placements } from '../worktrees/placements.svelte';
  import { WorkspaceOperationError } from '../../host-api/workspaceClient';
  import { fusionMembership } from '../fusion/fusionMembership.svelte';
  import { remoteMode } from '../nano/remoteMode';
  import { remoteShell } from '../nano/remoteShell.svelte';
  import { scheduleBackgroundReceiveNotice } from '../nano/backgroundReceiveNotice';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import type { NanoAccountStatusV1 } from '../../../../../contracts/nano-account-v1';
  import type { WorkLocationStore } from '../location/locationStore.svelte';
  import { provideLocation } from '../location/context';

  const store = provideWorkspace(new WorkspaceStore());
  // The work location (ADR-084). Its store and its typed host client are their own chunks: the store
  // loads after first paint once a status has an account (or in safe mode, for its local sign-out);
  // until then, and while signed out, the shell shows this computer only and reads nothing.
  let location = $state.raw<WorkLocationStore | undefined>();
  provideLocation({
    get current() {
      return location;
    },
  });
  const cloudShown = $derived(location?.cloudShown ?? false);
  let locationLoad: Promise<void> | undefined;
  /** The newest status with an account the shell saw before the store loaded: a sign-out is recognized against it. */
  let accountBeforeLoad: NanoAccountStatusV1 | undefined;
  let navigatedLocally = false;
  let shellDisposed = false;
  async function loadLocation(): Promise<void> {
    try {
      const { WorkLocationStore } = await import('../location/locationStore.svelte');
      if (shellDisposed) return;
      const next = new WorkLocationStore({
        loadClient: () => import('../../host-api/nanoCloudContextClient').then((module) => module.nanoCloudContextHost),
        canRestore: () => !store.pipelineDirty,
      });
      next.start();
      // The person navigated before it loaded: the cloud of the last run is not shown again.
      if (navigatedLocally) next.settle();
      if (accountBeforeLoad !== undefined) next.seen(accountBeforeLoad);
      next.observe(nanoAccount.status, !store.catalogKnown || store.safeMode);
      location = next;
    } catch {
      // A later status loads it again.
      locationLoad = undefined;
    }
  }
  // A local destination the person opens shows this computer, with exactly its own route.
  store.navigationHook = () => {
    navigatedLocally = true;
    location?.settle();
    if (location?.cloudShown) location.showLocal();
    return false;
  };
  // The account status the shell already has; nothing is requested while signed out or in safe mode,
  // and safe mode counts as on until the host's catalog said otherwise.
  $effect(() => {
    if (remoteMode) return;
    const status = nanoAccount.status;
    const safeMode = !store.catalogKnown || store.safeMode;
    const knownSafeMode = store.catalogKnown && store.safeMode;
    untrack(() => {
      if (location !== undefined) {
        location.observe(status, safeMode);
        return;
      }
      if (status === undefined) return;
      if (status.user !== null) accountBeforeLoad = status;
      if (status.user !== null || knownSafeMode) locationLoad ??= loadLocation();
    });
  });

  // The cloud conversations owner and its view load with the first offered context (their own chunks).
  let cloudLoad: Promise<void> | undefined;
  let cloudOwnerFailed = $state(false);
  async function loadCloud(owner: WorkLocationStore): Promise<void> {
    try {
      const { desktopCloudConversations } = await import('./desktopCloudConversations');
      const cloud = desktopCloudConversations(() => owner.refreshContext());
      // Every stream frame is the answer of a read the store makes (nano-cloud-v2): nothing is listened to.
      await cloud.start();
      if (shellDisposed) cloud.dispose();
      else owner.cloud = cloud;
    } catch {
      cloudLoad = undefined;
      cloudOwnerFailed = true;
    }
  }
  $effect(() => {
    const owner = location;
    if (!remoteMode && !cloudOwnerFailed && owner?.offered !== undefined && owner.cloud === undefined && cloudLoad === undefined) cloudLoad = loadCloud(owner);
  });
  // Bound to the offered owner; hiding the cloud changes the presentation only: its readers keep being read, nothing is sent, stopped or closed.
  $effect(() => {
    const owner = location;
    const cloud = owner?.cloud;
    if (owner === undefined || cloud === undefined) return;
    const offered = owner.offered;
    const shown = owner.view === 'cloud';
    const entitlements = nanoAccount.status?.entitlements ?? null;
    untrack(() => {
      cloud.bind(offered);
      cloud.setEntitlements(entitlements);
      cloud.setShown(shown);
    });
  });
  let CloudView = $state<typeof import('../cloud/CloudView.svelte').default>();
  let cloudViewFailed = $state(false);
  $effect(() => {
    if (remoteMode || (location?.offered === undefined && !cloudShown) || CloudView || cloudViewFailed) return;
    void import('../cloud/CloudView.svelte').then(
      (module) => (CloudView = module.default),
      () => (cloudViewFailed = true),
    );
  });
  const cloudWorkspaceName = $derived.by(() => {
    const status = nanoAccount.status;
    return status?.workspaces.find((workspace) => workspace.id === status.selectedWorkspaceId)?.name;
  });
  // The tray menu (background mode) speaks the interface language.
  $effect(() => {
    // Only the desktop has a tray; a remote browser never touches it.
    if (!remoteMode) syncTrayLabels($t);
  });

  const mobileTitle = $derived.by(() => {
    if (cloudShown) return $t('Nano Cloud');
    const route = store.route;
    if (route.name === 'chat') return store.selectedSession?.title || $t('Chat');
    if (route.name === 'pipelines') return $t(({ systems: 'Pipelines', runs: 'Runs', schedules: 'Automations', agents: 'Agents', teams: 'Teams', pipelines: 'Pipeline steps' })[route.section]);
    return $t(({ home: 'New chat', inbox: 'Inbox', history: 'Session history', board: 'Board', team: 'Team', swarm: 'Swarms', settings: 'Settings' })[route.name]);
  });
  let paletteOpen = $state(false);
  let drawerOpen = $state(false);
  let phonePanel = $state<'sessions' | 'more' | 'projects'>();
  $effect(() => { if (remotePhone && !remotePhone.current) phonePanel = undefined; });
  function closeNavigation(): void {
    drawerOpen = false;
    phonePanel = undefined;
  }
  function dismissPhonePanel(): void {
    const trigger = phonePanel === 'sessions' ? 'sessions' : 'more';
    closeNavigation();
    void tick().then(() => document.querySelector<HTMLElement>(`[data-remote-tab="${trigger}"]`)?.focus({ preventScroll: true }));
  }
  function togglePhonePanel(panel: 'sessions' | 'more' | 'projects'): void {
    if (phonePanel === panel) { dismissPhonePanel(); return; }
    paletteOpen = false;
    phonePanel = panel;
    void tick().then(() => document.querySelector<HTMLElement>('[data-remote-panel-heading]')?.focus({ preventScroll: true }));
  }
  let narrow = $state(false);
  let trustTarget = $state<WorkspaceSummary | undefined>();
  let trustBusy = $state(false);
  let trustError = $state('');
  let deleteTarget = $state<string | undefined>();
  let deleteBusy = $state(false);
  let moveWorkTarget = $state<string | undefined>();
  let copyToWeb = $state<string | undefined>();
  // Plugin status items and keybindings: their own chunk, after first paint.
  let PluginShell = $state<typeof import('../plugins/PluginShellContributions.svelte').default | undefined>();
  // Sounds and the taskbar badge (ADR-065): their own chunk, after first paint.
  let AttentionController = $state<typeof import('../attention/AttentionController.svelte').default | undefined>();
  // Dots for chats that wait to be seen (ADR-065): the store arrives with the controller's chunk.
  let chatAttention = $state.raw<typeof import('../attention/attention.svelte').attention | undefined>(undefined);
  // Linked chats (ADR-069): the store arrives in its own chunk after first paint.
  let linkParentOf = $state.raw<((id: string) => string | undefined) | undefined>(undefined);
  let linkLoad = $state.raw<((id: string) => void) | undefined>(undefined);
  // The sidebar can be hidden (a person's choice, remembered); a narrow window keeps its drawer.
  let sidebarCollapsed = $state(readSidebar());
  const loadSidebarResize = () => import('./SidebarResize.svelte');
  let sidebarWidth = $state<number | undefined>();

  function readSidebar(): boolean {
    try {
      return localStorage.getItem('piui.shell.sidebar') === 'collapsed';
    } catch {
      return false;
    }
  }
  function toggleSidebar(): void {
    const active = document.activeElement;
    sidebarCollapsed = !sidebarCollapsed;
    if (sidebarCollapsed) {
      // Focus inside the hidden sidebar would be lost; focus elsewhere (the composer) stays put.
      if (active?.closest('.sidebar-slot, .sidebar-resize')) document.getElementById('main')?.focus();
    } else if (active?.closest('.rail')) {
      // The rail's "Show sidebar" button is gone now; focus would fall to <body>.
      void tick().then(() => document.querySelector<HTMLElement>('.sidebar-slot [data-sidebar-hide]')?.focus());
    }
    try {
      localStorage.setItem('piui.shell.sidebar', sidebarCollapsed ? 'collapsed' : 'open');
    } catch {
      // Optional UI preference.
    }
  }
  /** Split panes live in their own chunk (ADR-068). */
  function openBeside(id: string): void {
    void import('./panes/workbench.svelte')
      .then(({ workbench }) => {
        if (workbench.openBeside(id)) void store.openSession(id);
        else if (workbench.full) toasts.error($t('Four chats are on screen. Close one first.'));
      })
      .catch(() => undefined);
  }

  const deleteSession = $derived(store.catalog.sessions.find((session) => session.id === deleteTarget));

  // Closed confirmations do not participate in first paint. Their owners stay here;
  // a failed import cancels the request and never authorizes the native operation.
  let Confirmations = $state<typeof import('./ShellConfirmations.svelte').default>();
  let confirmationLoad: Promise<void> | undefined;
  let confirmationLoadFailed = false;
  let confirmationFocus: HTMLElement | undefined;
  const needsConfirmation = $derived(trustTarget !== undefined || deleteTarget !== undefined || store.pendingNavigation !== undefined);

  function restoreLoadingFocus(): void {
    if (!(document.activeElement instanceof HTMLElement) || !document.activeElement.closest('[data-confirmation-loading]')) return;
    (confirmationFocus?.isConnected ? confirmationFocus : document.getElementById('main'))?.focus();
  }

  function cancelUnloadedConfirmation(): void {
    restoreLoadingFocus();
    trustTarget = undefined;
    deleteTarget = undefined;
    store.cancelPendingNavigation();
  }

  function confirmationUnavailable(): void {
    cancelUnloadedConfirmation();
    toasts.error($t('This view could not be loaded'));
  }

  async function loadConfirmations(): Promise<void> {
    if (confirmationLoadFailed) { confirmationUnavailable(); return; }
    if (confirmationLoad) return confirmationLoad;
    confirmationLoad = import('./ShellConfirmations.svelte')
      .then((module) => {
        restoreLoadingFocus();
        Confirmations = module.default;
      })
      .catch(() => {
        // Chromium remembers failed module URLs. Do not offer a false same-page Retry.
        confirmationLoadFailed = true;
        confirmationUnavailable();
      });
    return confirmationLoad;
  }

  $effect(() => {
    // Observe each owner, including replacement requests while the import is
    // pending. Menu close autofocus has already returned to its trigger here.
    const pendingOwners = [trustTarget, deleteTarget, store.pendingNavigation];
    if (pendingOwners.some((owner) => owner !== undefined) && !Confirmations) untrack(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !active.closest('[data-confirmation-loading]')) confirmationFocus = active;
      void loadConfirmations();
    });
  });

  const routeView = $derived<LazyView | undefined>(
    cloudShown ? undefined : store.route.name === 'home' ? undefined : store.route.name === 'chat' ? 'chat' : store.route.name,
  );
  $effect(() => {
    if (routeView) void lazyViews.load(routeView);
  });
  $effect(() => {
    if (paletteOpen) void lazyViews.load('palette');
  });
  // Chat tabs sit above the home composer and the chats.
  $effect(() => {
    if (store.route.name === 'home' || store.route.name === 'chat') void lazyViews.load('tabs');
  });
  // A chunk that failed to load (a stale or interrupted fetch) is requested again on demand.
  let retryingView = $state(false);
  async function retryView(): Promise<void> {
    const view = routeView;
    if (!view || retryingView) return;
    retryingView = true;
    try {
      await lazyViews.load(view);
    } finally {
      retryingView = false;
    }
  }

  // Each project gets its own color the moment the catalog shows it; a color a person chose is never replaced.
  const projectIds = (): string[] => store.catalog.workspaces.filter((workspace) => !workspace.personal).map((workspace) => workspace.id);
  $effect(() => {
    if (!store.catalogKnown) return;
    // Read again when the code comes: a project removed meanwhile gets no mark.
    projectIds();
    void import('../marks/projectDefaults').then(({ ensureProjectDefaults }) => ensureProjectDefaults(marks, projectIds()), () => undefined);
  });

  onMount(() => {
    // Marks of chats and projects that are gone may only be pruned once the catalog is known.
    marks.liveIds = () =>
      store.catalog.workspaces.length === 0
        ? undefined
        : { projects: new Set(store.catalog.workspaces.map((item) => item.id)), sessions: new Set(store.catalog.sessions.map((item) => item.id)) };
    void store.start();
    lazyViews.prefetch();
    // A remote browser has no updater: plugins and the plugin theme stay out of it.
    // Remote access (a local status read, no network) loads after first paint here, not in
    // the sidebar: a narrow window has no sidebar until the drawer opens, and a waiting
    // browser must still be able to ask for permission.
    const stopRemote = remoteShell.loadLater();
    // Work the host received in the background (opt-in; a local event, no host request).
    const stopBackgroundReceive = remoteMode ? () => undefined : scheduleBackgroundReceiveNotice(() => {
      toasts.success($t('Received work from another device'));
      void store.loadCatalog();
    });
    // An active plugin theme applies after first paint; plugin code is its own chunk.
    if (!remoteMode) setTimeout(() => {
      void import('../plugins/pluginTheme.svelte').then((module) => module.startPluginTheme()).catch(() => undefined);
      void import('../plugins/PluginShellContributions.svelte').then((module) => (PluginShell = module.default)).catch(() => undefined);
      void import('../attention/AttentionController.svelte').then((module) => (AttentionController = module.default)).catch(() => undefined);
      void import('../attention/attention.svelte').then((module) => (chatAttention = module.attention)).catch(() => undefined);
      void import('../links/sessionLinks.svelte').then((module) => {
        linkParentOf = (id) => module.sessionLinks.parentOf(id);
        linkLoad = (id) => void module.sessionLinks.load(id);
      }).catch(() => undefined);
    }, 800);
    const query = window.matchMedia('(max-width: 760px)');
    const update = () => (narrow = query.matches);
    update();
    query.addEventListener('change', update);
    return () => {
      query.removeEventListener('change', update);
      stopRemote();
      stopBackgroundReceive();
      shellDisposed = true;
      store.navigationHook = undefined;
      location?.cloud?.dispose();
      location?.dispose();
      store.dispose();
    };
  });

  function keydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && needsConfirmation && !Confirmations) {
      event.preventDefault();
      cancelUnloadedConfirmation();
      return;
    }
    if (remotePhone?.current && phonePanel && event.key === 'Escape') {
      event.preventDefault();
      dismissPhonePanel();
      return;
    }
    if (matchesShortcut(event, 'Mod+N')) {
      closeNavigation();
      event.preventDefault();
      // A new conversation where the person works: the cloud location starts one there.
      if (location?.view === 'cloud' && location.cloud) {
        location.casesShown = false;
        location.cloud.open({ name: 'home' });
      }
      else store.goHome();
    } else if (matchesShortcut(event, 'Mod+K')) {
      event.preventDefault();
      closeNavigation();
      paletteOpen = !paletteOpen;
    } else if (!remoteMode && matchesShortcut(event, 'Mod+,')) {
      event.preventDefault();
      store.navigate({ name: 'settings', section: 'general' });
    } else if (!narrow && matchesShortcut(event, 'Mod+B')) {
      event.preventDefault();
      toggleSidebar();
    } else if (matchesShortcut(event, 'Mod+Shift+I')) {
      event.preventDefault();
      store.navigate({ name: 'inbox' });
    } else if (matchesShortcut(event, 'Mod+.') && cloudShown) {
      // Stops only the reply shown in the cloud; a local chat that runs out of view is never touched.
      const cloud = location?.view === 'cloud' && !location.casesShown ? location.cloud : undefined;
      if (cloud?.stopShown()) event.preventDefault();
    } else if (matchesShortcut(event, 'Mod+.') && store.selectedSession?.status === 'running') {
      event.preventDefault();
      void store.interrupt();
    } else if (event.key === 'Escape' && drawerOpen) {
      drawerOpen = false;
    }
  }

  function openTrust(workspace: WorkspaceSummary): void {
    trustTarget = workspace;
    trustError = '';
  }

  async function confirmTrust(): Promise<void> {
    if (!trustTarget || trustBusy) return;
    trustBusy = true;
    trustError = '';
    try {
      await store.trustProject(trustTarget.id);
      toasts.success($t('Folder trusted'), trustTarget.name);
      trustTarget = undefined;
    } catch (error) {
      trustError = errorMessage(error);
    } finally {
      trustBusy = false;
    }
  }

  /** The host refuses to delete a Fusion chat in the middle of a round; say why instead of its generic text. */
  function deleteFailure(sessionId: string, error: unknown): string {
    if (error instanceof WorkspaceOperationError) {
      if (error.code === 'CONFLICT' && fusionMembership.isLead(sessionId)) {
        return $t('A sidekick round of this Fusion chat is still open or unconfirmed. Stop the pair or settle the round in the Fusion panel, then delete the chat.');
      }
      if (error.code === 'NOT_SUPPORTED' && fusionMembership.isCurrentSidekick(sessionId)) {
        return $t('The sidekick in use belongs to its Fusion chat and cannot be deleted. Reset the sidekick first; its retired conversation can then be deleted.');
      }
    }
    return errorMessage(error);
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget || deleteBusy) return;
    const target = deleteTarget;
    deleteBusy = true;
    try {
      await store.deleteChat(target);
      deleteTarget = undefined;
    } catch (error) {
      toasts.error($t('Could not delete the chat'), deleteFailure(target, error));
    } finally {
      deleteBusy = false;
    }
  }
</script>

<svelte:window onkeydown={keydown} />

<TooltipPrimitive.Provider delayDuration={450} skipDelayDuration={150}>
  <div class="app" class:app--remote={remoteMode} class:app--narrow={narrow} class:app--no-sidebar={!narrow && sidebarCollapsed}>
    <a class="skip-link" href="#main">{$t('Skip to main content')}</a>
    {#if store.safeMode}
      <div class="safe-mode" role="status">{$t('Safe mode: history is read-only and agents are not started.')}</div>
    {/if}
    {#if needsConfirmation && !Confirmations}
      <div class="confirmation-loading" data-confirmation-loading role="status">
        <span>{$t('Loading…')}</span>
        <Button size="sm" variant="ghost" onclick={cancelUnloadedConfirmation}>{$t('Cancel')}</Button>
      </div>
    {/if}
    <div class="frame" style:--sidebar-width={sidebarWidth === undefined ? undefined : `${sidebarWidth}px`}>
      <NavRail {cloudShown} onSearch={() => (paletteOpen = true)} onNavigate={closeNavigation} {paletteOpen} {phonePanel} onPanel={remoteMode ? togglePhonePanel : undefined} runsWaiting={[...(chatAttention?.unseen.keys() ?? [])].some((key) => key.startsWith('run:'))} sidebarHidden={!narrow && sidebarCollapsed} onShowSidebar={toggleSidebar} />
      {#if remotePhone?.current && phonePanel === 'sessions'}
        <div id="remote-session-drawer" class="remote-sessions">
          <RemoteSessionList onNavigate={closeNavigation} />
        </div>
      {/if}
      {#if remotePhone?.current && phonePanel}
        <button type="button" class="scrim phone-scrim" tabindex="-1" aria-label={$t('Close navigation')} onclick={dismissPhonePanel}></button>
      {/if}
      {#if remotePhone?.current ? phonePanel === 'projects' : narrow ? drawerOpen : !sidebarCollapsed}
        <div id="workspace-sidebar" class="sidebar-slot" class:sidebar-slot--drawer={narrow}>
          {#if !remoteMode && cloudShown && location}
            <nav class="cloud-sidebar" aria-label={$t('Workspace navigation')}>
              {#await import('../cloud/CloudSidebar.svelte') then sidebar}
                <sidebar.default cloud={location.view === 'cloud' ? location.cloud : undefined} active={!location.casesShown}
                  onNavigate={() => { if (location) location.casesShown = false; closeNavigation(); }}>
                  {#snippet destinations()}
                    {#if location?.canReadCases}
                      <div class="cases-nav">
                        <Button
                          variant={location.casesShown ? 'secondary' : 'ghost'}
                          aria-label={location.pendingCaseDecisionsCount > 0
                            ? `${$t('Company cases')} · ${$t('Awaiting your decision: {0}', [location.pendingCaseDecisionsCount])}`
                            : undefined}
                          onclick={() => {
                            location?.openCases();
                            closeNavigation();
                          }}
                        >
                          {$t('Company cases')}
                          {#if location.pendingCaseDecisionsCount > 0}
                            <span class="cases-badge" aria-hidden="true">
                              {location.pendingCaseDecisionsCount}
                            </span>
                          {/if}
                        </Button>
                        {#if !location.casesShown && location.pendingCaseDecisionsCount > 0}
                          <Button size="sm" variant="ghost" onclick={() => {
                            location?.openCases(location.pendingCaseDecisionId);
                            closeNavigation();
                          }}>
                            {$t('Awaiting your decision')} · {location.pendingCaseDecisionsCount}
                          </Button>
                        {/if}
                      </div>
                    {/if}
                  {/snippet}
                </sidebar.default>
              {:catch}
                <Button size="sm" onclick={() => location?.showLocal()}>{$t('Show this computer')}</Button>
              {/await}
              <SidebarFooter onOpen={(section) => { store.navigate({ name: 'settings', section }); closeNavigation(); }} />
            </nav>
          {:else}
          <Sidebar
            onTrust={openTrust}
            onNavigate={closeNavigation}
            onDeleteSession={(id) => (deleteTarget = id)}
            onMoveWork={(id, destination) => { if (destination === 'web') copyToWeb = id; else moveWorkTarget = id; }}
            onCollapse={narrow ? undefined : toggleSidebar}
            onOpenBeside={narrow ? undefined : openBeside}
            {chatAttention}
            {linkParentOf}
            {linkLoad}
          />
          {/if}
        </div>
        {#if narrow && !remotePhone?.current}
          <button type="button" class="scrim" aria-label={$t('Close navigation')} onclick={() => (drawerOpen = false)}></button>
        {:else if !narrow}
          {#await loadSidebarResize() then resize}
            <resize.default onWidth={(width) => (sidebarWidth = width)} />
          {:catch}
            <!-- A failed optional resize chunk leaves the navigation usable. -->
          {/await}
        {/if}
      {/if}

      <main id="main" tabindex="-1" inert={remotePhone?.current ? !!phonePanel : narrow && drawerOpen}>
        {#if narrow && !remotePhone?.current}
          <div class="narrow-bar">
            <IconButton label={$t('Open navigation')} onclick={() => (drawerOpen = true)}><Menu /></IconButton>
            <strong>{remoteMode || cloudShown ? mobileTitle : $t('Nano Desktop')}</strong>
            {#if remoteShell.Indicator}
              <remoteShell.Indicator placement="bar" onOpen={() => store.navigate({ name: 'settings', section: 'nano' })} />
            {/if}
          </div>
        {/if}
        {#if store.catalogError}
          <div class="top-error" role="alert">
            <span>{$t(store.catalogError)}</span>
            <Button size="sm" variant="ghost" onclick={() => void store.retryCatalog()}>{$t('Retry')}</Button>
          </div>
        {/if}
        {#if !cloudShown && !remotePhone?.current && (store.route.name === 'home' || store.route.name === 'chat' || store.route.name === 'board') && lazyViews.loaded.tabs}
          {@const TabStrip = lazyViews.loaded.tabs}
          <TabStrip />
        {/if}
        <div class="view">
          {#if cloudShown}
            {#if !remoteMode && location?.canReadCases && location.casesShown}
              {#key location.cloudOwnerGeneration}
                {#await import('../cloud/CloudCases.svelte') then cases}
                  <cases.default owner={location} workspaceName={cloudWorkspaceName} />
                {:catch}
                  <EmptyState title={$t('This view could not be loaded')}>
                    {#snippet actions()}
                      <Button size="sm" onclick={() => { if (location) location.casesShown = false; }}>{$t('Conversations')}</Button>
                    {/snippet}
                  </EmptyState>
                {/await}
              {/key}
            {:else if cloudViewFailed || cloudOwnerFailed}
              <EmptyState title={$t('This view could not be loaded')}>
                {#snippet actions()}
                  <Button size="sm" onclick={() => { cloudOwnerFailed = false; cloudViewFailed = false; }}>{$t('Retry')}</Button>
                  <Button size="sm" onclick={() => location?.showLocal()}>{$t('Show this computer')}</Button>
                {/snippet}
              </EmptyState>
            {:else if CloudView}
              <CloudView cloud={location?.view === 'cloud' ? location.cloud : undefined} workspaceName={cloudWorkspaceName} />
            {:else}
              <div class="view-loading"><Skeleton lines={5} /></div>
            {/if}
          {:else if store.route.name === 'home'}
            <HomeView onTrust={openTrust} />
          {:else if routeView && lazyViews.failed[routeView]}
            <EmptyState title={$t('This view could not be loaded')} description={lazyViews.failed[routeView]}>
              {#snippet actions()}
                <Button size="sm" onclick={() => void retryView()} loading={retryingView}>{$t('Retry')}</Button>
              {/snippet}
            </EmptyState>
          {:else if store.route.name === 'chat' && lazyViews.loaded.chat}
            {@const ChatWorkbench = lazyViews.loaded.chat}
            <ChatWorkbench onDelete={(id) => (deleteTarget = id)} />
          {:else if store.route.name === 'inbox' && lazyViews.loaded.inbox}
            {@const InboxView = lazyViews.loaded.inbox}
            <InboxView />
          {:else if store.route.name === 'pipelines' && lazyViews.loaded.pipelines}
            {@const PipelinesView = lazyViews.loaded.pipelines}
            <PipelinesView section={store.route.section} runId={store.route.runId} />
          {:else if store.route.name === 'settings' && lazyViews.loaded.settings}
            {@const SettingsView = lazyViews.loaded.settings}
            <SettingsView section={store.route.section} onTrust={openTrust} />
          {:else if store.route.name === 'history' && lazyViews.loaded.history}
            {@const HistoryView = lazyViews.loaded.history}
            <HistoryView workspaceId={store.route.workspaceId} sessionId={store.route.sessionId} />
          {:else if store.route.name === 'board' && lazyViews.loaded.board}
            {@const BoardView = lazyViews.loaded.board}
            {#key store.route.workspaceId}
              <BoardView workspaceId={store.route.workspaceId} cardId={store.route.cardId} />
            {/key}
          {:else if store.route.name === 'team' && lazyViews.loaded.team}
            {@const TeamView = lazyViews.loaded.team}
            {#key store.route.workspaceId}
              <TeamView workspaceId={store.route.workspaceId} teammateId={store.route.teammateId} />
            {/key}
          {:else if store.route.name === 'swarm' && lazyViews.loaded.swarm}
            {@const SwarmView = lazyViews.loaded.swarm}
            <SwarmView {store} runId={store.route.runId} />
          {:else}
            <div class="view-loading"><Skeleton lines={5} /></div>
          {/if}
        </div>
      </main>
    </div>
    {#if PluginShell}<PluginShell />{/if}
    {#if AttentionController}<AttentionController />{/if}
  </div>

  {#if lazyViews.loaded.palette}
    {@const CommandPalette = lazyViews.loaded.palette}
    <CommandPalette bind:open={paletteOpen} />
  {/if}

  <!-- "Run a pipeline" from a chat or the palette; loaded on first request. -->
  {#if runLauncher.request}
    {#await import('../triggers/RunPipelineDialog.svelte') then module}
      {#key runLauncher.request}
        <module.default />
      {/key}
    {/await}
  {/if}

  <!-- Remote access: starts its state and asks permission for a waiting browser; its own chunk. -->
  {#if remoteShell.Controller}
    <remoteShell.Controller />
  {/if}

  {#if copyToWeb}
    {#await import('./ContinueInNanoWebDialog.svelte') then dialog}
      {#key copyToWeb}
        <dialog.default sessionId={copyToWeb} onClose={() => (copyToWeb = undefined)} />
      {/key}
    {/await}
  {/if}

  {#if moveWorkTarget}
    {#await import('./MoveNanoWorkDialog.svelte') then dialog}
      {#key moveWorkTarget}
        <dialog.default sessionId={moveWorkTarget} onClose={() => (moveWorkTarget = undefined)} onMoved={() => void store.loadCatalog()} />
      {/key}
    {/await}
  {/if}

  {#if Confirmations}
    <Confirmations {trustTarget} {trustBusy} {trustError} {deleteTarget} {deleteBusy}
      deleteTitle={deleteSession?.title}
      deleteHasWorktree={Boolean(deleteTarget && placements.get(deleteTarget)?.worktree?.state === 'ready')}
      pendingNavigation={store.pendingNavigation !== undefined}
      onTrustOpenChange={(open) => { if (!open && !trustBusy) trustTarget = undefined; }}
      onDeleteOpenChange={(open) => { if (!open && !deleteBusy) deleteTarget = undefined; }}
      cancelTrust={() => (trustTarget = undefined)} {confirmTrust}
      cancelDelete={() => (deleteTarget = undefined)} {confirmDelete}
      cancelNavigation={() => store.cancelPendingNavigation()}
      confirmNavigation={() => store.confirmPendingNavigation()} />
  {/if}

  <!-- The first-run question waits for a healthy, ordinary start; a chunk that fails to load leaves it for the next one. -->
  {#if interfaceMode.asks && store.catalogKnown && !store.safeMode && !store.catalogError && !needsConfirmation}
    {#await import('./InterfaceModeDialog.svelte') then dialog}<dialog.default />{:catch}<!-- Asked again at the next start. -->{/await}
  {/if}

  <Toaster dismissLabel={$t('Dismiss')} />
</TooltipPrimitive.Provider>

<style>
  .cloud-sidebar {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
    padding: var(--piui-space-2) var(--piui-space-2) 0;
    background: var(--piui-surface-1);
  }

  .app {
    display: flex;
    flex-direction: column;
    height: 100dvh;
    overflow: hidden;
    background: var(--piui-bg);
    color: var(--piui-text);
  }
  .skip-link {
    position: fixed;
    top: 8px;
    left: 8px;
    z-index: var(--piui-z-toast);
    padding: 8px 12px;
    border-radius: var(--piui-radius-sm);
    background: var(--piui-text);
    color: var(--piui-bg);
    transform: translateY(-160%);
  }
  .skip-link:focus {
    transform: none;
  }
  .safe-mode {
    padding: 6px var(--piui-space-4);
    border-bottom: 1px solid var(--piui-warning-border);
    background: var(--piui-warning-surface);
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
    flex: none;
  }
  .frame {
    position: relative;
    display: grid;
    grid-template-columns: var(--piui-rail-width) var(--sidebar-width, var(--piui-sidebar-width)) minmax(0, 1fr);
    flex: 1;
    min-height: 0;
  }
  .app--narrow .frame,
  .app--no-sidebar .frame {
    grid-template-columns: var(--piui-rail-width) minmax(0, 1fr);
  }
  .sidebar-slot {
    min-height: 0;
  }
  /* Only the drawer has no splitter beside it; the splitter draws the open sidebar's edge. */
  .sidebar-slot--drawer :global(.sidebar) {
    border-right: 1px solid var(--piui-border-subtle);
  }
  .sidebar-slot--drawer {
    position: absolute;
    inset: 0 auto 0 var(--piui-rail-width);
    z-index: var(--piui-z-overlay);
    width: min(300px, calc(86vw - var(--piui-rail-width)));
    box-shadow: var(--piui-shadow-3);
    animation: slide-in var(--piui-duration) var(--piui-ease-out);
  }
  @keyframes slide-in {
    from {
      transform: translateX(-12px);
      opacity: 0;
    }
  }
  .scrim {
    position: absolute;
    inset: 0 0 0 var(--piui-rail-width);
    z-index: calc(var(--piui-z-overlay) - 1);
    border: 0;
    background: var(--piui-overlay);
  }
  main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    outline: none;
  }
  .narrow-bar {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    height: 44px;
    padding: 0 var(--piui-space-2);
    border-bottom: 1px solid var(--piui-border-subtle);
    flex: none;
  }
  .top-error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-3);
    padding: 6px 8px 6px 16px;
    border-bottom: 1px solid var(--piui-danger-border);
    background: var(--piui-danger-surface);
    color: var(--piui-danger-text);
    flex: none;
  }
  .view {
    flex: 1;
    min-height: 0;
  }
  .view-loading {
    width: min(760px, calc(100% - 48px));
    margin: var(--piui-space-12) auto;
  }
  .confirmation-loading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-3);
    padding: var(--piui-space-2) var(--piui-space-4);
    border-bottom: 1px solid var(--piui-border);
    color: var(--piui-text-muted);
  }
  .cases-nav {
    display: grid;
    gap: 2px;
  }
  .cases-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: var(--piui-radius-full);
    background: var(--piui-accent);
    color: var(--piui-accent-ink);
    font-size: var(--piui-text-xs);
    font-weight: var(--piui-weight-semibold);
  }
</style>
