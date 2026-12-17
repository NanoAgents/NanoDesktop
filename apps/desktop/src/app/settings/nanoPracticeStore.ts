import type { NanoBusinessScopeV1, NanoPracticeMessageV1 } from '../../host-api/subscriptionCounters';

export interface PracticeJournal {
  history: NanoPracticeMessageV1[];
  draft: string;
  memory: string;
  pending: { id: string; version: string } | null;
}

const name = 'piui.nano.practice.v1';
const records = ['history', 'drafts', 'memory'] as const;
type Section = (typeof records)[number];

interface Envelope {
  iv: Uint8Array<ArrayBuffer>;
  sealed: ArrayBuffer;
}

function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(new Error('Storage unavailable'));
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(new Error('Storage unavailable'));
  });
}

function connect(): Promise<IDBDatabase> {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => {
    for (const store of ['keys', ...records]) open.result.createObjectStore(store);
  };
  return request(open);
}

function isPending(value: unknown): value is PracticeJournal['pending'] {
  return value === null || (typeof value === 'object' && value !== null
    && 'id' in value && typeof value.id === 'string'
    && 'version' in value && typeof value.version === 'string');
}

/** Dedicated local store, separate from ordinary workspace search, sync and exports. */
export class PracticeStore {
  private readonly id: string;
  private draftRevision: string | undefined;

  constructor(scope: NanoBusinessScopeV1, member: number, origin: string) {
    this.id = JSON.stringify([origin, scope.workspaceId, scope.deviceId, member]);
  }

  private async key(db: IDBDatabase): Promise<CryptoKey> {
    const existing = await request<CryptoKey | undefined>(db.transaction('keys').objectStore('keys').get(this.id));
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const tx = db.transaction('keys', 'readwrite');
    const done = committed(tx);
    tx.objectStore('keys').add(key, this.id);
    await done;
    return key;
  }

  private params(section: Section, iv: Uint8Array<ArrayBuffer>): AesGcmParams {
    return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(JSON.stringify([this.id, section])) };
  }

  async load(): Promise<PracticeJournal> {
    const db = await connect();
    try {
      const key = await this.key(db);
      const tx = db.transaction([...records]);
      const saved = await Promise.all(records.map((store) => request<Envelope | undefined>(tx.objectStore(store).get(this.id))));
      this.draftRevision = saved[1]?.iv.toString();
      if (saved.every((record) => !record)) return { history: [], draft: '', memory: '', pending: null };
      const decoded = await Promise.all(saved.map(async (record, index) => {
        if (!record) throw new Error('Partial practice journal');
        const raw = await crypto.subtle.decrypt(this.params(records[index]!, record.iv), key, record.sealed);
        return JSON.parse(new TextDecoder().decode(raw)) as unknown;
      }));
      const [history, draft, memory] = decoded;
      if (!Array.isArray(history) || history.length % 2 !== 0 || history.some((row, i) =>
        !row || row.role !== (i % 2 === 0 ? 'user' : 'assistant') || typeof row.content !== 'string')
        || typeof memory !== 'string' || !draft || typeof draft !== 'object'
        || !('text' in draft) || typeof draft.text !== 'string'
        || !('pending' in draft)) {
        throw new Error('Invalid practice journal');
      }
      const pending = draft.pending;
      if (!isPending(pending)) throw new Error('Invalid pending request');
      return { history, draft: draft.text, memory, pending };
    } finally {
      db.close();
    }
  }

  async save(journal: PracticeJournal): Promise<void> {
    const data = [journal.history, { text: journal.draft, pending: journal.pending }, journal.memory];
    const db = await connect();
    try {
      const key = await this.key(db);
      const values = await Promise.all(records.map(async (section, index): Promise<Envelope> => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encoded = new TextEncoder().encode(JSON.stringify(data[index]));
        const sealed = await crypto.subtle.encrypt(this.params(section, iv), key, encoded);
        return { iv, sealed };
      }));
      const tx = db.transaction([...records], 'readwrite');
      const done = committed(tx);
      // The draft IV is new on every commit. A late answer must never recreate a deleted
      // journal or overwrite edits made after navigating back into the account page.
      const previous: IDBRequest<Envelope | undefined> = tx.objectStore('drafts').get(this.id);
      previous.onsuccess = () => {
        if (previous.result?.iv.toString() !== this.draftRevision) {
          tx.abort();
          return;
        }
        records.forEach((section, index) => tx.objectStore(section).put(values[index], this.id));
      };
      await done;
      this.draftRevision = values[1]!.iv.toString();
    } finally {
      db.close();
    }
  }

  async erase(): Promise<void> {
    const db = await connect();
    try {
      const stores = ['keys', ...records];
      const tx = db.transaction(stores, 'readwrite');
      const done = committed(tx);
      for (const store of stores) tx.objectStore(store).delete(this.id);
      await done;
      this.draftRevision = undefined;
    } finally {
      db.close();
    }
  }
}
