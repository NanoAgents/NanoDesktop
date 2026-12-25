import type { NanoAccountStatusV1, NanoChatTitleMessageV1, NanoChatTitleRequestV1 } from '../../../../../contracts/nano-account-v1';
import type { DesktopTimelineBlock } from '../../../../../contracts/runtime-protocol';
import { serviceMessage, withoutNote } from '../tail/tailMessage';
import type { SessionSnapshot } from '../../../../../contracts/workspace-v15';

/**
 * Chat names written by the model (ADR-102). A chat the person started in this
 * app is named once after its first answer and may be named once more after its
 * third. The host asks the Nano account's cheapest mode; nothing here looks at
 * the words of a message. A name the person (or the harness) gave is never
 * touched: the chat is ours only while its title is the one it was created with
 * or the one this module wrote.
 */
export const CHAT_AUTO_TITLE_KEY = 'piui.chatAutoTitle.v1';
export const CHAT_AUTO_TITLE_MAX_ENTRIES = 200;
/** Answered exchanges after which a named chat is looked at once more. */
export const CHAT_AUTO_TITLE_REFINE_AFTER = 3;
/** A failed naming is tried again at the next idle moment, this many times in all. */
export const CHAT_AUTO_TITLE_MAX_ATTEMPTS = 2;
/** The most characters of one reply sent to the host, which cuts it again. */
const MESSAGE_CHARS = 2_000;
const TITLE_CHARS = 400;
const ID_CHARS = 200;

export type AutoTitleStage = 'pending' | 'named' | 'refined';

export interface AutoTitleEntry {
  readonly auto: AutoTitleStage;
  /** The title the chat was created with. */
  readonly initialTitle: string;
  /** The last title this module wrote. */
  readonly lastAutoTitle?: string;
  /** Failed namings in the current stage. */
  readonly attempts: number;
}

const STAGES: readonly string[] = ['pending', 'named', 'refined'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The stored entries, oldest first. A bad shape yields nothing; a bad entry is skipped. */
export function parseAutoTitles(raw: string | null | undefined): Map<string, AutoTitleEntry> {
  const entries = new Map<string, AutoTitleEntry>();
  if (!raw) return entries;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return entries;
  }
  if (!isRecord(value) || !Array.isArray(value.entries)) return entries;
  for (const row of value.entries) {
    if (!isRecord(row)) continue;
    const { id, auto, initialTitle, lastAutoTitle, attempts } = row;
    if (typeof id !== 'string' || !id || id.length > ID_CHARS || entries.has(id)) continue;
    if (typeof auto !== 'string' || !STAGES.includes(auto)) continue;
    if (typeof initialTitle !== 'string' || initialTitle.length > TITLE_CHARS) continue;
    if (lastAutoTitle !== undefined && (typeof lastAutoTitle !== 'string' || lastAutoTitle.length > TITLE_CHARS)) continue;
    const tries = typeof attempts === 'number' && Number.isInteger(attempts) && attempts >= 0 && attempts < CHAT_AUTO_TITLE_MAX_ATTEMPTS ? attempts : 0;
    entries.set(id, { auto: auto as AutoTitleStage, initialTitle, ...(lastAutoTitle === undefined ? {} : { lastAutoTitle }), attempts: tries });
  }
  while (entries.size > CHAT_AUTO_TITLE_MAX_ENTRIES) {
    const oldest = entries.keys().next();
    if (oldest.done) break;
    entries.delete(oldest.value);
  }
  return entries;
}

export function serializeAutoTitles(entries: ReadonlyMap<string, AutoTitleEntry>): string {
  return JSON.stringify({ entries: [...entries].map(([id, entry]) => ({ id, ...entry })) });
}

/** Whether the title is one this module may replace: the chat's own first title or the one it wrote. */
export function titleIsAutomatic(entry: Pick<AutoTitleEntry, 'initialTitle' | 'lastAutoTitle'>, title: string): boolean {
  return title === entry.initialTitle || (entry.lastAutoTitle !== undefined && title === entry.lastAutoTitle);
}

export interface Exchange {
  readonly user: string;
  readonly assistant: string;
}

/** The turns that were answered: a message and the complete assistant text that followed it. */
export function completedExchanges(blocks: readonly DesktopTimelineBlock[]): Exchange[] {
  const exchanges: Exchange[] = [];
  let user: string | undefined;
  let answer: string[] = [];
  const close = (): void => {
    const reply = answer.join(' ').trim();
    if (user !== undefined && reply) exchanges.push({ user: user.trim(), assistant: reply });
  };
  for (const block of blocks) {
    if (block.kind === 'user') {
      close();
      user = serviceMessage(block.text ?? '') ? undefined : withoutNote(block.text ?? '');
      answer = [];
    } else if (block.kind === 'assistant' && user !== undefined && block.status === 'complete' && block.text) {
      answer.push(block.text);
    }
  }
  close();
  return exchanges;
}

/** The first `count` exchanges as the host's request lists them. */
export function titleRequest(exchanges: readonly Exchange[], count: number, currentTitle: string | undefined = undefined): NanoChatTitleRequestV1 {
  const messages: NanoChatTitleMessageV1[] = [];
  for (const exchange of exchanges.slice(0, count)) {
    for (const [role, text] of [['user', exchange.user], ['assistant', exchange.assistant]] as const) {
      // Cut by code points: a lone surrogate would not be valid JSON for the host.
      const cut = Array.from(text.slice(0, MESSAGE_CHARS * 2)).slice(0, MESSAGE_CHARS).join('');
      if (cut.trim()) messages.push({ role, text: cut });
    }
  }
  return { messages, ...(currentTitle ? { currentTitle } : {}) };
}

/** A signed-in account whose plan has the gateway and one of the modes a title may use. */
export function autoTitleAvailable(status: NanoAccountStatusV1 | undefined, safeMode: boolean): boolean {
  if (safeMode || status === undefined || status.state !== 'signed-in') return false;
  const { capabilities, entitlements } = status;
  return (
    capabilities?.gateway === true &&
    entitlements !== null &&
    entitlements.features.localAgent &&
    entitlements.modes.some((mode) => mode.available && (mode.id === 'free' || mode.id === 'fast' || mode.id === 'auto'))
  );
}

export interface AutoTitleDeps {
  storage(): Pick<Storage, 'getItem' | 'setItem'> | undefined;
  /** Signed in, with a mode a title may use, outside safe mode. Nothing is asked otherwise. */
  available(): boolean;
  /** One title for the replies; rejects when the host cannot name the chat. */
  suggest(request: NanoChatTitleRequestV1): Promise<string>;
  /** The title the chat shows now, or undefined when it is gone. */
  titleOf(sessionId: string): string | undefined;
  /** Renames through the host; false when it refused. */
  rename(sessionId: string, title: string): Promise<boolean>;
}

export class ChatAutoTitles {
  private entries: Map<string, AutoTitleEntry> | undefined;
  private readonly inflight = new Set<string>();

  constructor(private readonly deps: AutoTitleDeps) {}

  /** A chat the person started here. `initialTitle` is the title the host gave it. */
  register(sessionId: string, initialTitle: string): void {
    const entries = this.load();
    entries.delete(sessionId);
    entries.set(sessionId, { auto: 'pending', initialTitle, attempts: 0 });
    while (entries.size > CHAT_AUTO_TITLE_MAX_ENTRIES) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
    this.save();
  }

  /** The person named the chat, or it is gone: the automation leaves it alone for good. */
  forget(sessionId: string): void {
    if (this.load().delete(sessionId)) this.save();
  }

  /** Whether the chat may still be named by this module. */
  tracks(sessionId: string): boolean {
    return this.load().has(sessionId);
  }

  /** Looks at a chat after its snapshot changed. Resolves when any naming it started is over. */
  async observe(snapshot: Pick<SessionSnapshot, 'session' | 'blocks'>): Promise<void> {
    const { session } = snapshot;
    const entry = this.load().get(session.id);
    if (!entry || entry.auto === 'refined' || session.status !== 'idle' || this.inflight.has(session.id)) return;
    if (!titleIsAutomatic(entry, session.title)) {
      this.forget(session.id);
      return;
    }
    const refine = entry.auto === 'named';
    const needed = refine ? CHAT_AUTO_TITLE_REFINE_AFTER : 1;
    const exchanges = completedExchanges(snapshot.blocks);
    if (exchanges.length < needed || !this.deps.available()) return;
    this.inflight.add(session.id);
    try {
      let suggested: string | undefined;
      try {
        suggested = await this.deps.suggest(titleRequest(exchanges, needed, refine ? session.title : undefined));
      } catch {
        suggested = undefined;
      }
      await this.finish(session.id, entry, suggested);
    } finally {
      this.inflight.delete(session.id);
    }
  }

  private async finish(sessionId: string, started: AutoTitleEntry, suggested: string | undefined): Promise<void> {
    const entries = this.load();
    const current = entries.get(sessionId);
    // Renamed or deleted while the host was answering.
    if (!current || current.auto !== started.auto) return;
    const live = this.deps.titleOf(sessionId);
    if (live === undefined || !titleIsAutomatic(current, live)) {
      this.forget(sessionId);
      return;
    }
    const refine = started.auto === 'named';
    let written: string | undefined;
    if (suggested !== undefined) {
      if (suggested === live) written = live;
      else if (await this.deps.rename(sessionId, suggested)) written = this.deps.titleOf(sessionId) ?? suggested;
    }
    // The person may have renamed the chat during the rename above.
    const latest = entries.get(sessionId);
    if (!latest || latest.auto !== started.auto) return;
    if (written !== undefined) {
      entries.set(sessionId, { auto: refine ? 'refined' : 'named', initialTitle: latest.initialTitle, lastAutoTitle: written, attempts: 0 });
    } else if (latest.attempts + 1 >= CHAT_AUTO_TITLE_MAX_ATTEMPTS) {
      // Give up quietly: a pending chat keeps its title, a named one stays named.
      if (refine) entries.set(sessionId, { ...latest, auto: 'refined', attempts: 0 });
      else entries.delete(sessionId);
    } else {
      entries.set(sessionId, { ...latest, attempts: latest.attempts + 1 });
    }
    this.save();
  }

  private load(): Map<string, AutoTitleEntry> {
    if (this.entries) return this.entries;
    let raw: string | null | undefined;
    try {
      raw = this.deps.storage()?.getItem(CHAT_AUTO_TITLE_KEY);
    } catch {
      raw = undefined;
    }
    this.entries = parseAutoTitles(raw);
    return this.entries;
  }

  private save(): void {
    try {
      this.deps.storage()?.setItem(CHAT_AUTO_TITLE_KEY, serializeAutoTitles(this.load()));
    } catch {
      // The names are optional local metadata; a chat keeps the title it has.
    }
  }
}
