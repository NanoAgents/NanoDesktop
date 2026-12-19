/**
 * The work location the shell shows (ADR-084): a small domain store.
 *
 * - The offered locations come only from `availableLocations` of the shared
 *   location module: exactly "this computer" while signed out, signing in,
 *   expired, offline, unsupported, before the first status or in safe mode.
 * - It observes the account status the shell already has and makes no
 *   request by itself. The host's cloud context is read only for an eligible
 *   status (signed in, not safe mode, a workspace and the cloud entitlement),
 *   which arrives after first paint, and read again when that account,
 *   workspace or entitlement changes or a command was refused as stale.
 * - Changing the shown location never sends, stops or moves anything; it
 *   only changes which owner's data the shell shows. The local route stays
 *   exactly as it was.
 * - A cloud location the shell showed in the last run is shown again once
 *   the host reports a fresh context of exactly that owner, unless the person
 *   navigated meanwhile.
 * - Explicit sign-out clears the in-memory cloud and cancels pending writes.
 *   Remove saved cloud values only when a host context verified the same
 *   device and issuer during this run. Never infer an owner from the previous
 *   selection, an email, or stale storage. Offline alone keeps drafts.
 */
import type { NanoAccountStateV1, NanoAccountStatusV1 } from '../../../../../contracts/nano-account-v1';
import {
  LOCAL_LOCATION_KEY_V1,
  workLocationKeyV1,
  type CloudWorkLocationV1,
  type HostFenceV1,
  type LocationKeyV1,
  type WorkLocationV1,
} from '../../../../../contracts/work-location-v1';
import type { CloudLocationContextV2 } from '../../../../../contracts/work-location-v2';
import { LOCAL_LOCATION, availableLocations, cloudFamily, hostFence, type LocationInputs } from '../../shared/location/workLocation';
import type { CloudConversations } from '../cloud/cloudConversations.svelte';
import { forgetConfirmedAccount, readSelectedLocation, writeSelectedLocation } from './locationStorage';
import { forgetCloudStorage } from './cloudStorageCleanup';

/** What the shell shows: this computer, a cloud location, or a cloud whose new context is being read. */
export type LocationView = 'local' | 'cloud' | 'cloud-pending';

export interface CloudContextSource {
  /** `null` when the host offers no cloud location; never rejects. */
  context(): Promise<CloudLocationContextV2 | null>;
}

export interface LocationStoreOptions {
  /** The host's context command; loaded on the first eligible status so first paint stays without it. */
  readonly loadClient: () => Promise<CloudContextSource>;
  /** A local editor may have become dirty while context discovery was pending. */
  readonly canRestore?: () => boolean;
  /** After an explicit sign-out, once the cloud was ended in memory (nothing stored is touched). */
  readonly onSignOut?: () => void;
}

/** A status that ended the account: these states keep no account to restore a cloud location for. */
const ENDED: ReadonlySet<NanoAccountStateV1> = new Set(['signed-out', 'expired', 'unsupported']);

export class WorkLocationStore {
  /** The host's context of the current account generation, when it reported one. */
  context = $state.raw<CloudLocationContextV2 | null>(null);
  /** The location the person chose (a location key). */
  selected = $state<LocationKeyV1>(LOCAL_LOCATION_KEY_V1);
  /** A cloud was shown when its account changed: its new context is being read. */
  pending = $state(false);
  contextLoading = $state(false);
  /** Advances whenever the shell is bound to another location or owner. */
  ownerGeneration = $state(0);
  /** Cloud custody only: hiding this location preserves its views and drafts. */
  cloudOwnerGeneration = $state(0);
  /** The cloud conversations owner, once its chunk loaded (after the first offered context). */
  cloud = $state.raw<CloudConversations | undefined>();
  casesShown = $state(false);
  private pendingDecisions = $state.raw<{ readonly generation: number; readonly count: number; readonly caseId: string | undefined } | undefined>(undefined);
  private requestedCaseId: string | undefined;
  private verifiedOwner: { deviceId: string; origin: string; accountId: string } | undefined;

  private safe = $state(true);
  private accountState = $state<NanoAccountStateV1 | undefined>();
  private restoreKey: LocationKeyV1 | undefined;
  private fingerprint: string | undefined;
  private businessStamp: string | undefined;
  private contextRequest = 0;
  private lastStatus: NanoAccountStatusV1 | undefined;
  private safeRevision: number | undefined;
  private client: Promise<CloudContextSource> | undefined;
  private started = false;
  private disposed = false;

  constructor(private readonly options: LocationStoreOptions) {}

  // ---- derived ------------------------------------------------------------------

  get inputs(): LocationInputs {
    // The original location policy needs only conversations/1. The full family
    // set remains on the offered context for individually gated feature ports.
    const current = this.context;
    const context = current === null ? null : {
      ...current,
      families: current.families.some((pair) => pair.id === 'conversations' && pair.version === 1)
        ? [{ id: 'conversations' as const, version: 1 as const }] : [],
    };
    return { safeMode: this.safe, accountState: this.accountState, context };
  }

  /** The locations the shell may offer, local first. */
  get available(): readonly WorkLocationV1[] {
    return availableLocations(this.inputs);
  }

  /** The context while its cloud location is offered (with the conversations family). */
  get offered(): CloudLocationContextV2 | undefined {
    return cloudFamily(this.inputs, 'conversations') === undefined ? undefined : (this.context ?? undefined);
  }

  get cloudLocation(): CloudWorkLocationV1 | undefined {
    return this.offered?.location;
  }

  get canReadCases(): boolean {
    return this.view === 'cloud' && this.offered?.families.some(pair => pair.id === 'business' && pair.version === 1) === true;
  }

  /** Observed count of cases awaiting this employee's decision in the current cloud custody (memory only; never fetched at startup). */
  get pendingCaseDecisionsCount(): number {
    return this.canReadCases && this.pendingDecisions?.generation === this.cloudOwnerGeneration
      ? this.pendingDecisions.count : 0;
  }

  /** Direct jump target when exactly one observed case awaits this employee's decision. */
  get pendingCaseDecisionId(): string | undefined {
    return this.canReadCases && this.pendingDecisions?.generation === this.cloudOwnerGeneration && this.pendingDecisions.count === 1
      ? this.pendingDecisions.caseId : undefined;
  }

  /** Records pending decisions observed by an explicit Company cases load for this owner generation only. */
  reportPendingCaseDecisions(generation: number, count: number, caseId: string | undefined = undefined): void {
    if (generation !== this.cloudOwnerGeneration || !this.canReadCases) return;
    this.pendingDecisions = count > 0 ? { generation, count, caseId } : undefined;
  }

  /** Explicitly opens Company cases, optionally targeting one case awaiting a decision. */
  openCases(caseId: string | undefined = undefined): void {
    if (!this.canReadCases) return;
    this.requestedCaseId = caseId;
    this.casesShown = true;
  }

  /** Consumes a one-shot explicit target case requested before mounting Company cases. */
  takeRequestedCaseId(generation: number): string | undefined {
    if (generation !== this.cloudOwnerGeneration) return undefined;
    const id = this.requestedCaseId;
    this.requestedCaseId = undefined;
    return id;
  }

  /** The host part of every request of the offered cloud location. */
  get cloudFence(): HostFenceV1 | undefined {
    const offered = this.offered;
    return offered === undefined ? undefined : hostFence(offered.location, offered.accountGeneration, offered.custodyStamp);
  }

  /** The location whose data the shell shows. */
  get active(): WorkLocationV1 {
    if (this.selected === LOCAL_LOCATION_KEY_V1) return LOCAL_LOCATION;
    return this.available.find((location) => workLocationKeyV1(location) === this.selected) ?? LOCAL_LOCATION;
  }

  get activeKey(): LocationKeyV1 {
    return workLocationKeyV1(this.active);
  }

  get view(): LocationView {
    if (this.active.kind === 'cloud') return 'cloud';
    return this.pending ? 'cloud-pending' : 'local';
  }

  /** The shell shows a cloud location or waits for its new context. */
  get cloudShown(): boolean {
    return this.view !== 'local';
  }

  // ---- lifecycle ----------------------------------------------------------------

  /**
   * Keep all local shell keys unchanged. Only a fresh device context may
   * confirm the account to which a remembered cloud location belongs.
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    forgetConfirmedAccount();
    const remembered = readSelectedLocation();
    if (remembered !== undefined && remembered !== LOCAL_LOCATION_KEY_V1) this.restoreKey = remembered;
  }

  dispose(): void {
    this.disposed = true;
    this.contextRequest += 1;
  }

  /**
   * A status the shell saw before this store's chunk loaded. It is only the
   * earlier status that an explicit sign-out is recognized against; nothing
   * is read or shown for it.
   */
  seen(status: NanoAccountStatusV1): void {
    if (this.lastStatus !== undefined && status.revision <= this.lastStatus.revision) return;
    this.lastStatus = status;
  }

  /**
   * The account status and safe mode the shell knows now. Makes no request
   * unless the status is eligible for a cloud context and changed.
   */
  observe(status: NanoAccountStatusV1 | undefined, safeMode: boolean): void {
    const previous = this.lastStatus;
    // An older status never replaces a newer one.
    if (status !== undefined && previous !== undefined && status.revision < previous.revision) return;
    this.lastStatus = status;
    this.safe = safeMode;
    this.accountState = status?.state;
    if (status !== undefined && previous !== undefined && status.revision > previous.revision && status.state === 'signed-out') {
      const explicit = previous.user !== null || (safeMode && this.safeRevision !== undefined && status.revision > this.safeRevision);
      if (explicit) {
        const owner = this.verifiedOwner;
        this.signedOut();
        this.verifiedOwner = undefined;
        if (owner && previous.device?.id === owner.deviceId && previous.server.origin === owner.origin) {
          forgetCloudStorage(owner.accountId);
        }
      }
    }
    if (safeMode && status !== undefined && this.safeRevision === undefined) this.safeRevision = status.revision;
    if (status !== undefined && ENDED.has(status.state)) this.restoreKey = undefined;

    const eligible = !safeMode && status?.state === 'signed-in' && status.selectedWorkspaceId !== null && status.entitlements?.features.cloud === true;
    // The owner the context is read for: the server, the credential (a new device is a new sign-in) and the workspace.
    const fingerprint = eligible ? JSON.stringify([status.server.origin, status.device?.id ?? null, status.selectedWorkspaceId]) : undefined;
    // Kept only in memory so a role/profile rotation on refresh re-reads cloud custody.
    const businessStamp = eligible ? status.businessCustodyStamp : undefined;
    if (fingerprint === this.fingerprint && businessStamp === this.businessStamp) return;
    const cloudWasShown = this.cloudShown;
    this.fingerprint = fingerprint;
    this.businessStamp = businessStamp;
    this.contextRequest += 1;
    this.setContext(null);
    if (fingerprint === undefined) {
      this.contextLoading = false;
      this.pending = false;
      if (this.selected !== LOCAL_LOCATION_KEY_V1) this.choose(LOCAL_LOCATION_KEY_V1, false);
      return;
    }
    this.pending = cloudWasShown;
    void this.readContext();
  }

  /** A command was refused as stale: the host's context is read again (never the command). */
  refreshContext(): void {
    if (this.fingerprint === undefined || this.disposed) return;
    const cloudWasShown = this.cloudShown;
    this.contextRequest += 1;
    this.setContext(null);
    this.pending = cloudWasShown;
    void this.readContext();
  }

  private async readContext(): Promise<void> {
    const request = this.contextRequest;
    this.contextLoading = true;
    this.client ??= this.options.loadClient();
    let context: CloudLocationContextV2 | null;
    try {
      context = await (await this.client).context();
    } catch {
      this.client = undefined;
      context = null;
    }
    // A newer status, location or read replaced this one: its answer is dropped.
    if (request !== this.contextRequest || this.disposed) return;
    this.contextLoading = false;
    // A host response racing a workspace change may already describe the
    // next workspace. Wait for its matching account status before exposing it.
    this.setContext(context?.location.workspaceId === this.lastStatus?.selectedWorkspaceId ? context : null);
    const offered = this.offered;
    if (offered === undefined) {
      this.pending = false;
      if (this.selected !== LOCAL_LOCATION_KEY_V1) this.choose(LOCAL_LOCATION_KEY_V1, false);
      return;
    }
    const key = workLocationKeyV1(offered.location);
    const device = this.lastStatus?.device;
    if (device && this.lastStatus) this.verifiedOwner = {
      deviceId: device.id, origin: this.lastStatus.server.origin, accountId: offered.location.accountId,
    };
    if (this.pending) {
      // The cloud was shown when its account or workspace changed: show the new owner, never the old one's data.
      this.pending = false;
      this.choose(key, true);
    } else if (this.restoreKey === key) {
      this.restoreKey = undefined;
      if (this.options.canRestore?.() !== false) this.choose(key, true);
    }
  }

  private setContext(next: CloudLocationContextV2 | null): void {
    const before = this.context;
    this.context = next;
    const after = next;
    const same = before !== null && after !== null
      && workLocationKeyV1(before.location) === workLocationKeyV1(after.location)
      && before.accountGeneration === after.accountGeneration
      && before.custodyStamp === after.custodyStamp
      && before.families.length === after.families.length
      && before.families.every((pair) => after.families.some((candidate) => candidate.id === pair.id && candidate.version === pair.version));
    if (!same && (before !== null || after !== null)) {
      this.casesShown = false;
      this.pendingDecisions = undefined;
      this.requestedCaseId = undefined;
      this.ownerGeneration += 1;
      this.cloudOwnerGeneration += 1;
    }
  }

  // ---- choices ------------------------------------------------------------------

  /** The person chose a location. Only an offered one can be shown; nothing is sent or stopped. */
  select(key: LocationKeyV1): boolean {
    if (!this.available.some((location) => workLocationKeyV1(location) === key)) return false;
    this.restoreKey = undefined;
    this.pending = false;
    this.choose(key, true);
    return true;
  }

  /** A navigation by the person: a location remembered from the last run is no longer restored. */
  settle(): void {
    this.restoreKey = undefined;
  }

  /** Shows this computer (exactly its own route). */
  showLocal(): void {
    this.casesShown = false;
    this.pendingDecisions = undefined;
    this.requestedCaseId = undefined;
    this.restoreKey = undefined;
    this.pending = false;
    this.choose(LOCAL_LOCATION_KEY_V1, true);
  }

  private choose(key: LocationKeyV1, remember: boolean): void {
    const before = this.activeKey;
    this.selected = key;
    if (remember) writeSelectedLocation(key);
    if (this.activeKey !== before) this.ownerGeneration += 1;
  }

  /**
   * The explicit sign-out, in memory only (ADR-084): nothing of the account
   * is written here. Cancel pending writes before removing the verified
   * owner's stored cloud values in observe().
   */
  private signedOut(): void {
    this.casesShown = false;
    this.pendingDecisions = undefined;
    this.requestedCaseId = undefined;
    this.restoreKey = undefined;
    this.pending = false;
    this.cloud?.forgetAll();
    // Shown, not remembered: the remembered cloud goes only with its named account's cleanup.
    if (this.selected !== LOCAL_LOCATION_KEY_V1) this.choose(LOCAL_LOCATION_KEY_V1, false);
    this.options.onSignOut?.();
  }
}
