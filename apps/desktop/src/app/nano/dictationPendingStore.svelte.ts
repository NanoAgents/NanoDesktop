/**
 * Recordings that were not sent (ADR-066). A finished clip is never dropped
 * silently: when transcription fails, finds no speech, the clip is too large or
 * the recording is cut short, it stays here until the person sends it again,
 * saves it or deletes it. It lives in the WebView's own IndexedDB for at most
 * 24 hours and in memory when IndexedDB is unavailable. It leaves this device
 * only through the chosen dictation source or an explicit save.
 *
 * A long recording is cut into segments (ADR-100), each a clip of its own. A
 * scope holds one recording: its segments that are not yet turned into text,
 * in the order they were said.
 */

export type PendingReason = 'failed' | 'unsent' | 'empty' | 'too-large';

export interface PendingRecording {
  readonly id: string;
  /** The composer the clip belongs to: `chat:<sessionId>` or `new:<workspaceId or "personal">`. */
  readonly scope: string;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly durationMs: number;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  readonly reason: PendingReason;
  /** English source copy of the last failure. */
  readonly error?: string;
  /** The segment's place in its recording, from 0. Absent in what was saved before segments existed: one clip, part 0. */
  readonly part?: number;
}

/** The place of a segment in its recording. */
export function partOf(recording: Pick<PendingRecording, 'part'>): number {
  return recording.part ?? 0;
}

/** A clip is kept this long. */
export const PENDING_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const PENDING_DATABASE = 'piui-dictation-pending';
export const PENDING_STORE = 'recordings';

/** Where clips are kept between runs; tests substitute a fake. One entry per segment. */
export interface PendingStorage {
  load(): Promise<PendingRecording[]>;
  put(recording: PendingRecording): Promise<void>;
  /** Forgets one segment of a scope, or all of them when `part` is undefined. */
  delete(scope: string, part: number | undefined): Promise<void>;
}

const KEY_SEPARATOR = '\u0000';

/**
 * The row key of a segment. The first segment keeps the scope itself, as
 * recordings saved before segments did, so those rows are valid as they are
 * and the database keeps its version. Later segments add a part number.
 */
export function pendingRowKey(scope: string, part: number): string {
  return part === 0 ? scope : `${scope}${KEY_SEPARATOR}${part}`;
}

/** What is written to a row: the key in `scope`, the real scope in `ownerScope`. */
export function toPendingRow(recording: PendingRecording): Record<string, unknown> {
  const part = partOf(recording);
  return { ...recording, scope: pendingRowKey(recording.scope, part), ownerScope: recording.scope, part };
}

/** A row as a recording: a row without `ownerScope` or `part` is a clip saved before segments existed. */
export function fromPendingRow(row: unknown): unknown {
  if (typeof row !== 'object' || row === null) return row;
  const { ownerScope, ...rest } = row as Record<string, unknown>;
  const scope = typeof ownerScope === 'string' ? ownerScope : rest.scope;
  return { ...rest, scope, part: typeof rest.part === 'number' ? rest.part : 0 };
}

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error ?? new Error('IndexedDB request failed'));
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });
}

/** The pending store in IndexedDB, or undefined where there is none. */
export function indexedDbPendingStorage(factory: IDBFactory | undefined): PendingStorage | undefined {
  if (factory === undefined) return undefined;
  let opened: Promise<IDBDatabase> | undefined;
  const open = (): Promise<IDBDatabase> => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const opening = factory.open(PENDING_DATABASE, 1);
      opening.onupgradeneeded = () => {
        if (!opening.result.objectStoreNames.contains(PENDING_STORE)) opening.result.createObjectStore(PENDING_STORE, { keyPath: 'scope' });
      };
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error ?? new Error('IndexedDB could not be opened'));
      opening.onblocked = () => reject(new Error('IndexedDB is blocked'));
    });
    // A failed open is tried again by the next call.
    opened.catch(() => (opened = undefined));
    return opened;
  };
  return {
    async load() {
      const database = await open();
      const rows = await request(database.transaction(PENDING_STORE, 'readonly').objectStore(PENDING_STORE).getAll());
      return (rows as unknown[]).map(fromPendingRow) as PendingRecording[];
    },
    async put(recording) {
      const transaction = (await open()).transaction(PENDING_STORE, 'readwrite');
      transaction.objectStore(PENDING_STORE).put(toPendingRow(recording));
      await finished(transaction);
    },
    async delete(scope, part) {
      const transaction = (await open()).transaction(PENDING_STORE, 'readwrite');
      const store = transaction.objectStore(PENDING_STORE);
      if (part === undefined) {
        store.delete(scope);
        // The later segments: keys that start with the scope and a separator, no other scope's.
        store.delete(IDBKeyRange.bound(`${scope}${KEY_SEPARATOR}`, `${scope}\u0001`, false, true));
      } else {
        store.delete(pendingRowKey(scope, part));
      }
      await finished(transaction);
    },
  };
}

/** A fresh id for a recording. */
export function newRecordingId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function wellFormed(value: unknown): value is PendingRecording {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<Record<keyof PendingRecording, unknown>>;
  return (
    typeof item.id === 'string' &&
    typeof item.scope === 'string' &&
    item.blob instanceof Blob &&
    typeof item.mimeType === 'string' &&
    typeof item.durationMs === 'number' &&
    typeof item.createdAt === 'number' &&
    (item.part === undefined || (typeof item.part === 'number' && Number.isInteger(item.part) && item.part >= 0)) &&
    (item.reason === 'failed' || item.reason === 'unsent' || item.reason === 'empty' || item.reason === 'too-large')
  );
}

const NONE: readonly PendingRecording[] = [];

/**
 * The unsent recordings, one per composer scope; a recording is its segments
 * that are still waiting, in order. A change shows at once in memory; saving it
 * to the storage follows, in the order the changes were made (one chain of
 * writes, so a delete is never overtaken by an earlier put). When the storage
 * is missing or fails, the clip stays in memory for this run and `isVolatile`
 * says so.
 */
export class PendingRecordings {
  private items = $state.raw<Readonly<Record<string, readonly PendingRecording[]>>>({});
  /** `scope`, a separator and the part of every segment that is in memory only. */
  private volatileKeys = $state.raw<ReadonlySet<string>>(new Set());
  /** Ids of recordings a window is recording or sending right now. */
  private heldIds = $state.raw<ReadonlySet<string>>(new Set());
  private loading: Promise<void> | undefined;
  /** Every storage write waits for the one before it. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: PendingStorage | undefined,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * The segments waiting in a scope, held or not, first to say first. A
   * segment older than its lifetime is not returned and is forgotten (in a
   * microtask: callers read this inside derived values, which must not change
   * state).
   */
  segments(scope: string): readonly PendingRecording[] {
    const all = this.items[scope];
    if (all === undefined) return NONE;
    if (!all.some((item) => this.expired(item))) return all;
    for (const item of all) if (this.expired(item)) queueMicrotask(() => void this.remove(scope, item.id, partOf(item)));
    return all.filter((item) => !this.expired(item));
  }

  /** The first segment waiting in a scope, if any, held or not. */
  get(scope: string): PendingRecording | undefined {
    return this.segments(scope)[0];
  }

  /** The recording of a scope unless a window is still recording or sending it: its first segment. */
  visible(scope: string): PendingRecording | undefined {
    const item = this.get(scope);
    return item === undefined || this.heldIds.has(item.id) ? undefined : item;
  }

  /** How long what is waiting in a scope is, all segments together. */
  durationMs(scope: string): number {
    return this.segments(scope).reduce((total, item) => total + item.durationMs, 0);
  }

  /** True while a segment of the scope is in memory only: no storage, or its last write failed. */
  isVolatile(scope: string): boolean {
    const prefix = `${scope}${KEY_SEPARATOR}`;
    for (const key of this.volatileKeys) if (key.startsWith(prefix)) return true;
    return false;
  }

  /** Marks a recording as in use by a window: `visible` does not offer it. */
  hold(id: string): void {
    if (!this.heldIds.has(id)) this.heldIds = new Set(this.heldIds).add(id);
  }

  release(id: string): void {
    if (!this.heldIds.has(id)) return;
    const next = new Set(this.heldIds);
    next.delete(id);
    this.heldIds = next;
  }

  /** Reads the storage once; expired entries are purged then. Never rejects. */
  load(): Promise<void> {
    this.loading ??= this.read();
    return this.loading;
  }

  /** Reads the storage again, so clips another window left appear; what is in memory wins. */
  refresh(): Promise<void> {
    this.loading = this.read();
    return this.loading;
  }

  /**
   * Keeps a segment for its scope; the same segment of the same recording is
   * replaced, a segment of another recording replaces what the scope held.
   * Resolves to true when the clip reached the storage, false when there is
   * none or the write failed (the clip stays in memory then).
   */
  async put(recording: PendingRecording): Promise<boolean> {
    const scope = recording.scope;
    const part = partOf(recording);
    const current = this.items[scope] ?? NONE;
    const sameRecording = current.length === 0 || current[0]?.id === recording.id;
    const next = [...(sameRecording ? current.filter((item) => partOf(item) !== part) : NONE), recording].sort((a, b) => partOf(a) - partOf(b));
    this.items = { ...this.items, [scope]: next };
    if (!sameRecording) this.clearVolatile(scope, undefined);
    const storage = this.storage;
    let stored = false;
    if (storage !== undefined) {
      if (!sameRecording) void this.write(() => storage.delete(scope, undefined));
      stored = await this.write(() => storage.put(recording));
    }
    // A clip that was replaced or removed meanwhile owns the flag, not this write.
    if (this.items[scope]?.includes(recording)) this.setVolatile(scope, part, !stored);
    return stored;
  }

  /** Writes a segment only while its scope still holds the recording with this id; otherwise does nothing and resolves false. */
  async replace(scope: string, id: string, recording: PendingRecording): Promise<boolean> {
    if (this.items[scope]?.[0]?.id !== id) return false;
    return this.put(recording);
  }

  /**
   * Forgets the recording of a scope, or only its segment `part`, but only
   * when the scope still holds the recording with this `id`.
   */
  async remove(scope: string, id: string | undefined = undefined, part: number | undefined = undefined): Promise<void> {
    const current = this.items[scope];
    if (current === undefined || current.length === 0 || (id !== undefined && current[0]?.id !== id)) return;
    let rest: readonly PendingRecording[] = NONE;
    if (part !== undefined) {
      if (!current.some((item) => partOf(item) === part)) return;
      rest = current.filter((item) => partOf(item) !== part);
    }
    const next = { ...this.items };
    if (rest.length > 0) next[scope] = rest;
    else delete next[scope];
    this.items = next;
    this.clearVolatile(scope, part);
    const storage = this.storage;
    // A failed delete leaves the entry to expire with its 24 hours.
    if (storage !== undefined) await this.write(() => storage.delete(scope, part));
  }

  private expired(item: PendingRecording): boolean {
    return item.createdAt <= this.now() - PENDING_LIFETIME_MS;
  }

  private setVolatile(scope: string, part: number, on: boolean): void {
    const key = `${scope}${KEY_SEPARATOR}${part}`;
    if (this.volatileKeys.has(key) === on) return;
    const next = new Set(this.volatileKeys);
    if (on) next.add(key);
    else next.delete(key);
    this.volatileKeys = next;
  }

  /** Forgets the memory-only flag of one segment, or of the whole scope. */
  private clearVolatile(scope: string, part: number | undefined): void {
    if (part !== undefined) return this.setVolatile(scope, part, false);
    const prefix = `${scope}${KEY_SEPARATOR}`;
    if (![...this.volatileKeys].some((key) => key.startsWith(prefix))) return;
    this.volatileKeys = new Set([...this.volatileKeys].filter((key) => !key.startsWith(prefix)));
  }

  private write(task: () => Promise<void>): Promise<boolean> {
    const run = this.chain.then(async () => {
      try {
        await task();
        return true;
      } catch {
        return false;
      }
    });
    this.chain = run;
    return run;
  }

  private async read(): Promise<void> {
    const storage = this.storage;
    if (storage === undefined) return;
    // A refresh must see completed local deletes and must not restore a clip
    // removed while the storage read was running.
    const before = this.items;
    const reading = this.chain.then(() => storage.load());
    this.chain = reading.catch(() => []);
    let stored: PendingRecording[];
    try {
      stored = (await reading).filter(wellFormed);
    } catch {
      return;
    }
    const byScope = new Map<string, PendingRecording[]>();
    for (const recording of stored) byScope.set(recording.scope, [...(byScope.get(recording.scope) ?? []), recording]);
    const next: Record<string, readonly PendingRecording[]> = {};
    for (const [scope, rows] of byScope) {
      if (this.items[scope] !== before[scope]) continue;
      // A scope holds one recording: of rows of two (an interrupted replacement), the newest stays.
      const newest = rows.reduce((latest, row) => (row.createdAt > latest.createdAt ? row : latest));
      // A recording that is live in memory owns the keys of its scope: leftovers are not cleaned out from under it.
      const owned = this.items[scope]?.some((item) => !this.expired(item)) ?? false;
      const live: PendingRecording[] = [];
      for (const row of rows) {
        if (row.id !== newest.id) {
          if (!owned && !rows.some((other) => other.id === newest.id && partOf(other) === partOf(row))) void this.write(() => storage.delete(scope, partOf(row)));
          continue;
        }
        if (this.expired(row)) {
          // A newer live clip of this scope that is in memory owns the entry; anything else expires.
          const mine = this.items[scope]?.[0];
          const superseded = mine !== undefined && mine.id !== row.id && !this.expired(mine);
          if (!superseded) void this.write(() => storage.delete(scope, partOf(row)));
          continue;
        }
        live.push(row);
      }
      if (live.length > 0) next[scope] = live.sort((a, b) => partOf(a) - partOf(b));
    }
    this.items = { ...next, ...this.items };
  }
}

/** The shared store of this window. */
export const dictationPending = new PendingRecordings(indexedDbPendingStorage(typeof indexedDB === 'undefined' ? undefined : indexedDB));
