import type { NanoCloudCaseCardV1, NanoCloudCaseDetailV1, NanoCloudCaseFileV1 } from '../../../../../contracts/nano-cloud-cases-v1';
import type { CaseDesk, CasePost, CaseView, CaseReceipt } from '../../../../../contracts/nano-cloud-cases-v2';
import { cloudCaseClient } from '../../host-api/nanoCloudCases';
import { CaseFailure, cloudCaseActions, validReceipt } from '../../host-api/nanoCloudCasesV2';
import { nanoCloudError, NANO_CLOUD_ERROR_COPY } from '../../host-api/nanoCloudErrors';
import { requestFence, sameHostFence } from '../../shared/location/workLocation';
import { hasCloudFamily } from '../../shared/location/cloudFamilies';
import type { WorkLocationStore } from '../location/locationStore.svelte';
import { blockedByPending, caseJournal, type PendingCase } from './caseJournal';

// Same visible-business-panel interval as Web Home.Activity.cs.
const VISIBLE_REFRESH_MS = 20_000;
const lostOwner = ['stale-fence', 'workspace-not-found', 'profile-unavailable', 'sign-in-required', 'device-revoked'];
const transient = ['offline', 'upstream-unavailable', 'rate-limited'];
const rejected = ['invalid', 'invalid-case', 'case-changed', 'not-found', 'file-too-large', 'file-changed', 'file-unavailable', 'feature-unavailable', 'scope-missing', 'client-too-old', 'rate-limited'];

function codeOf(error: unknown) {
  return error instanceof CaseFailure ? error.code : nanoCloudError(error).code;
}

export function describeCaseProblem(error: unknown): string {
  const code = codeOf(error);
  switch (code) {
    case 'not-found': return 'This case is no longer available.';
    case 'case-changed':
    case 'invalid': return 'The case changed. Refresh the list to continue.';
    case 'invalid-case': return 'Check the case fields and the format of both UTF-8 CSV files.';
    case 'file-changed': return 'The file changed. Select it again or refresh this case.';
    case 'file-unavailable': return 'Could not open or save the selected file.';
    case 'file-too-large': return 'The documents exceed the service size limit.';
    case 'unconfirmed': return 'No confirmation yet. Check the receipt before making a new request.';
    default: return NANO_CLOUD_ERROR_COPY[code];
  }
}

function sameCard(a: NanoCloudCaseCardV1, b: NanoCloudCaseCardV1): boolean {
  return a.id === b.id && a.revision === b.revision && a.title === b.title && a.state === b.state
    && a.canDecide === b.canDecide && a.independent === b.independent
    && a.responsibility === b.responsibility && a.question === b.question;
}

function expired(detail: CaseView): boolean {
  return detail.untilUtc !== null && Date.parse(detail.untilUtc) <= Date.now();
}

type Detail = NanoCloudCaseDetailV1 | CaseView;

/** Each mount belongs to the shell's current cloud generation. Background
 * refreshes never lock a stop button or reissue an action, even after restart. */
export class CaseFeed {
  cards = $state.raw<readonly NanoCloudCaseCardV1[]>([]);
  detail = $state.raw<Detail | undefined>();
  desk = $state.raw<CaseDesk | undefined>();
  pending = $state.raw<readonly PendingCase[]>([]);
  recovered = $state.raw<CaseReceipt | undefined>();
  connection = $state<string | undefined>();
  journalIssue = $state(false);
  private retryRead: { id?: string } | undefined;
  private focusHeading?: () => void;
  issue = $state<string | undefined>();
  notice = $state<string | undefined>();
  loading = $state(true);
  writing = $state(false);
  checking = $state(false);
  opening = $state(false);
  saving = $state<string | undefined>();
  private reading = false;
  private mounted = false;
  // Only the authorized case view can attest to PC independence. A work-status
  // v1 banner, a selected server, and a pending write provide no such proof.
  confirmed = $state(false);
  private connectivity = 0;
  private sequence = 0;
  // Quiet refreshes replace older reads, never a pending receipt check.
  private navigation = 0;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private readonly owner: WorkLocationStore;
  private readonly ownerGeneration: number;
  private readonly journal: ReturnType<typeof caseJournal>;
  private readonly base: ReturnType<typeof cloudCaseClient>;
  readonly client: ReturnType<typeof cloudCaseActions> | undefined;

  constructor(owner: WorkLocationStore) {
    this.owner = owner;
    this.journal = caseJournal(owner.activeKey);
    const generation = owner.cloudOwnerGeneration;
    this.ownerGeneration = generation;
    const bound = owner.cloudFence;
    const current = () => {
      const fence = owner.cloudFence;
      return this.mounted && owner.casesShown && owner.canReadCases && fence && bound
        && sameHostFence(fence, bound) && generation === owner.cloudOwnerGeneration
        ? requestFence(bound, generation) : undefined;
    };
    this.base = cloudCaseClient(current);
    this.client = hasCloudFamily(owner.offered, { id: 'business', version: 2 }) ? cloudCaseActions(current) : undefined;
  }

  get live(): CaseView | undefined {
    return this.detail && 'actions' in this.detail ? this.detail : undefined;
  }

  /** The server declares the personal report mark for this owner. Presentation only: the host checks again. */
  get bookmarks(): boolean {
    return !!this.client && hasCloudFamily(this.owner.offered, { id: 'businessbookmark', version: 1 });
  }

  /** A mark was refused or is stale: read this card again quietly. Filter, search and position stay. */
  recheck(view: CaseView) {
    if (this.mounted && this.live === view && !this.writing) void this.refresh(view.card.id, true);
  }

  blocked(action: CasePost['action']): boolean {
    return this.writing || blockedByPending(this.pending, action, this.detail?.card.id);
  }

  private syncPendingDecisions(cards: readonly NanoCloudCaseCardV1[]) {
    const waiting = cards.filter((card) => card.canDecide && card.state === 'review');
    this.owner.reportPendingCaseDecisions(this.ownerGeneration, waiting.length, waiting[0]?.id);
  }

  private clear() {
    this.confirmed = false;
    clearTimeout(this.expiry);
    this.desk = undefined;
    this.cards = [];
    this.owner.reportPendingCaseDecisions(this.ownerGeneration, 0, undefined);
    this.detail = undefined;
    this.recovered = undefined;
    this.retryRead = undefined;
    this.connection = undefined;
    this.notice = undefined;
  }

  private fail(error: unknown) {
    ++this.navigation;
    ++this.sequence;
    this.loading = this.reading = false;
    this.clear();
    this.focusHeading?.();
    this.issue = describeCaseProblem(error);
    if (lostOwner.includes(codeOf(error))) {
      this.pending = [];
      this.owner.refreshContext();
    }
  }

  /** Do not rely on the next network poll to end a temporary assignment. */
  private show(detail: Detail | undefined) {
    clearTimeout(this.expiry);
    this.detail = detail;
    const until = this.live?.untilUtc;
    if (until) {
      const deadline = Date.parse(until);
      const check = () => {
        if (!this.mounted || this.detail !== detail) return;
        const remaining = deadline - Date.now();
        if (remaining > 0) {
          this.expiry = setTimeout(check, Math.min(remaining, VISIBLE_REFRESH_MS));
        } else {
          this.fail(new CaseFailure('not-found'));
        }
      };
      check();
    }
  }

  private async updateView(id: string, desk: CaseDesk, current: CaseView | undefined): Promise<CaseView> {
    const client = this.client!;
    const latest = desk.cases.find((card) => card.id === id);
    if (!latest) throw new CaseFailure('not-found');
    if (current && current.deskVersion === desk.deskVersion && !expired(current)
      && sameCard(current.card, latest) && latest.version >= current.card.version) {
      if (latest.version === current.card.version && current.card.updatedAtUtc === latest.updatedAtUtc) return current;
      if (latest.version > current.card.version) {
        const delta = await client.changes(current);
        if (!delta.reload && delta.version === latest.version) {
          return { ...current, card: latest, history: [...current.history, ...delta.entries] };
        }
      }
    }
    const view = await client.view(id);
    if (expired(view)) throw new CaseFailure('not-found');
    if (view.deskVersion !== desk.deskVersion || view.card.version < latest.version) throw new CaseFailure('case-changed');
    return view;
  }

  async refresh(id?: string, quiet = false): Promise<void> {
    if (!this.mounted || this.writing || (quiet && (this.reading || this.opening))) return;
    const sequence = ++this.sequence;
    const connection = this.connectivity;
    this.reading = true;
    this.retryRead = undefined;
    let retainDraft = quiet && !!this.desk;
    if (!quiet) {
      ++this.navigation;
      this.loading = true;
      this.issue = this.notice = this.connection = undefined;
      this.recovered = undefined;
    }
    try {
      if (this.client) {
        const desk = await this.client.desk();
        if (!this.mounted || sequence !== this.sequence) return;
        // A change of grant or revision invalidates the previous disclosure,
        // even when the next request cannot reach the server.
        const latest = this.live && desk.cases.find((card) => card.id === this.live?.card.id);
        retainDraft = retainDraft && this.desk?.deskVersion === desk.deskVersion
          && (!this.live || (!!latest && sameCard(this.live.card, latest)));
        const detail = id ? await this.updateView(id, desk, quiet ? this.live : undefined) : undefined;
        if (!this.mounted || sequence !== this.sequence) return;
        this.desk = desk;
        this.cards = desk.cases;
        this.syncPendingDecisions(this.cards);
        // A transient owner refusal may leave the same authenticated pane
        // mounted. Restore its reminders only after another authorized read.
        if (!quiet) this.pending = this.journal.read() ?? this.pending;
        this.show(detail);
      } else {
        const result = id ? await this.base.read(id) : await this.base.list();
        if (!this.mounted || sequence !== this.sequence) return;
        if ('card' in result) {
          this.show(result);
          if (this.cards.some((card) => card.id === result.card.id)) {
            this.cards = this.cards.map((card) => (card.id === result.card.id ? result.card : card));
            this.syncPendingDecisions(this.cards);
          } else if (result.card.canDecide && result.card.state === 'review') {
            this.owner.reportPendingCaseDecisions(this.ownerGeneration, 1, result.card.id);
          } else {
            this.owner.reportPendingCaseDecisions(this.ownerGeneration, 0, undefined);
          }
        } else {
          this.cards = result;
          this.syncPendingDecisions(this.cards);
          this.show(undefined);
        }
      }
      this.connection = undefined;
      this.confirmed = !!this.live && connection === this.connectivity && navigator.onLine && !document.hidden;
    } catch (error) {
      if (!this.mounted || sequence !== this.sequence) return;
      this.confirmed = false;
      const temporary = transient.includes(codeOf(error));
      if (temporary && retainDraft) this.connection = describeCaseProblem(error);
      else {
        this.fail(error);
        if (temporary) this.retryRead = { id };
      }
    } finally {
      if (this.mounted && sequence === this.sequence) this.loading = this.reading = false;
    }
  }

  /** A stale source or file invalidates the same visible case, never its neighbors. */
  problem(error: unknown, view?: Detail) {
    if (!this.mounted) return;
    const code = codeOf(error);
    if (!lostOwner.includes(code) && view && this.detail !== view) return;
    if (this.writing && view && code === 'case-changed') return;
    if (lostOwner.includes(code) || ['not-found', 'case-changed', 'scope-missing', 'feature-unavailable'].includes(code)) {
      this.fail(error);
    } else this.notice = describeCaseProblem(error);
  }

  async openInCloud(id: string) {
    if (!this.mounted || this.loading || this.opening || this.detail?.card.id !== id) return;
    this.opening = true;
    try { await this.base.open('business', id); }
    catch (error) { this.problem(error); }
    finally { this.opening = false; }
  }

  async save(view: CaseView, file: NanoCloudCaseFileV1) {
    if (!this.client || this.writing || this.live !== view || this.saving || expired(view)) return;
    this.saving = file.id;
    this.notice = undefined;
    try {
      const saved = await this.client.save(view, file);
      if (saved && this.live === view) this.notice = 'File saved.';
    } catch (error) { this.problem(error, view); }
    finally { this.saving = undefined; }
  }

  private resolve(requestId: string) {
    const saved = this.journal.clear(requestId);
    this.journalIssue = !saved;
    if (saved) this.pending = saved;
  }

  async check(entry: PendingCase, silent = false) {
    if (!this.client || this.checking || this.writing || !this.pending.some((item) => item.requestId === entry.requestId)) return;
    const navigation = this.navigation;
    this.checking = true;
    try {
      const receipt = await this.client.receipt(entry.requestId);
      if (!this.mounted || !validReceipt(entry, receipt)) throw new CaseFailure('unconfirmed');
      this.resolve(entry.requestId);
      if (this.writing || navigation !== this.navigation) return;
      if (!silent) {
        await this.refresh(receipt.caseId);
        if (!this.mounted || this.detail?.card.id !== receipt.caseId || this.issue) return;
        this.focusHeading?.();
      } else this.recovered = receipt;
      this.notice = 'The server confirmed the previous action.';
    } catch (error) {
      if (this.mounted && lostOwner.includes(codeOf(error))) this.fail(error);
      else if (!silent) this.notice = 'No confirmation yet. Check the receipt before making a new request.';
    } finally { this.checking = false; }
  }

  acknowledge(entry: PendingCase) {
    if (this.mounted && !this.checking && !this.writing && this.pending.includes(entry)) this.resolve(entry.requestId);
  }

  async post(command: CasePost): Promise<void> {
    const client = this.client;
    if (!this.mounted || !client || this.blocked(command.action) || this.loading || !this.desk) return;
    const prior = this.live;
    if (command.deskVersion !== this.desk.deskVersion) return;
    if (command.action === 'create') {
      if (prior || !this.desk.canCreate || (command.scope === 'department' && !this.desk.canUseDepartment)) return;
    } else if (!prior || expired(prior) || prior.card.id !== command.id || prior.card.version !== command.version
      || !prior.actions.includes(command.action) || ('decisionId' in command && prior.decisionId !== command.decisionId)) return;
    const pending = this.journal.reserve(command);
    if (!pending) {
      this.notice = 'Could not save a recovery record. The request was not sent.';
      return;
    }
    this.pending = pending;
    ++this.navigation;
    const sequence = ++this.sequence;
    this.reading = false;
    this.confirmed = false;
    this.writing = true;
    this.notice = undefined;
    this.recovered = undefined;
    try {
      const receipt = await client.post(command);
      // A valid owner-fenced receipt or definitive refusal resolves the durable
      // record even if a parallel read has already retired this snapshot.
      if (!this.mounted) return;
      this.resolve(command.requestId);
      if (sequence !== this.sequence) return;
      this.writing = false;
      await this.refresh(receipt.caseId);
      if (this.mounted && this.detail?.card.id === receipt.caseId) this.focusHeading?.();
    } catch (error) {
      if (!this.mounted) return;
      const code = codeOf(error);
      if (rejected.includes(code)) this.resolve(command.requestId);
      if (sequence !== this.sequence) return;
      if (lostOwner.includes(code) || ['not-found', 'case-changed', 'scope-missing', 'feature-unavailable'].includes(code)) {
        this.fail(error);
      } else this.notice = describeCaseProblem(rejected.includes(code) ? error : new CaseFailure('unconfirmed'));
    } finally { this.writing = false; }
  }

  mount(focusHeading: () => void) {
    this.mounted = true;
    this.focusHeading = focusHeading;
    const resume = () => {
      if (document.hidden) return;
      if (this.live && expired(this.live)) { this.fail(new CaseFailure('not-found')); return; }
      if (this.writing || this.loading) return;
      if (this.retryRead) { void this.refresh(this.retryRead.id); return; }
      if (!this.issue) void this.refresh(this.detail?.card.id, !!this.client);
    };
    const requested = this.owner.takeRequestedCaseId(this.ownerGeneration);
    void this.refresh(requested);
    if (this.client) {
      this.pending = this.journal.read() ?? [];
      void (async () => {
        for (const entry of this.pending) {
          if (!this.mounted) break;
          await this.check(entry, true);
        }
      })();
    }
    const timer = this.client ? setInterval(resume, VISIBLE_REFRESH_MS) : undefined;
    const offline = () => {
      this.connectivity++;
      this.confirmed = false;
    };
    const reconnect = () => { offline(); resume(); };
    window.addEventListener('offline', offline);
    window.addEventListener('focus', resume);
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', reconnect);
    return () => {
      this.mounted = false;
      ++this.sequence;
      clearInterval(timer);
      clearTimeout(this.expiry);
      window.removeEventListener('offline', offline);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', reconnect);
      this.focusHeading = undefined;
      document.removeEventListener('visibilitychange', reconnect);
    };
  }
}
