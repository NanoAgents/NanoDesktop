/**
 * Synthetic host of the Nano cloud rich family for the Lab. It answers the 14
 * commands of `contracts/nano-cloud-rich-v1.ts` with records the strict
 * decoders of `nanoCloudRichWire.ts` accept, in the host's order: decode,
 * safe mode, the fence, the family (`conversations` 2), then the command's
 * own rules. A refused command makes no synthetic Nano request (`requests`
 * stays as it was), so a Lab spec can prove zero network for safe mode,
 * signed-out and a location without the family.
 *
 * Conversations, turns and sends come from {@link LabRichSessions}. In the
 * Lab (`labHost.ts`) those are the Lab cloud host's own (`nanoCloudFake.ts`):
 * a send with files names a reader the v2 stream commands follow, and the
 * history shows what either command family wrote. Without them (unit tests)
 * the fake keeps its own synthetic place, whose sends are answered at once.
 * The uploads, the server files, the linked conversations and the handles
 * are this fake's own. `loseNextAnswer` applies the next effect of a command
 * and answers as the host does when that answer was lost.
 */
import fixture from '../../../../../contracts/fixtures/unified-shell/nano-cloud-rich-v1.json';
import { isCustodyStamp } from '../../shared/location/workLocation';
import {
  NANO_CLOUD_RICH_COMMANDS_V1,
  isNanoCloudHandle,
  type NanoCloudFileRefV1,
  type NanoCloudLinkedV1,
  type NanoCloudLocalFileV1,
  type NanoCloudRichErrorCodeV1,
  type NanoCloudRichPolicyV1,
  type NanoCloudUploadStateV1,
} from '../../../../../contracts/nano-cloud-rich-v1';
import {
  isNanoCloudBlank,
  isNanoCloudClientMessageId,
  isNanoCloudSessionId,
  isNanoCloudTurnId,
  type NanoCloudAttachmentV1,
  type NanoCloudHistoryMessageV1,
} from '../../../../../contracts/nano-cloud-v1';
import { NANO_MODE_IDS } from '../../../../../contracts/nano-server-v1';
import type { HostFenceV1 } from '../../../../../contracts/work-location-v1';
import type { LabArgs, LabHandlers } from './labHandlers';

type Command = keyof typeof NANO_CLOUD_RICH_COMMANDS_V1;

export const LAB_RICH_POLICY = fixture.policy.host as NanoCloudRichPolicyV1;
export const LAB_RICH_REPLY = 'This is a synthetic Nano Cloud reply with your files.';
const AT = '2026-11-15T10:00:00Z';

export interface LabPickedFile {
  readonly name: string;
  readonly size: number;
}

/** What the system file dialog returns in the Lab unless a spec replaces it. */
export const LAB_PICKED_FILES: readonly LabPickedFile[] = [
  { name: 'photo.png', size: 12 },
  { name: 'table.csv', size: 10 },
  { name: 'report.docx', size: 9_000_000 },
];

/** A conversation as the rich commands read it. */
export interface LabRichSession {
  readonly title: string | null;
  readonly messages: readonly NanoCloudHistoryMessageV1[];
}

/** One send as the rich command hands it on: the v2 send's own members. */
export interface LabRichSend {
  readonly fence: HostFenceV1;
  readonly clientMessageId: string;
  readonly sessionId: string | null;
  readonly message: string;
  readonly model: string | null;
}

/** The conversations, turns and sends of one place (by its location key) the rich commands use. */
export interface LabRichSessions {
  get(location: string, sessionId: string): LabRichSession | undefined;
  all(location: string): readonly (readonly [string, LabRichSession])[];
  remove(location: string, sessionId: string): boolean;
  /** A new conversation, listed first. */
  create(location: string, sessionId: string, title: string, messages: readonly NanoCloudHistoryMessageV1[]): void;
  turn(location: string, turnId: string): { readonly sessionId: string | null; readonly running: boolean } | undefined;
  /** A turn of `sessionId` runs now. */
  busy(location: string, sessionId: string): boolean;
  /**
   * Takes the message with `attachments` on the user message it writes: the
   * send's answer without protocol and fence (`streaming` names a v2 reader),
   * and the id of that message when one was written.
   */
  send(request: LabRichSend, attachments: readonly NanoCloudAttachmentV1[]): Promise<{ readonly answer: Record<string, unknown>; readonly messageId: number | null }>;
  /** The reader a `streaming` answer named is dropped: the host never delivered that answer. */
  abandon?(streamId: string): void;
}

export interface LabRichOptions {
  /** The fence the Lab cloud host reports now; undefined when it reports no context. */
  fence(): HostFenceV1 | undefined;
  safeMode(): boolean;
  /** The families the Lab context declares now. */
  families(): readonly { readonly id: string; readonly version: number }[];
  /** The Lab cloud host's conversations; without them this fake keeps its own synthetic place. */
  sessions?: LabRichSessions;
  /** The files the open dialog returns; `null`: the user closed it. */
  pick?(): readonly LabPickedFile[] | null;
  /** The path the save dialog grants; `null`: the user closed it. */
  saveTarget?(name: string | null): string | null;
}

export interface LabNanoCloudRich {
  readonly handlers: LabHandlers;
  /** Every rich command received, in order. */
  readonly calls: string[];
  /** Every synthetic Nano request made after admission (`GET chat/policy` …). */
  readonly requests: string[];
  /** Chunks the synthetic server stored: one per offset when nothing is duplicated. */
  readonly chunkWrites: { readonly name: string; readonly offset: number; readonly bytes: number }[];
  /** Files written to granted paths. */
  readonly saved: { readonly target: string; readonly bytes: number }[];
  /** Replaces what the open dialog returns (`null`: the user closes it). */
  setPick(files: readonly LabPickedFile[] | null): void;
  /** A running turn of `sessionId` in this fake's own place; returns its id. */
  startTurn(sessionId: string): string;
  finishTurn(turnId: string): void;
  /** The next call of `command` takes effect but its answer is lost. */
  loseNextAnswer(command: Command): void;
  /** The next call of `command` is refused with `code` before anything is done. */
  refuseNext(command: Command, code: NanoCloudRichErrorCodeV1): void;
  /** The next call of `command` waits after its request was made, until {@link release}: its answer arrives late. */
  hold(command: Command): void;
  release(command: Command): void;
  messagesOf(sessionId: string): readonly NanoCloudHistoryMessageV1[] | undefined;
}

/** The latest Lab rich host, for E2E probes. */
export let currentLabNanoCloudRich: LabNanoCloudRich | undefined;

const refusal = (code: NanoCloudRichErrorCodeV1) => ({ code });

interface Upload {
  sent: number;
  uploaded: boolean;
  session: boolean;
  /** The last step's answer was lost: the next step reads the server's offset. */
  lost: boolean;
}

interface Place {
  readonly serverFiles: Map<string, { readonly name: string; readonly bytes: number }>;
  /** Server file tokens of attachments: session id → `${messageId}:${index}` → token. */
  readonly tokens: Map<string, Map<string, string>>;
  readonly linked: NanoCloudLinkedV1[];
  readonly sends: Map<string, { readonly signature: string }>;
  branches: number;
  files: number;
}

/** This fake's own conversations (unit tests): sends are answered at once. */
interface OwnPlace {
  readonly conversations: Map<string, { title: string; messages: NanoCloudHistoryMessageV1[] }>;
  readonly turns: Map<string, { readonly sessionId: string; running: boolean }>;
  readonly answered: Map<string, string>;
  messageIds: number;
}

type Handle =
  | { readonly kind: 'local'; readonly scope: string; readonly file: NanoCloudLocalFileV1; upload: Upload }
  | { readonly kind: 'server'; readonly scope: string; readonly token: string; readonly name: string | null };

function newHandle(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot).toLowerCase();
};
const isImage = (name: string) => LAB_RICH_POLICY.attachments.imageExtensions.includes(extensionOf(name));

/** `RichPolicy::route`: a listed non-image document uploads with its MIME type; anything else travels inline. */
function route(name: string): Pick<NanoCloudLocalFileV1, 'route' | 'mimeType'> {
  const extension = extensionOf(name);
  const document = LAB_RICH_POLICY.attachments.documents.find((entry) => entry.extension === extension);
  return document !== undefined && !LAB_RICH_POLICY.attachments.imageExtensions.includes(extension)
    ? { route: 'upload', mimeType: document.mimeType }
    : { route: 'inline', mimeType: null };
}

const message = (id: number, role: string, content: string, attachments: NanoCloudAttachmentV1[] = []): NanoCloudHistoryMessageV1 => ({
  id, role, content, reasoning: null, timestampUtc: AT, finishReason: role === 'assistant' ? 'stop' : null, toolName: null, toolSteps: [], attachments,
});

const REPORT_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function seedOwn(): OwnPlace {
  return {
    conversations: new Map([
      ['sess_lab_report', {
        title: 'Quarterly report',
        messages: [
          message(41, 'user', 'Here is the table', [{ type: 'file', name: 'table.csv', mimeType: 'text/csv', caption: null }]),
          message(42, 'assistant', 'The quarterly report is ready', [{ type: 'file', name: 'report.docx', mimeType: REPORT_DOCX, caption: 'Report' }]),
        ],
      }],
      ['sess_lab_notes', { title: 'Notes', messages: [message(51, 'user', 'Remind me about the call'), message(52, 'assistant', 'Noted')] }],
    ]),
    turns: new Map(),
    answered: new Map(),
    messageIds: 100,
  };
}

/** The rich state of a place. `own`: the seeded report file of this fake's own conversations. */
function seedPlace(own: boolean, parent: string): Place {
  return {
    serverFiles: new Map(own ? [['lab-token-report', { name: 'report.docx', bytes: 2048 }]] : []),
    tokens: new Map(own ? [['sess_lab_report', new Map([['42:0', 'lab-token-report']])]] : []),
    linked: [
      { id: 7, parentSessionId: parent, sessionId: '', title: 'Quarterly numbers', state: 'proposed', initiation: 'offer', prompt: 'Collect the quarterly numbers', createdAtUtc: AT, finishedAtUtc: null },
      ...(own
        ? [{ id: 5, parentSessionId: parent, sessionId: 'sess_lab_notes', title: 'Notes', state: 'idle', initiation: 'branch', prompt: null, createdAtUtc: AT, finishedAtUtc: AT } satisfies NanoCloudLinkedV1]
        : []),
    ],
    sends: new Map(),
    branches: 0,
    files: 0,
  };
}

/** This fake's own conversations behind {@link LabRichSessions}. */
function ownSessions(places: Map<string, OwnPlace>): LabRichSessions {
  const of = (location: string) => {
    let place = places.get(location);
    if (place === undefined) {
      place = seedOwn();
      places.set(location, place);
    }
    return place;
  };
  return {
    get: (location, sessionId) => of(location).conversations.get(sessionId),
    all: (location) => [...of(location).conversations.entries()],
    remove: (location, sessionId) => of(location).conversations.delete(sessionId),
    create(location, sessionId, title, messages) {
      const place = of(location);
      const rest = [...place.conversations.entries()];
      place.conversations.clear();
      place.conversations.set(sessionId, { title, messages: [...messages] });
      for (const [key, value] of rest) place.conversations.set(key, value);
    },
    turn: (location, turnId) => of(location).turns.get(turnId),
    busy: (location, sessionId) => [...of(location).turns.values()].some((turn) => turn.running && turn.sessionId === sessionId),
    async send(request, attachments) {
      const place = of(request.fence.location);
      const earlier = place.answered.get(request.clientMessageId);
      if (earlier !== undefined) return { answer: { outcome: 'answered', sessionId: earlier }, messageId: null };
      if (request.sessionId !== null && [...place.turns.values()].some((turn) => turn.running && turn.sessionId === request.sessionId)) {
        return { answer: { outcome: 'busy' }, messageId: null };
      }
      const target = request.sessionId ?? `sess_lab_new${place.conversations.size + 1}`;
      const conversation = place.conversations.get(target) ?? { title: request.message.trim().slice(0, 40) || 'Files', messages: [] };
      place.conversations.set(target, conversation);
      place.messageIds += 2;
      conversation.messages.push(message(place.messageIds - 1, 'user', request.message, [...attachments]), message(place.messageIds, 'assistant', LAB_RICH_REPLY));
      place.answered.set(request.clientMessageId, target);
      return { answer: { outcome: 'answered', sessionId: target }, messageId: place.messageIds - 1 };
    },
  };
}

/** `request` with exactly `keys` (each present) and a fence of location, accountGeneration and optional custodyStamp. */
function requestOf(args: LabArgs, keys: readonly string[]): Record<string, unknown> {
  const request = args.request;
  if (typeof request !== 'object' || request === null || Array.isArray(request)) throw refusal('invalid');
  const fields = request as Record<string, unknown>;
  const names = Object.keys(fields);
  if (names.length !== keys.length + 1 || !['fence', ...keys].every((key) => Object.hasOwn(fields, key))) throw refusal('invalid');
  const fence = fields.fence as Record<string, unknown> | null;
  if (typeof fence !== 'object' || fence === null || Array.isArray(fence)) throw refusal('invalid');
  const hasStamp = Object.hasOwn(fence, 'custodyStamp');
  if (
    Object.keys(fence).length !== (hasStamp ? 3 : 2)
    || !Object.hasOwn(fence, 'location')
    || !Object.hasOwn(fence, 'accountGeneration')
    || typeof fence.location !== 'string'
    || !(fence.accountGeneration === null || Number.isSafeInteger(fence.accountGeneration))
    || (hasStamp && fence.custodyStamp !== null && fence.custodyStamp !== undefined && typeof fence.custodyStamp !== 'string')
  ) throw refusal('invalid');
  return fields;
}

export function createLabNanoCloudRich(options: LabRichOptions): LabNanoCloudRich {
  const own = new Map<string, OwnPlace>();
  const sessions = options.sessions ?? ownSessions(own);
  const places = new Map<string, Place>();
  const handles = new Map<string, Handle>();
  const calls: string[] = [];
  const requests: string[] = [];
  const chunkWrites: { name: string; offset: number; bytes: number }[] = [];
  const saved: { target: string; bytes: number }[] = [];
  const losing = new Set<Command>();
  const refusing = new Map<Command, NanoCloudRichErrorCodeV1>();
  /** A hold armed for the next call of a command, and the release of a call that waits. */
  const armed = new Set<Command>();
  const waiting = new Map<Command, () => void>();
  const released = new Set<Command>();
  async function gate(command: Command): Promise<void> {
    if (!armed.delete(command)) return;
    if (released.delete(command)) return;
    await new Promise<void>((resolve) => waiting.set(command, resolve));
  }
  let pick = options.pick ?? (() => LAB_PICKED_FILES);
  let turnSerial = 0;

  const scopeOf = (fence: HostFenceV1) => `${fence.location}|${fence.accountGeneration}|${fence.custodyStamp ?? ''}`;
  const placeOf = (location: string) => {
    let place = places.get(location);
    if (place === undefined) {
      // The proposal belongs to the first conversation the place lists.
      const parent = options.sessions === undefined ? 'sess_lab_report' : (sessions.all(location)[0]?.[0] ?? 'sess_lab_report');
      place = seedPlace(options.sessions === undefined, parent);
      places.set(location, place);
    }
    return place;
  };

  /** The host's order: safe mode, the fence, then the family. */
  function admit(command: Command, args: LabArgs, keys: readonly string[]): { fields: Record<string, unknown>; fence: HostFenceV1; place: Place; scope: string } {
    const fields = requestOf(args, keys);
    if (options.safeMode()) throw refusal('safe-mode');
    const current = options.fence();
    const sent = fields.fence as { location: string; accountGeneration: number | null; custodyStamp?: string | null };
    if (
      current === undefined
      || sent.location !== current.location
      || sent.accountGeneration !== current.accountGeneration
      || !isCustodyStamp(current.custodyStamp)
      || !isCustodyStamp(sent.custodyStamp)
      || sent.custodyStamp !== current.custodyStamp
    ) throw refusal('stale-fence');
    if (!options.families().some((family) => family.id === 'conversations' && family.version === 2)) throw refusal('feature-unavailable');
    const refused = refusing.get(command);
    if (refused !== undefined) {
      refusing.delete(command);
      throw refusal(refused);
    }
    return { fields, fence: current, place: placeOf(current.location), scope: scopeOf(current) };
  }

  const answer = (fence: HostFenceV1, rest: object) => ({ protocol: 1, fence, ...rest });
  const lose = (command: Command) => losing.delete(command);
  const local = (scope: string, file: unknown) => {
    if (typeof file !== 'string' || !isNanoCloudHandle(file)) throw refusal('invalid');
    const found = handles.get(file);
    if (found?.kind !== 'local' || found.scope !== scope) throw refusal('handle-unknown');
    return found;
  };
  const session = (value: unknown) => {
    if (typeof value !== 'string' || !isNanoCloudSessionId(value)) throw refusal('invalid');
    return value;
  };
  const serverHandle = (scope: string, token: string, name: string | null) => {
    for (const [handle, known] of handles) {
      if (known.scope === scope && known.kind === 'server' && known.token === token) return handle;
    }
    const handle = newHandle();
    handles.set(handle, { kind: 'server', scope, token, name });
    return handle;
  };
  const uploadState = (handle: Extract<Handle, { kind: 'local' }>): NanoCloudUploadStateV1 => {
    const { size } = handle.file;
    if (handle.file.route === 'inline') return { state: 'inline', size };
    if (handle.upload.uploaded) return { state: 'uploaded', size };
    return handle.upload.session ? { state: 'uploading', sent: handle.upload.sent, size } : { state: 'pending', size };
  };

  const handlers: Record<string, (args: LabArgs) => unknown> = {
    [NANO_CLOUD_RICH_COMMANDS_V1.policy]: (args) => {
      const { fence } = admit('policy', args, []);
      requests.push('GET chat/policy');
      if (lose('policy')) throw refusal('offline');
      return answer(fence, { policy: LAB_RICH_POLICY });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.steer]: (args) => {
      const { fields, fence } = admit('steer', args, ['turnId', 'text']);
      if (typeof fields.turnId !== 'string' || !isNanoCloudTurnId(fields.turnId) || typeof fields.text !== 'string' || isNanoCloudBlank(fields.text)) throw refusal('invalid');
      if (fields.text.trim().length > LAB_RICH_POLICY.steer.maxTextLength) throw refusal('invalid');
      requests.push('POST chat/turns/{turnId}/steer');
      const turn = sessions.turn(fence.location, fields.turnId);
      if (turn === undefined) throw refusal('turn-not-found');
      if (!turn.running) throw refusal('turn-not-running');
      if (lose('steer')) return answer(fence, { outcome: 'unconfirmed' });
      return answer(fence, { outcome: 'steered', turn: { turnId: fields.turnId, sessionId: turn.sessionId, startedAtUtc: AT, completedAtUtc: null, outcome: null } });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.search]: async (args) => {
      const { fields, fence } = admit('search', args, ['query', 'sessionIds']);
      // As the host trims it (Rust `str::trim`: Unicode White_Space, so U+0085 goes and U+FEFF stays).
      const query = typeof fields.query === 'string' ? fields.query.replace(/^\p{White_Space}+/u, '').replace(/\p{White_Space}+$/u, '') : '';
      const only = fields.sessionIds === null ? null : Array.isArray(fields.sessionIds) ? fields.sessionIds.map(session) : undefined;
      if (only === undefined || query.length < LAB_RICH_POLICY.search.minQueryLength || query.length > LAB_RICH_POLICY.search.maxQueryLength) throw refusal('invalid');
      requests.push('POST sessions/search');
      await gate('search');
      if (lose('search')) throw refusal('offline');
      const hits: { sessionId: string; snippet: string }[] = [];
      for (const [sessionId, conversation] of sessions.all(fence.location)) {
        if (only !== null && !only.includes(sessionId)) continue;
        for (const entry of conversation.messages) {
          if (entry.content.toLowerCase().includes(query.toLowerCase())) hits.push({ sessionId, snippet: entry.content });
        }
      }
      return answer(fence, { query, hits, indexing: false });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.delete]: async (args) => {
      const { fields, fence } = admit('delete', args, ['sessionId']);
      const sessionId = session(fields.sessionId);
      requests.push('DELETE sessions/{sessionId}');
      // A held deletion is made and answered when it is released.
      await gate('delete');
      if (sessions.busy(fence.location, sessionId)) throw refusal('turn-busy');
      const existed = sessions.remove(fence.location, sessionId);
      if (lose('delete')) return answer(fence, { outcome: 'unconfirmed' });
      return answer(fence, { outcome: existed ? 'deleted' : 'already-gone' });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.branch]: async (args) => {
      const { fields, fence, place } = admit('branch', args, ['sessionId', 'messageId']);
      const sessionId = session(fields.sessionId);
      if (!Number.isSafeInteger(fields.messageId) || (fields.messageId as number) < 1) throw refusal('invalid');
      requests.push('POST sessions/{sessionId}/branch');
      await gate('branch');
      const source = sessions.get(fence.location, sessionId);
      const at = source?.messages.findIndex((entry) => entry.id === fields.messageId && (entry.role === 'user' || entry.role === 'assistant')) ?? -1;
      if (source === undefined) throw refusal('not-found');
      if (at < 0) throw refusal('session-rejected');
      place.branches += 1;
      const branchId = `sess_lab_branch${place.branches}`;
      const point = source.messages[at];
      const title = `Branch of ${source.title ?? 'a conversation'}`;
      // The branch copies the messages up to the branch point; the source keeps all of its own.
      sessions.create(fence.location, branchId, title, source.messages.slice(0, at + 1).map((entry) => ({ ...entry })));
      const tokens = place.tokens.get(sessionId);
      if (tokens !== undefined) place.tokens.set(branchId, new Map(tokens));
      if (lose('branch')) return answer(fence, { outcome: 'unconfirmed' });
      return answer(fence, {
        outcome: 'branched',
        branch: { sessionId: branchId, parentSessionId: sessionId, title, agentId: 0, draft: point.role === 'user' ? point.content : null },
      });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.linked]: (args) => {
      const { fence, place } = admit('linked', args, []);
      requests.push('GET sub-sessions');
      if (lose('linked')) throw refusal('offline');
      const active = sessions.all(fence.location).filter(([sessionId]) => sessions.busy(fence.location, sessionId)).map(([sessionId]) => sessionId);
      return answer(fence, { linked: place.linked.map((item) => ({ ...item })), activeSessionIds: active, wakePending: false });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.decideLinked]: (args) => {
      const { fields, fence, place } = admit('decideLinked', args, ['id', 'decision']);
      const { id, decision } = fields;
      if (!Number.isSafeInteger(id) || (id as number) < 1 || !['accept', 'dismiss', 'stop'].includes(decision as string)) throw refusal('invalid');
      requests.push(`POST sub-sessions/{id}/${decision as string}`);
      const index = place.linked.findIndex((item) => item.id === id);
      if (index < 0) throw refusal('linked-not-found');
      const item = place.linked[index];
      const proposal = item.state === 'proposed';
      const live = item.state === 'queued' || item.state === 'running';
      if ((decision === 'accept' || decision === 'dismiss') && !proposal) throw refusal('proposal-closed');
      if (decision === 'stop' && !live) throw refusal('linked-rejected');
      const decided: NanoCloudLinkedV1 = { ...item, state: decision === 'accept' ? 'queued' : decision === 'dismiss' ? 'dismissed' : 'stopped', finishedAtUtc: decision === 'accept' ? null : AT };
      if (decision === 'dismiss') place.linked.splice(index, 1);
      else place.linked[index] = decided;
      if (lose('decideLinked')) return answer(fence, { outcome: 'unconfirmed' });
      return answer(fence, { outcome: 'decided', linked: decided });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.history]: async (args) => {
      const keys = ['sessionId', ...(['offset', 'limit'] as const).filter((key) => Object.hasOwn((args.request ?? {}) as object, key))];
      const { fields, fence, place, scope } = admit('history', args, keys);
      const sessionId = session(fields.sessionId);
      const limit = fields.limit === undefined || fields.limit === null ? 50 : (fields.limit as number);
      const offset = fields.offset === undefined || fields.offset === null ? undefined : (fields.offset as number);
      if (!Number.isSafeInteger(limit) || limit < 1 || (offset !== undefined && !(Number.isSafeInteger(offset) && offset >= 0))) throw refusal('invalid');
      requests.push('GET sessions/{sessionId}/messages');
      // A held read answers what the server has when it is released.
      await gate('history');
      if (lose('history')) throw refusal('offline');
      const conversation = sessions.get(fence.location, sessionId);
      if (conversation === undefined) throw refusal('not-found');
      const total = conversation.messages.length;
      const start = offset === undefined ? Math.max(0, total - limit) : Math.min(offset, total);
      const messages = conversation.messages.slice(start, start + limit);
      const tokens = place.tokens.get(sessionId);
      const files: NanoCloudFileRefV1[] = [];
      messages.forEach((entry, index) => entry.attachments.forEach((attachment, position) => {
        const token = tokens?.get(`${entry.id}:${position}`);
        if (token === undefined) return;
        files.push({ message: index, attachment: position, file: serverHandle(scope, token, attachment.name), document: null, source: 'Hermes workspace' });
      }));
      return answer(fence, { page: { sessionId, messages, offset: start, hasOlder: start > 0 }, files });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.pickFiles]: (args) => {
      const { fence, scope } = admit('pickFiles', args, []);
      const picked = pick();
      if (picked === null || picked.length === 0) return answer(fence, { outcome: 'cancelled' });
      const files = picked.map((entry) => {
        const file: NanoCloudLocalFileV1 = { file: newHandle(), name: entry.name, size: entry.size, ...route(entry.name) };
        handles.set(file.file, { kind: 'local', scope, file, upload: { sent: 0, uploaded: false, session: false, lost: false } });
        return file;
      });
      return answer(fence, { outcome: 'picked', files });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.releaseFiles]: (args) => {
      const { fields, fence, scope } = admit('releaseFiles', args, ['files']);
      if (!Array.isArray(fields.files) || !fields.files.every((file) => typeof file === 'string' && isNanoCloudHandle(file))) throw refusal('invalid');
      let released = 0;
      for (const file of fields.files as string[]) {
        const found = handles.get(file);
        if (found?.kind === 'local' && found.scope === scope && handles.delete(file)) released += 1;
      }
      return answer(fence, { released });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.uploadStep]: (args) => {
      const { fields, fence, scope } = admit('uploadStep', args, ['file']);
      const handle = local(scope, fields.file);
      const { upload, file } = handle;
      if (upload.lost) {
        // The host knows only that the last answer was lost: it reads the server's offset, and no chunk is sent again.
        upload.lost = false;
        requests.push('GET chat/uploads/sessions/{id}');
        return answer(fence, { file: file.file, upload: uploadState(handle) });
      }
      if (file.route === 'inline' || upload.uploaded) return answer(fence, { file: file.file, upload: uploadState(handle) });
      const before = upload.sent;
      if (!upload.session) {
        requests.push('POST chat/uploads/sessions');
        upload.session = true;
      }
      const bytes = Math.min(LAB_RICH_POLICY.attachments.uploadChunkBytes, file.size - upload.sent);
      requests.push('PUT chat/uploads/sessions/{id}');
      chunkWrites.push({ name: file.name, offset: upload.sent, bytes });
      upload.sent += bytes;
      if (upload.sent >= file.size) upload.uploaded = true;
      if (lose('uploadStep')) {
        upload.lost = true;
        return answer(fence, { file: file.file, upload: { state: 'paused', reason: 'interrupted', sent: upload.session && before > 0 ? before : null, size: file.size } });
      }
      return answer(fence, { file: file.file, upload: uploadState(handle) });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.cancelUpload]: (args) => {
      const { fields, fence, scope } = admit('cancelUpload', args, ['file']);
      const handle = local(scope, fields.file);
      if (handle.upload.session && !handle.upload.uploaded) requests.push('DELETE chat/uploads/sessions/{id}');
      if (!handle.upload.uploaded) handle.upload = { sent: 0, uploaded: false, session: false, lost: false };
      return answer(fence, { file: handle.file.file, outcome: lose('cancelUpload') ? 'unconfirmed' : 'cancelled' });
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.send]: async (args) => {
      const { fields, fence, place, scope } = admit('send', args, ['clientMessageId', 'sessionId', 'message', 'model', 'files']);
      const { clientMessageId, message: text, model } = fields;
      const sessionId = fields.sessionId === null ? null : session(fields.sessionId);
      if (typeof clientMessageId !== 'string' || !isNanoCloudClientMessageId(clientMessageId) || typeof text !== 'string'
        || !(model === null || NANO_MODE_IDS.includes(model as never)) || !Array.isArray(fields.files)) throw refusal('invalid');
      const picked = (fields.files as unknown[]).map((file) => local(scope, file));
      if (new Set(picked).size !== picked.length || (isNanoCloudBlank(text) && picked.length === 0)) throw refusal('invalid');
      if (picked.length > LAB_RICH_POLICY.attachments.maxCount) throw refusal('attachment-count');
      if (picked.some((entry) => entry.file.size === 0)) throw refusal('attachment-empty');
      const total = picked.reduce((sum, entry) => sum + entry.file.size, 0);
      if (picked.some((entry) => entry.file.size > LAB_RICH_POLICY.attachments.maxFileBytes) || total > LAB_RICH_POLICY.attachments.maxTotalBytes) throw refusal('attachment-too-large');
      if (picked.some((entry) => entry.file.route === 'upload' && !entry.upload.uploaded)) throw refusal('attachment-pending');
      if (sessionId !== null && sessions.get(fence.location, sessionId) === undefined) throw refusal('not-found');
      const signature = JSON.stringify([sessionId, text, model, picked.map((entry) => [entry.file.name, entry.file.size])]);
      // An explicit retry names the same files: other bytes under the same id are refused before any request.
      const earlier = place.sends.get(clientMessageId);
      if (earlier !== undefined && earlier.signature !== signature) throw refusal('attachment-changed');
      requests.push('POST chat/with-attachments');
      place.sends.set(clientMessageId, { signature });
      const attachments: NanoCloudAttachmentV1[] = picked.map((entry) => ({ type: isImage(entry.file.name) ? 'image' : 'file', name: entry.file.name, mimeType: entry.file.mimeType, caption: null }));
      const { answer: sent, messageId } = await sessions.send({ fence, clientMessageId, sessionId, message: text, model: model as string | null }, attachments);
      if (messageId !== null && typeof sent.sessionId === 'string') {
        // What the server now keeps: each attachment of the message as one of its files.
        let tokens = place.tokens.get(sent.sessionId);
        if (tokens === undefined) {
          tokens = new Map();
          place.tokens.set(sent.sessionId, tokens);
        }
        for (const [index, entry] of picked.entries()) {
          place.files += 1;
          const token = `lab-token-${place.files}`;
          place.serverFiles.set(token, { name: entry.file.name, bytes: entry.file.size });
          tokens.set(`${messageId}:${index}`, token);
        }
      }
      if (lose('send')) {
        // The answer is lost: the host has no reader of it (the server turn runs on).
        if (sent.outcome === 'streaming' && typeof sent.streamId === 'string') sessions.abandon?.(sent.streamId);
        return answer(fence, { outcome: 'interrupted' });
      }
      return answer(fence, sent);
    },
    [NANO_CLOUD_RICH_COMMANDS_V1.saveFile]: (args) => {
      const { fields, fence, place, scope } = admit('saveFile', args, ['file']);
      if (typeof fields.file !== 'string' || !isNanoCloudHandle(fields.file)) throw refusal('invalid');
      const found = handles.get(fields.file);
      if (found?.kind !== 'server' || found.scope !== scope) throw refusal('handle-unknown');
      const target = (options.saveTarget ?? ((name) => `C:/Lab/Downloads/${name ?? 'download'}`))(found.name);
      if (target === null) return answer(fence, { outcome: 'cancelled' });
      requests.push('GET files/{token}');
      const file = place.serverFiles.get(found.token);
      if (file === undefined) throw refusal('file-not-found');
      if (lose('saveFile')) return answer(fence, { outcome: 'interrupted' });
      saved.push({ target, bytes: file.bytes });
      return answer(fence, { outcome: 'saved', bytes: file.bytes });
    },
  };

  const recorded: LabHandlers = Object.fromEntries(Object.entries(handlers).map(([command, handler]) => [command, async (args: LabArgs) => {
    calls.push(command);
    return handler(args);
  }]));

  const ownPlace = (): OwnPlace => {
    const fence = options.fence();
    if (fence === undefined) throw new Error('The Lab cloud host has no location.');
    let place = own.get(fence.location);
    if (place === undefined) {
      place = seedOwn();
      own.set(fence.location, place);
    }
    return place;
  };

  const host: LabNanoCloudRich = {
    handlers: recorded,
    calls,
    requests,
    chunkWrites,
    saved,
    setPick(files) {
      pick = () => files;
    },
    startTurn(sessionId) {
      turnSerial += 1;
      const turnId = turnSerial.toString(16).padStart(32, 'a');
      ownPlace().turns.set(turnId, { sessionId, running: true });
      return turnId;
    },
    finishTurn(turnId) {
      for (const place of own.values()) {
        const turn = place.turns.get(turnId);
        if (turn !== undefined) turn.running = false;
      }
    },
    loseNextAnswer(command) {
      losing.add(command);
    },
    refuseNext(command, code) {
      refusing.set(command, code);
    },
    hold(command) {
      armed.add(command);
    },
    release(command) {
      const resolve = waiting.get(command);
      waiting.delete(command);
      if (resolve !== undefined) resolve();
      // A hold whose call has not come yet lets that call through.
      else if (armed.has(command)) released.add(command);
    },
    messagesOf(sessionId) {
      const fence = options.fence();
      return fence === undefined ? undefined : sessions.get(fence.location, sessionId)?.messages;
    },
  };
  currentLabNanoCloudRich = host;
  return host;
}
