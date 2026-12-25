import { swarmEntry, swarmErrorText, swarmFeed, type SwarmEntryV2 } from '../../host-api/swarmClient';

/** Further behind than this, the feed starts again from its end. */
const FAR = 300;
/** More than `MOST` entries on the screen slow it down; the end is then cut to `KEEP`. */
const MOST = 160;
const KEEP = 80;

/** The part of a run's feed on the screen: its end, and what the person paged back to. */
export class SwarmFeedStore {
  entries = $state.raw<SwarmEntryV2[]>([]);
  /** Older entries exist. */
  more = $state(false);
  ready = $state(false);
  error = $state('');
  #runId: string;
  #wanted = 0;
  #reading = false;
  #paging = false;
  #disposed = false;

  constructor(runId: string) {
    this.#runId = runId;
  }

  dispose(): void {
    this.#disposed = true;
  }

  /** Reads on until `lastSeq`. */
  async sync(lastSeq: number): Promise<void> {
    this.#wanted = Math.max(this.#wanted, lastSeq);
    if (this.#reading) return;
    this.#reading = true;
    try {
      while (!this.#disposed && (!this.ready || this.#last < this.#wanted)) {
        const last = this.#last;
        const fresh = !this.ready || this.#wanted - last > FAR;
        const page = await swarmFeed(this.#runId, fresh ? {} : { after: last, limit: 100 });
        if (this.#disposed) return;
        if (fresh) {
          this.entries = page.entries;
          this.more = page.more;
        } else this.entries = [...this.entries, ...page.entries.filter((entry) => entry.seq > last)];
        this.ready = true;
        this.error = '';
        // The host names an entry it cannot give yet: the next change asks again.
        if (this.#last === last) break;
      }
    } catch (cause) {
      if (!this.#disposed) this.error = swarmErrorText(cause);
    } finally {
      this.#reading = false;
    }
  }

  async older(): Promise<void> {
    const first = this.entries[0];
    if (!first || !this.more || this.#paging) return;
    this.#paging = true;
    try {
      const page = await swarmFeed(this.#runId, { before: first.seq });
      if (this.#disposed || this.entries[0] !== first) return;
      this.entries = [...page.entries, ...this.entries];
      this.more = page.more;
    } catch (cause) {
      if (!this.#disposed) this.error = swarmErrorText(cause);
    } finally {
      this.#paging = false;
    }
  }

  /** Lets go of what is far above the end; paging back brings it again. */
  trim(): void {
    if (this.entries.length <= MOST || this.#paging) return;
    this.entries = this.entries.slice(-KEEP);
    this.more = true;
  }

  /** Puts the whole text into a cut entry. */
  async whole(seq: number): Promise<void> {
    try {
      const full = await swarmEntry(this.#runId, seq);
      if (!this.#disposed) this.entries = this.entries.map((entry) => (entry.seq === seq ? full : entry));
    } catch (cause) {
      if (!this.#disposed) this.error = swarmErrorText(cause);
    }
  }

  get #last(): number {
    return this.entries.at(-1)?.seq ?? 0;
  }
}
