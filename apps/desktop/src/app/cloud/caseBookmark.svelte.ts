/**
 * "Continue from this line": the current employee's personal mark of one
 * immutable report (family `businessbookmark` 1). Same meaning as the web
 * report view, compact layout in `CaseRows.svelte`.
 *
 * - Screen key: case, version, revision and family availability. A new key
 *   cancels the request in flight, forgets the mark and stamp, then reads again.
 *   Controls appear only after the first answer for the case and revision.
 *   While a new case version is read after a verified mark, the row control
 *   stays inactive and without a line (`held`); after any failure it is gone
 *   until a read succeeds.
 * - Position and stamp live in this object only: never storage, the report
 *   cache, logs, telemetry or a URL. The position leaves only in `mark`.
 * - Only an explicit click saves. No timer, scroll, close or background save,
 *   and no automatic repeat of a save.
 */
import type { CaseBookmark, CaseView } from '../../../../../contracts/nano-cloud-cases-v2';
import { CaseFailure, type CaseActions } from '../../host-api/nanoCloudCasesV2';
import { nanoCloudError } from '../../host-api/nanoCloudErrors';

// Same owner-loss codes as the case feed: the whole pane ends and the context is read again.
const LOST_OWNER = ['stale-fence', 'workspace-not-found', 'profile-unavailable', 'sign-in-required', 'device-revoked'];
// 403/404 or a family that is no longer declared: the mark is not this person's to see.
// `unsupported-server` is also a bare 404 from a node without the route during
// a staged rollout: the feature is off for this screen, not an error to show.
const CLOSED = ['not-found', 'scope-missing', 'feature-unavailable', 'unsupported-server'];
// Closed without re-reading the case: the card itself is not in question.
const QUIET = ['feature-unavailable', 'unsupported-server'];

function codeOf(error: unknown): string {
  return error instanceof CaseFailure ? error.code : nanoCloudError(error).code;
}

export type BookmarkNote =
  | { readonly kind: 'saved'; readonly position: number }
  | { readonly kind: 'changed' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'unverified' }
  | { readonly kind: 'stale' };

/** English source strings; the locale catalog translates them. */
export function bookmarkNoteText(note: BookmarkNote): readonly [string, (readonly (string | number)[])?] {
  switch (note.kind) {
    case 'saved': return ['Line {0} is marked on all your devices.', [note.position]];
    case 'changed': return ['The mark changed. Check the saved line.'];
    case 'empty': return ['Mark a line here to continue on another device.'];
    case 'unverified': return ['Could not verify the mark. Refresh it before trying again.'];
    case 'stale': return ['Could not confirm the report version. The case is being read again.'];
    default: {
      const never: never = note;
      return never;
    }
  }
}

export interface BookmarkPort {
  readonly client: Pick<CaseActions, 'bookmark' | 'mark'> | undefined;
  /** Owner lost: the feed ends the pane and reads the context again. */
  problem(error: unknown, view: CaseView): void;
  /** Re-read the case card quietly; the filter and search stay as they are. */
  reload(view: CaseView): void;
}

export class CaseBookmarkState {
  /** `undefined`: not verified; `null`: verified, no mark; a number: verified full-report position. */
  position = $state<number | null | undefined>();
  note = $state<BookmarkNote | undefined>();
  busy = $state(false);
  /** Silently off for this screen key: not the current owner, withdrawn or no family. */
  closed = $state(false);
  private key = $state<string | undefined>();
  private stamp = $state<string | undefined>();
  /**
   * The server answered on this case and revision without closing the mark.
   * Kept across a new case version, so a background read neither hides the
   * group nor flashes it for a reader who is not the owner (the card does not
   * say who owns the case; only the server decides).
   */
  private answered = $state(false);
  /**
   * A background read of a new case version replaces a verified mark on the
   * same case and revision. Only this read keeps the row control in place.
   */
  private renewing = $state(false);
  /** The case was already re-read once after a `not-found` on this screen. */
  private rechecked = false;
  private screen: string | undefined;
  private view: CaseView | undefined;
  private sequence = 0;
  private readonly port: BookmarkPort;

  constructor(port: BookmarkPort) {
    this.port = port;
  }

  /** Reads may run for this key. */
  private get open(): boolean {
    return this.key !== undefined && !this.closed;
  }

  /** Any mark control or hint may be shown: only after an answer for this screen. */
  get shown(): boolean {
    return this.open && this.answered;
  }

  /** The last read succeeded on this device: a save can carry its stamp. */
  get ready(): boolean {
    return this.shown && this.stamp !== undefined && this.position !== undefined;
  }

  /**
   * A verified mark is being read again for a new case version: the row
   * control stays, inactive, so keyboard focus is not lost. Not after a
   * failure, an unverified mark or a first read.
   */
  get held(): boolean {
    return this.shown && this.renewing && this.busy;
  }

  /**
   * Apply the current card and availability. Only a changed key causes a read;
   * its promise is returned so the pane can keep keyboard focus.
   */
  sync(view: CaseView | undefined, available: boolean): Promise<void> | undefined {
    const key = available && this.port.client && view?.rows?.length
      ? JSON.stringify([view.card.id, view.card.version, view.card.revision]) : undefined;
    if (key === this.key) {
      if (key !== undefined) this.view = view;
      return undefined;
    }
    const screen = key === undefined ? undefined : JSON.stringify([view!.card.id, view!.card.revision]);
    // Only a mark verified on this same case and revision may keep its row control.
    const verified = this.ready && screen !== undefined && screen === this.screen;
    if (screen === undefined || screen !== this.screen) {
      this.answered = false;
      this.rechecked = false;
    }
    this.screen = screen;
    this.forget();
    this.closed = false;
    this.key = key;
    this.view = key === undefined ? undefined : view;
    if (key === undefined) return undefined;
    this.renewing = verified;
    return this.run(undefined);
  }

  /** Explicit "Refresh mark". */
  refresh(): Promise<void> {
    return this.run(undefined);
  }

  /** Explicit "Continue from this line" for a one-based full-report position. */
  save(position: number): Promise<void> {
    if (!this.ready || this.position === position) return Promise.resolve();
    return this.run(position);
  }

  /** Read first; the caller jumps only if the same position is still confirmed. */
  async resume(): Promise<number | undefined> {
    const shown = this.position;
    if (this.busy || !this.ready || typeof shown !== 'number') return undefined;
    await this.run(undefined);
    return this.ready && this.position === shown ? shown : undefined;
  }

  /** Account change, sign-out, closed case or unmounted pane. */
  dispose(): void {
    this.forget();
    this.key = undefined;
    this.view = undefined;
    this.screen = undefined;
    this.answered = false;
  }

  private forget() {
    ++this.sequence;
    this.busy = false;
    this.renewing = false;
    this.position = undefined;
    this.stamp = undefined;
    this.note = undefined;
  }

  private async run(position: number | undefined): Promise<void> {
    const client = this.port.client;
    const view = this.view;
    const expected = this.stamp;
    if (!client || !view || !this.open || this.busy || (position !== undefined && expected === undefined)) return;
    const before = this.position;
    const sequence = ++this.sequence;
    const current = () => sequence === this.sequence;
    this.busy = true;
    this.note = undefined;
    try {
      let result: CaseBookmark;
      let conflict = false;
      try {
        result = position === undefined ? await client.bookmark(view) : await client.mark(view, position, expected!);
      } catch (error) {
        if (position === undefined || !current() || codeOf(error) !== 'case-changed') throw error;
        // 409: read again. The same stamp means the card itself is stale.
        conflict = true;
        result = await client.bookmark(view);
      }
      if (!current()) return;
      if (conflict && result.stamp === expected) {
        this.stale(view);
        return;
      }
      this.position = result.position;
      this.stamp = result.stamp;
      this.answered = true;
      this.note = conflict || (position === undefined && before !== undefined && result.position !== before)
        ? { kind: 'changed' }
        : position !== undefined ? { kind: 'saved', position }
        : result.position === null ? { kind: 'empty' } : undefined;
    } catch (error) {
      if (!current()) return;
      // Never show an earlier position as confirmed after a failure.
      this.position = undefined;
      this.stamp = undefined;
      const code = codeOf(error);
      if (LOST_OWNER.includes(code)) {
        this.closed = true;
        this.answered = false;
        this.port.problem(error, view);
      } else if (CLOSED.includes(code)) {
        // `not-found` is also the usual answer to a reader who is not the owner.
        // Re-read the case once per screen (withdrawal, a refused device), and
        // again only if this screen had a mark. Nothing is inferred locally.
        const quiet = QUIET.includes(code) || (code === 'not-found' && !this.answered && this.rechecked);
        this.closed = true;
        this.answered = false;
        if (!quiet) {
          this.rechecked = true;
          this.port.reload(view);
        }
      } else if (code === 'case-changed') {
        this.stale(view);
      } else {
        // The explicit "Refresh mark" stays available after any other failure.
        this.answered = true;
        this.note = { kind: 'unverified' };
      }
    } finally {
      if (current()) {
        this.busy = false;
        this.renewing = false;
      }
    }
  }

  private stale(view: CaseView) {
    this.position = undefined;
    this.stamp = undefined;
    this.answered = true;
    this.note = { kind: 'stale' };
    this.port.reload(view);
  }
}
