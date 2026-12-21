import {
  NANO_CLOUD_COMMANDS_V1,
  NANO_CLOUD_EVENT_V1,
  NANO_CLOUD_HISTORY_PAGE_MAX,
  isNanoCloudBlank,
  isNanoCloudClientMessageId,
  isNanoCloudSessionId,
  isNanoCloudTurnId,
  type NanoCloudAttachmentV1,
  type NanoCloudErrorCodeV1,
  type NanoCloudConversationV1,
  type NanoCloudHistoryMessageV1,
  type NanoCloudJournalEventV1,
  type NanoCloudMessageV1,
  type NanoCloudStreamEndV1,
  type NanoCloudStreamEventV1,
  type NanoCloudStreamFrameV1,
  type NanoCloudTurnStateV1,
} from '../../../../../contracts/nano-cloud-v1';
import { NANO_CLOUD_COMMANDS_V2, NANO_CLOUD_STREAM_PROTOCOL, type NanoCloudErrorCodeV2 } from '../../../../../contracts/nano-cloud-v2';
import {
  NANO_CLOUD_CASES_COMMANDS_V1 as B,
  NANO_CLOUD_CASE_ID,
  NANO_CLOUD_TRANSFER_ID,
  type NanoCloudCaseCardV1, type NanoCloudCaseDetailV1, type NanoCloudCaseRequestV1, type NanoCloudTargetRequestV1,
} from '../../../../../contracts/nano-cloud-cases-v1';
import { NANO_ACCOUNT_EVENT_V1 } from '../../../../../contracts/nano-account-v1';
import {
  BUSINESS_SECTION_GRANTS_V1 as SECTION, NANO_CLOUD_OPEN_BUSINESS_SECTION_V1, type NanoCloudBusinessSectionRequestV1,
} from '../../../../../contracts/nano-cloud-business-sections-v1';
import { ASSISTANT_GRANTS_V1, NANO_CLOUD_OPEN_ASSISTANT_V1, type NanoCloudAssistantRequestV1 } from '../../../../../contracts/nano-cloud-assistants-v1';
import { NANO_CLOUD_CATALOG_COMMANDS_V1 as catalog, type NanoCloudScheduleV1 } from '../../../../../contracts/nano-cloud-catalog-v1';
import { NANO_CLOUD_SCHEDULES_V2, type NanoCloudSchedulesAnswerV2 } from '../../../../../contracts/nano-cloud-schedules-v2';
import { NANO_CLOUD_SCHEDULES_V3, NANO_CLOUD_OPEN_CATALOG_V1, type NanoCloudSchedulesAnswerV3 } from '../../../../../contracts/nano-cloud-schedules-v3';
import { NANO_MODE_IDS, type NanoModeIdV1 } from '../../../../../contracts/nano-server-v1';
import { NANO_CLOUD_CONTEXT_PROTOCOL_V3, workLocationKeyV1, type CloudLocationContextV1, type HostFenceV1 } from '../../../../../contracts/work-location-v1';
import { NANO_CLOUD_CONTEXT_COMMAND_V2, type CloudFamilyV2, type CloudLocationContextV2 } from '../../../../../contracts/work-location-v2';
import { isCustodyStamp } from '../../shared/location/workLocation';
import type { LabEventBus } from './labBus';
import { DAY, HOUR, MINUTE, seededIso, type LabClock } from './labClock';
import { LabDecodeFailure } from './labErrors';
import { caseLab, caseScenario, type CaseScenario } from './nanoCaseActionsFake';
import { LAB_GRAPHS_FAMILY, createLabCloudGraphs, graphsScenarioFromSearch, type LabGraphsScenario } from './nanoCloudGraphsFake';
import type { LabArgs, LabHandlers } from './labHandlers';
import { decodeArgument, enumOf, object, option, string, u32, u64, type Schema } from './labSchema';
import type { LabNanoAccount } from './nanoAccountFake';
import type { LabRichSessions } from './nanoCloudRichFake';

/**
 * Nano cloud conversations (ADR-084) in the UI Lab: a synthetic Nano server
 * and the Rust host's rules in front of it. Nothing leaves the browser and
 * nothing here is a real conversation, model or account; every text is
 * synthetic. It answers the host's commands with the host's shapes: the v1
 * stream commands emit `piui://nano-cloud-v1` frames, and the v2 stream
 * commands (contracts/nano-cloud-v2.ts) answer each frame to one read.
 * Pick a server with `?cloud=`:
 *
 * - `ready` (default): the server offers the conversations family; each
 *   workspace has its own synthetic conversations;
 * - `none`: the server does not offer the family, so there is no cloud location;
 * - `interrupted`: every send reaches the server and runs, but its answer is
 *   lost on the way back (the outcome is unknown to the desktop);
 * - `busy`: every send is refused because another turn is running;
 * - `lost`: a reconnect finds its turn gone, as after a server restart; the
 *   turn's answer was never written;
 * - `revoked`: halfway through a reply the server revokes this device. The
 *   host's one account check after the unexpected end finds it revoked: the
 *   account expires, so every reader of its custody ends `revoked` and no
 *   cloud location is offered any more;
 * - `dropped`: halfway through a reply the connection drops and the host's
 *   account check cannot reach the server either: its readers end
 *   `interrupted`, the account and the server turn keep running, and only an
 *   explicit reconnect follows the turn again.
 *
 * Cloud pipelines (family `graphs` 1) are a separate synthetic owner
 * (`nanoCloudGraphsFake.ts`, `?cloudGraphs=ready|v1|empty|unavailable`) behind
 * this host's gate and location admission; without the parameter the context
 * does not declare the family.
 *
 * Host rules mirrored here: no context and `safe-mode` refusals in safe mode;
 * no context while signed out, without the cloud entitlement or a workspace;
 * a request is decoded as the host decodes it, so one outside its shape
 * (an unknown field, or a missing `fence.accountGeneration`, `sessionId` or
 * `model`, which may be null but must be there) is refused as `invalid`;
 * `stale-fence` before anything else for a fence that is not the current
 * location and account generation; `invalid` for a request outside its rules;
 * every open stream of an old location or generation ends `revoked`; closing a
 * stream never touches the server turn; nothing is retried or resent.
 *
 * v2 readers, as the host keeps them: a `streaming` answer registers one and
 * delivers nothing; `nano_cloud_read_stream_v2` answers its next journal
 * event, or its end once the turn has an outcome, and waits for the synthetic
 * runtime while there is neither; a second read while one is outstanding is
 * refused as `read-pending`; closing it answers an outstanding read with the
 * `closed` end; a custody change answers an outstanding read with the
 * `revoked` end and drops an idle reader without a frame, so its next read
 * answers `not-open` (or `stale-fence`).
 */
export const LAB_CLOUD_SCENARIOS = ['ready', 'none', 'interrupted', 'busy', 'lost', 'revoked', 'dropped'] as const;
export type LabCloudScenario = (typeof LAB_CLOUD_SCENARIOS)[number];

export function cloudScenarioFromSearch(search: string): LabCloudScenario {
  const requested = new URLSearchParams(search).get('cloud');
  return LAB_CLOUD_SCENARIOS.find((name) => name === requested) ?? 'ready';
}

/** Synthetic server identifiers: the account and one profile per workspace of the Lab account. */
export const LAB_CLOUD_ACCOUNT_ID = 'usr_synthetic01';
const PROFILES: Readonly<Record<string, string>> = { ws_synthetic01: 'prf_101', ws_synthetic02: 'prf_202' };

/** Pacing of the synthetic runtime. A message containing "long" streams slowly enough to switch away. */
export const LAB_CLOUD_STEP_MS = 150;
const LONG_STEP_MS = 400;
export const LAB_CLOUD_REPLY = 'This is a synthetic Nano Cloud reply.';
/** A message containing this phrase asks for a synthetic approval before its command runs. */
export const LAB_CLOUD_APPROVAL_TRIGGER = 'needs approval';
const RUN_COMMAND = 'echo synthetic';

/** The synthetic server's own row: it changes as messages are written. */
type LabConversationRecord = { -readonly [K in keyof NanoCloudConversationV1]: NanoCloudConversationV1[K] };

interface LabCloudConversation {
  record: LabConversationRecord;
  messages: NanoCloudHistoryMessageV1[];
}

interface LabCloudTurn {
  readonly turnId: string;
  sessionId: string | null;
  readonly startedAtUtc: string;
  completedAtUtc: string | null;
  outcome: NanoCloudTurnStateV1['outcome'];
  readonly journal: NanoCloudJournalEventV1[];
  readonly clientKey: string;
  readonly message: string;
  /** Cancels the next scripted step. */
  cancel?: () => void;
  /** Set while the synthetic command waits for a decision. */
  pendingApproval?: string;
  reply: string;
}

interface LabCloudPlace {
  readonly conversations: Map<string, LabCloudConversation>;
  readonly turns: Map<string, LabCloudTurn>;
  /** Answered sends whose journal is gone (`409 message_answered`). */
  readonly answered: Map<string, string | null>;
}

interface LabCloudStream {
  readonly streamId: string;
  readonly turnId: string;
  readonly fence: HostFenceV1;
  readonly placeKey: string;
  cursor: number;
  open: boolean;
}

/** A v2 host reader: it holds its cursor and at most one outstanding read. */
interface LabCloudReader {
  readonly streamId: string;
  readonly turn: LabCloudTurn;
  readonly fence: HostFenceV1;
  readonly placeKey: string;
  cursor: number;
  /** Answers the outstanding read. */
  waiting: ((frame: NanoCloudStreamFrameV1) => void) | undefined;
}

export interface LabNanoCloud {
  readonly handlers: LabHandlers;
  readonly scenario: LabCloudScenario;
  currentFence(): HostFenceV1 | undefined;
  contextV2(): CloudLocationContextV2 | null;
  /** Every `nano_cloud_*` command this host received, in order (tests read it). */
  readonly calls: string[];
  /** Holds every following call of `command` until {@link release}. */
  hold(command: string): void;
  /** Lets every held call of `command` continue, in call order. */
  release(command: string): void;
  /** Host streams still open: v1 streams and v2 readers. */
  openStreams(): number;
  /** This host's conversations, turns and v2 sends as the rich family's Lab host uses them (`nanoCloudRichFake.ts`). */
  richSessions(): LabRichSessions;
}

export interface LabNanoCloudOptions {
  /** The context declares `conversations` 2 (default); `false`: a location without the rich family. */
  readonly rich?: boolean;
  /** Explicit fixture only. Ordinary Lab data does not declare a business grant. */
  readonly cases?: CaseScenario | 'ready' | 'missing' | 'conflict' | 'revoked';
  /** With a case scenario the context declares `businessbookmark` 1 (default); `false`: a server before migration 367. */
  readonly bookmarks?: boolean;
  /** Declares `businesswork` 1 (default true for `?cloudCases=work`); `false`: a server before migration 371. */
  readonly workCases?: boolean;
  /** Explicit legacy and revision-bound schedule fixtures. */
  readonly schedules?: 'runtime' | 'graphs' | 'catalog';
  /** Revocation after discovery affects only creation, never the department library. */
  readonly sections?: 'member' | 'admin' | 'revoked';
  readonly assistants?: 'new' | 'department' | 'both' | 'revoked';
  /**
   * Cloud pipelines (`nanoCloudGraphsFake.ts`): the context declares `graphs` 1
   * with this synthetic owner. `null`: not declared. Absent: `?cloudGraphs=` in
   * a browser, otherwise not declared.
   */
  readonly graphs?: LabGraphsScenario | null;
}

/** The latest Lab cloud host, for E2E probes that import this module from the dev server. */
export let currentLabNanoCloud: LabNanoCloud | undefined;

const refusal = (code: NanoCloudErrorCodeV1 | NanoCloudErrorCodeV2): { readonly code: NanoCloudErrorCodeV1 | NanoCloudErrorCodeV2 } => ({ code });

const sameFence = (left: HostFenceV1, right: HostFenceV1): boolean =>
  left.location === right.location && left.accountGeneration === right.accountGeneration && left.custodyStamp === right.custodyStamp;

const FENCE = object({ location: string, accountGeneration: option(u64), custodyStamp: option(string) });
const SCHEMAS = {
  catalog: object({ fence: FENCE }),
  catalogPage: object({ fence: FENCE, destination: enumOf(['skills', 'tasks', 'schedule', 'graphs']) }),
  catalogSkill: object({ fence: FENCE, agentId: u32 }),
  section: object({ fence: FENCE, destination: enumOf(['knowledge', 'forms', 'people', 'usage', 'devices', 'audit']) }),
  assistant: object({ fence: FENCE, destination: enumOf(['new', 'department']) }),
  cases: object({ fence: FENCE }),
  detail: object({ fence: FENCE, id: string }),
  target: object({ fence: FENCE, kind: enumOf(['business', 'context']), id: string }),
  conversations: object({ fence: FENCE }),
  turns: object({ fence: FENCE }),
  history: object({ fence: FENCE, sessionId: string, offset: option(u64), limit: option(u32) }),
  send: object({ fence: FENCE, clientMessageId: string, sessionId: option(string), message: string, model: option(enumOf(NANO_MODE_IDS)) }),
  turnEvents: object({ fence: FENCE, turnId: string, after: u64 }),
  stop: object({ fence: FENCE, turnId: string }),
  approval: object({ fence: FENCE, turnId: string, requestId: string, choice: enumOf(['once', 'deny']) }),
  closeStream: object({ fence: FENCE, streamId: string }),
  readStream: object({ fence: FENCE, streamId: string }),
} as const satisfies Record<string, Schema>;

/**
 * Members the host requires although their value may be null (serde's
 * `deserialize_with = "required"` on an `Option`); `option` of labSchema also
 * takes them missing, so their presence is checked after decoding. Every
 * fence needs its `accountGeneration` the same way.
 */
const PRESENT: { readonly [K in keyof typeof SCHEMAS]?: readonly string[] } = { send: ['sessionId', 'model'] };

/** The `request` argument as the host's `decode` takes it: anything outside its shape is `invalid`. */
function decodeRequest<T>(args: LabArgs, command: keyof typeof SCHEMAS): T {
  let request: T;
  try {
    request = decodeArgument<T>(args, 'request', SCHEMAS[command]);
  } catch (error) {
    if (error instanceof LabDecodeFailure) throw refusal('invalid');
    throw error;
  }
  const fields = request as Readonly<Record<string, unknown>>;
  const fence = fields.fence as Readonly<Record<string, unknown>>;
  if (!Object.hasOwn(fence, 'accountGeneration') || !(PRESENT[command] ?? []).every((key) => Object.hasOwn(fields, key))) throw refusal('invalid');
  return request;
}

function message(role: string, content: string, at: string, id: number | null, extra: Partial<NanoCloudHistoryMessageV1> = {}): NanoCloudHistoryMessageV1 {
  return { id, role, content, reasoning: null, timestampUtc: at, finishReason: role === 'assistant' ? 'stop' : null, toolName: null, toolSteps: [], attachments: [], ...extra };
}

function conversation(id: string, title: string, messages: NanoCloudHistoryMessageV1[], startedAt: number): LabCloudConversation {
  const last = messages.at(-1);
  return {
    record: {
      id,
      title,
      preview: last ? last.content.slice(0, 80) : null,
      source: 'webui',
      messageCount: messages.length,
      startedAtUtc: seededIso(startedAt),
      lastActiveAtUtc: last?.timestampUtc ?? seededIso(startedAt),
      endedAtUtc: null,
      endReason: null,
      pinned: false,
      agentId: 0,
      parentSessionId: null,
      groupChatId: null,
    },
    messages,
  };
}

/** Each workspace's own synthetic conversations: equal ids never cross places. */
function seed(workspaceId: string): LabCloudPlace {
  const conversations = new Map<string, LabCloudConversation>();
  const add = (item: LabCloudConversation): void => void conversations.set(item.record.id, item);
  if (workspaceId === 'ws_synthetic01') {
    add(conversation('cs-porto-01', 'Synthetic: trip ideas for Porto', [
      message('user', 'Synthetic question: what should I see in Porto in two days?', seededIso(-2 * HOUR), 11),
      message('assistant', 'Synthetic answer: walk the Ribeira, cross the Dom Luís I bridge and visit a port cellar.', seededIso(-2 * HOUR + MINUTE), 12, {
        toolSteps: [{ id: 'step-1', name: 'web_search', label: 'Synthetic search', result: 'Synthetic result', failed: false }],
      }),
    ], -2 * HOUR));
    add(conversation('cs-meals-02', 'Synthetic: weekly meal plan', [
      message('user', 'Synthetic request: plan five dinners.', seededIso(-DAY), 21),
      message('assistant', 'Synthetic plan: soup, pasta, curry, salad and tacos.', seededIso(-DAY + MINUTE), 22),
      message('user', 'Synthetic follow-up: make Friday vegetarian.', seededIso(-DAY + 2 * MINUTE), 23),
      message('assistant', 'Synthetic update: Friday is now vegetable tacos.', seededIso(-DAY + 3 * MINUTE), 24),
    ], -DAY));
  } else {
    add(conversation('cs-retro-01', 'Synthetic: team retro notes', [
      message('user', 'Synthetic request: summarize our retro.', seededIso(-3 * HOUR), 31),
      message('assistant', 'Synthetic summary: keep pairing, shorten stand-ups.', seededIso(-3 * HOUR + MINUTE), 32),
    ], -3 * HOUR));
  }
  return { conversations, turns: new Map(), answered: new Map() };
}

export function createLabNanoCloud(
  scenario: LabCloudScenario,
  account: LabNanoAccount,
  bus: LabEventBus,
  clock: LabClock,
  safeMode: boolean,
  cloudOptions: LabNanoCloudOptions = {},
): LabNanoCloud {
  const places = new Map<string, LabCloudPlace>();
  const streams = new Map<string, LabCloudStream>();
  const readers = new Map<string, LabCloudReader>();
  const calls: string[] = [];
  const gates = new Map<string, (() => void)[]>();
  const held = new Set<string>();
  let serial = 0;
  let turnSerial = 0;
  let messageSerial = 1000;
  let cloudEpoch = 0;
  let stampSerial = 0;
  let activeStampKey: string | undefined;
  let activeStamp: string | undefined;

  const nextHex = (): string => {
    turnSerial += 1;
    return turnSerial.toString(16).padStart(32, '0');
  };

  const pages = cloudOptions.schedules === 'catalog';
  const { assistants, sections } = cloudOptions;
  const sectionGrants = sections === 'admin' || sections === 'revoked'
    ? Object.values(SECTION)
    : sections === 'member' ? [SECTION.knowledge, SECTION.forms, SECTION.people, SECTION.usage] : [];
  const creation = !!assistants && assistants !== 'department';
  const department = !!assistants && assistants !== 'new';

  function accountCustodyKey(): string | undefined {
    if (safeMode || scenario === 'none') return undefined;
    const status = account.status();
    const workspaceId = status.selectedWorkspaceId;
    const profileId = workspaceId === null ? undefined : PROFILES[workspaceId];
    if (status.state !== 'signed-in' || workspaceId === null || profileId === undefined || status.entitlements?.features.cloud !== true) return undefined;
    return JSON.stringify([account.generation(), workspaceId, profileId]);
  }

  let lastAccountKey: string | undefined = accountCustodyKey();

  function syncAccountCustody(): string | undefined {
    const key = accountCustodyKey();
    if (key !== lastAccountKey) {
      lastAccountKey = key;
      cloudEpoch += 1;
    }
    return key;
  }

  function familiesV2(): readonly CloudFamilyV2[] {
    return [
      { id: 'conversations', version: 1 },
      ...(cloudOptions.rich === false ? [] : [{ id: 'conversations', version: 2 } as const]),
      ...(cloudOptions.cases || sections ? [{ id: 'business', version: 1 } as const] : []),
      ...sectionGrants,
      ...(creation ? [ASSISTANT_GRANTS_V1.new] : []),
      ...(department ? [ASSISTANT_GRANTS_V1.department] : []),
      ...(caseScenario(cloudOptions.cases) ? [{ id: 'business', version: 2 } as const] : []),
      ...(caseScenario(cloudOptions.cases) && cloudOptions.bookmarks !== false ? [{ id: 'businessbookmark', version: 1 } as const] : []),
      ...(caseScenario(cloudOptions.cases) && (cloudOptions.workCases ?? cloudOptions.cases === 'work') ? [{ id: 'businesswork', version: 1 } as const] : []),
      ...(cloudOptions.schedules ? [{ id: 'automation', version: 1 } as const] : []),
      ...(cloudOptions.schedules === 'graphs' || pages ? [{ id: 'automation', version: 2 } as const] : []),
      ...(pages || graphs?.declared() ? [{ id: 'workcatalog', version: 1 } as const] : []),
      ...(pages ? [{ id: 'skills', version: 1 } as const] : []),
      // Declared only while the synthetic owner admits this person (`revokeMembership` ends it).
      ...(graphs?.declared() ? [LAB_GRAPHS_FAMILY, { id: 'graphpage', version: 1 } as const] : []),
    ];
  }

  function custodyStampFor(families: readonly CloudFamilyV2[]): string | undefined {
    const acctKey = syncAccountCustody();
    if (acctKey === undefined) {
      activeStampKey = undefined;
      activeStamp = undefined;
      return undefined;
    }
    const famKey = families.map((pair) => `${pair.id}:${pair.version}`).sort().join(',');
    const fullKey = `${cloudEpoch}|${acctKey}|${famKey}`;
    if (fullKey !== activeStampKey || activeStamp === undefined) {
      activeStampKey = fullKey;
      stampSerial += 1;
      activeStamp = `labCld${stampSerial.toString(36).padStart(16, '0')}`;
    }
    return activeStamp;
  }

  /** The context the host would report now (the host reads the server's context once it is allowed to). */
  function context(): CloudLocationContextV1 | null {
    const stamp = custodyStampFor(familiesV2());
    if (stamp === undefined) return null;
    const status = account.status();
    const workspaceId = status.selectedWorkspaceId;
    const profileId = workspaceId === null ? undefined : PROFILES[workspaceId];
    if (workspaceId === null || profileId === undefined) return null;
    return {
      location: { kind: 'cloud', accountId: LAB_CLOUD_ACCOUNT_ID, workspaceId, profileId },
      accountGeneration: account.generation(),
      families: [{ id: 'conversations', version: 1 }],
      custodyStamp: stamp,
    };
  }

  function contextV2(): CloudLocationContextV2 | null {
    const families = familiesV2();
    const stamp = custodyStampFor(families);
    if (stamp === undefined) return null;
    const status = account.status();
    const workspaceId = status.selectedWorkspaceId;
    const profileId = workspaceId === null ? undefined : PROFILES[workspaceId];
    if (workspaceId === null || profileId === undefined) return null;
    return {
      location: { kind: 'cloud', accountId: LAB_CLOUD_ACCOUNT_ID, workspaceId, profileId },
      accountGeneration: account.generation(),
      families,
      custodyStamp: stamp,
    };
  }

  function currentFence(): HostFenceV1 | undefined {
    const current = context();
    return current === null
      ? undefined
      : { location: workLocationKeyV1(current.location), accountGeneration: current.accountGeneration, custodyStamp: current.custodyStamp };
  }

  function place(key: string, workspaceId: string): LabCloudPlace {
    let found = places.get(key);
    if (found === undefined) {
      found = seed(workspaceId);
      places.set(key, found);
    }
    return found;
  }

  /** The host's order after decoding: safe mode, then the fence (including custodyStamp). */
  function admitFence(request: { fence: { location: string; accountGeneration: number | null; custodyStamp?: string | null } }): { fence: HostFenceV1; place: LabCloudPlace } {
    if (safeMode) throw refusal('safe-mode');
    const current = context();
    const fence = currentFence();
    if (
      current === null
      || fence === undefined
      || request.fence.location !== fence.location
      || request.fence.accountGeneration !== fence.accountGeneration
      || !isCustodyStamp(request.fence.custodyStamp)
      || request.fence.custodyStamp !== fence.custodyStamp
    ) {
      throw refusal('stale-fence');
    }
    return { fence, place: place(fence.location, current.location.workspaceId) };
  }

  /** Decodes the request, then applies the host's order: safe mode, the fence, then the request's own rules. */
  function admit<T extends { fence: { location: string; accountGeneration: number | null; custodyStamp?: string | null } }>(args: LabArgs, command: keyof typeof SCHEMAS): { request: T; fence: HostFenceV1; place: LabCloudPlace } {
    const request = decodeRequest<T>(args, command);
    return { request, ...admitFence(request) };
  }

  const answer = <T extends object>(fence: HostFenceV1, rest: T, protocol: 1 | 2 = 1) => ({ protocol, fence, ...rest });

  const turnState = (turn: LabCloudTurn): NanoCloudTurnStateV1 => ({
    turnId: turn.turnId,
    sessionId: turn.sessionId,
    startedAtUtc: turn.startedAtUtc,
    completedAtUtc: turn.completedAtUtc,
    outcome: turn.outcome,
  });

  // ---- streams ---------------------------------------------------------------

  function emit(stream: LabCloudStream, frame: NanoCloudStreamEventV1['frame']): void {
    const payload: NanoCloudStreamEventV1 = { protocol: 1, fence: stream.fence, streamId: stream.streamId, turnId: stream.turnId, frame };
    bus.emit(NANO_CLOUD_EVENT_V1, payload);
  }

  function end(stream: LabCloudStream, reason: NanoCloudStreamEndV1): void {
    if (!stream.open) return;
    stream.open = false;
    streams.delete(stream.streamId);
    emit(stream, { type: 'end', end: reason, cursor: stream.cursor });
  }

  /** The host cuts every reader whose location or generation ended before it delivers anything more. */
  function revokeStale(): void {
    const fence = currentFence();
    for (const stream of [...streams.values()]) {
      if (fence === undefined || !sameFence(stream.fence, fence)) {
        end(stream, { reason: 'revoked' });
      }
    }
    for (const reader of [...readers.values()]) {
      if (fence === undefined || !sameFence(reader.fence, fence)) leave(reader, { reason: 'revoked' });
    }
  }

  // ---- v2 readers -------------------------------------------------------------------

  /** A reader registered before its `streaming` answer exists; it delivers nothing by itself. */
  function openReader(fence: HostFenceV1, turn: LabCloudTurn, after: number): LabCloudReader {
    serial += 1;
    const reader: LabCloudReader = { streamId: `str_lab_${serial}`, turn, fence, placeKey: fence.location, cursor: after, waiting: undefined };
    readers.set(reader.streamId, reader);
    return reader;
  }

  /** Answers the outstanding read of `reader` with its next frame, if the runtime has one. */
  function pump(reader: LabCloudReader): void {
    const answerRead = reader.waiting;
    if (answerRead === undefined) return;
    const event = reader.turn.journal.find((item) => item.seq > reader.cursor);
    if (event !== undefined) {
      reader.waiting = undefined;
      reader.cursor = event.seq;
      answerRead({ type: 'event', event });
    } else if (reader.turn.outcome !== null) {
      leave(reader, { reason: reader.turn.outcome === 'error' ? 'failed' : 'complete' });
    }
  }

  /** The reader leaves the host exactly once; an outstanding read answers `end`, an idle reader goes without a frame. */
  function leave(reader: LabCloudReader, end: NanoCloudStreamEndV1): void {
    if (readers.get(reader.streamId) !== reader) return;
    readers.delete(reader.streamId);
    const answerRead = reader.waiting;
    reader.waiting = undefined;
    answerRead?.({ type: 'end', end, cursor: reader.cursor });
  }

  function deliver(stream: LabCloudStream, turn: LabCloudTurn): void {
    revokeStale();
    if (!stream.open) return;
    for (const event of turn.journal) {
      if (event.seq <= stream.cursor) continue;
      stream.cursor = event.seq;
      emit(stream, { type: 'event', event });
    }
    if (turn.outcome !== null) {
      end(stream, { reason: turn.outcome === 'error' ? 'failed' : 'complete' });
    }
  }

  function openStream(fence: HostFenceV1, turn: LabCloudTurn, after: number): LabCloudStream {
    serial += 1;
    const stream: LabCloudStream = { streamId: `str_lab_${serial}`, turnId: turn.turnId, fence, placeKey: fence.location, cursor: after, open: true };
    streams.set(stream.streamId, stream);
    // The first frames follow the answer, as the host pumps a stream after it answered `streaming`.
    clock.after(0, () => deliver(stream, turn));
    return stream;
  }

  function append(placeKey: string, turn: LabCloudTurn, event: NanoCloudMessageV1 | 'complete'): void {
    const seq = turn.journal.length + 1;
    turn.journal.push(event === 'complete' ? { seq, name: 'complete' } : { seq, name: 'message', message: event });
    for (const stream of streams.values()) {
      if (stream.turnId === turn.turnId && stream.placeKey === placeKey) deliver(stream, turn);
    }
    for (const reader of [...readers.values()]) {
      if (reader.turn === turn && reader.placeKey === placeKey) pump(reader);
    }
  }

  // ---- the synthetic runtime ---------------------------------------------------

  function record(target: LabCloudPlace, sessionId: string): LabCloudConversation {
    let found = target.conversations.get(sessionId);
    if (found === undefined) {
      found = conversation(sessionId, '', [], 0);
      found.record.title = null;
      found.record.startedAtUtc = clock.iso();
      found.record.lastActiveAtUtc = clock.iso();
      // The newest conversation is listed first.
      const rest = [...target.conversations.entries()];
      target.conversations.clear();
      target.conversations.set(sessionId, found);
      for (const [key, value] of rest) target.conversations.set(key, value);
    }
    return found;
  }

  function writeMessage(target: LabCloudPlace, sessionId: string, value: NanoCloudHistoryMessageV1): void {
    const item = record(target, sessionId);
    item.messages.push(value);
    item.record.messageCount = item.messages.length;
    item.record.lastActiveAtUtc = value.timestampUtc;
    item.record.preview = value.content.slice(0, 80);
    if (item.record.title === null && value.role === 'user') item.record.title = value.content.slice(0, 48);
  }

  function finish(placeKey: string, target: LabCloudPlace, turn: LabCloudTurn, outcome: NonNullable<NanoCloudTurnStateV1['outcome']>, write: boolean): void {
    turn.cancel?.();
    turn.cancel = undefined;
    turn.outcome = outcome;
    turn.completedAtUtc = clock.iso();
    if (write && turn.sessionId !== null && outcome !== 'error') {
      messageSerial += 1;
      writeMessage(target, turn.sessionId, message('assistant', turn.reply, clock.iso(), messageSerial, { finishReason: outcome === 'stopped' ? 'stopped' : 'stop' }));
    }
    target.answered.set(turn.clientKey, turn.sessionId);
  }

  /** `revoked` and `dropped`: what becomes of the connection of a reply halfway through it. */
  function midway(placeKey: string, turn: LabCloudTurn): void {
    if (scenario === 'revoked') {
      // The host's check after the unexpected end: the device is revoked, so the account expires and
      // the outstanding reads of its custody answer `revoked` at once.
      account.expire();
      revokeStale();
    } else if (scenario === 'dropped') {
      // The check could not reach the server: the end stays `interrupted`; nothing else changes.
      for (const reader of [...readers.values()]) if (reader.turn === turn && reader.placeKey === placeKey) leave(reader, { reason: 'interrupted' });
      for (const stream of [...streams.values()]) if (stream.turnId === turn.turnId && stream.placeKey === placeKey) end(stream, { reason: 'interrupted' });
    }
  }

  /** Continues a turn that waited for a decision. */
  const resume = new WeakMap<LabCloudTurn, () => void>();

  /** The scripted steps of one turn; each runs after the previous one. */
  function run(placeKey: string, target: LabCloudPlace, turn: LabCloudTurn): void {
    const pace = turn.message.toLowerCase().includes('long') ? LONG_STEP_MS : LAB_CLOUD_STEP_MS;
    const chunks = turn.message.toLowerCase().includes('long')
      ? Array.from({ length: 16 }, (_, index) => `Synthetic part ${index + 1}. `)
      : ['This is ', 'a synthetic ', 'Nano Cloud reply.'];
    const needsApproval = turn.message.toLowerCase().includes(LAB_CLOUD_APPROVAL_TRIGGER);
    const steps: (() => boolean)[] = [() => (append(placeKey, turn, { type: 'progress', sessionId: turn.sessionId }), true)];
    if (needsApproval) {
      steps.push(() => {
        append(placeKey, turn, { type: 'step', sessionId: turn.sessionId, step: { id: 'step-run', tool: 'terminal', label: 'Synthetic command', emoji: null, status: 'running' } });
        turn.pendingApproval = `apr-${turn.turnId.slice(-6)}`;
        append(placeKey, turn, {
          type: 'approval',
          sessionId: turn.sessionId,
          approval: { requestId: turn.pendingApproval, kind: 'command', command: RUN_COMMAND, description: 'Synthetic command of the Lab runtime.', timeoutSeconds: null, expiresAtUtc: null, outcome: null },
        });
        // Waits for the decision (`nano_cloud_approval_v1`).
        return false;
      });
    }
    chunks.forEach((chunk, index) =>
      steps.push(() => {
        // Halfway through: the connection of the reply is cut before its second part.
        if (index === 1) midway(placeKey, turn);
        turn.reply += chunk;
        append(placeKey, turn, { type: 'text', sessionId: turn.sessionId, text: chunk });
        return true;
      }),
    );
    steps.push(() => {
      append(placeKey, turn, { type: 'final', sessionId: turn.sessionId, text: turn.reply, answerText: turn.reply, attachments: [] });
      finish(placeKey, target, turn, 'completed', true);
      append(placeKey, turn, 'complete');
      return false;
    });
    let index = 0;
    const next = (): void => {
      turn.cancel = clock.after(pace, () => {
        turn.cancel = undefined;
        const step = steps[index];
        index += 1;
        if (step !== undefined && step()) next();
      });
    };
    resume.set(turn, next);
    next();
  }

  // ---- gates and the call log ------------------------------------------------------

  async function gate(command: string): Promise<void> {
    calls.push(command);
    if (!held.has(command)) return;
    await new Promise<void>((resolve) => {
      const waiting = gates.get(command) ?? [];
      waiting.push(resolve);
      gates.set(command, waiting);
    });
  }

  /** What a `streaming` answer names: a v1 stream that emits, or a v2 reader that is read. */
  type Open = (fence: HostFenceV1, turn: LabCloudTurn, after: number) => { readonly streamId: string };

  /**
   * One send. The rich family's Lab host hands on a send with files
   * (`attachments` go on the user message, `written` learns its id); every
   * other send has none.
   */
  async function send(command: string, args: LabArgs, open: Open, protocol: 1 | 2, attachments: readonly NanoCloudAttachmentV1[] = [], written?: (messageId: number) => void) {
    await gate(command);
    const { request, fence, place: target } = admit<{ fence: HostFenceV1; clientMessageId: string; sessionId?: string | null; message: string; model?: NanoModeIdV1 | null }>(args, 'send');
    const sessionId = request.sessionId ?? null;
    if (!isNanoCloudClientMessageId(request.clientMessageId) || (sessionId !== null && !isNanoCloudSessionId(sessionId))
      || (isNanoCloudBlank(request.message) && attachments.length === 0)) throw refusal('invalid');
    if (sessionId !== null && !target.conversations.has(sessionId)) throw refusal('not-found');
    const mode = account.status().entitlements?.modes.find((item) => item.id === (request.model ?? 'auto'));
    if (mode === undefined || !mode.available) throw refusal(mode?.lockedReason === 'credits' ? 'credits-exhausted' : 'mode-locked');
    const clientKey = JSON.stringify([request.clientMessageId, sessionId, request.model ?? null, request.message]);
    const known = [...target.turns.values()].find((turn) => turn.clientKey === clientKey);
    if (known !== undefined) {
      // The same send again: the same turn, streamed from the start.
      const stream = open(fence, known, 0);
      return answer(fence, { outcome: 'streaming', streamId: stream.streamId, turnId: known.turnId, sessionId: known.sessionId }, protocol);
    }
    if (target.answered.has(clientKey)) return answer(fence, { outcome: 'answered', sessionId: target.answered.get(clientKey) ?? null }, protocol);
    if (scenario === 'busy' || (sessionId !== null && [...target.turns.values()].some((turn) => turn.sessionId === sessionId && turn.outcome === null))) {
      return answer(fence, { outcome: 'busy' }, protocol);
    }
    serial += 1;
    const turn: LabCloudTurn = {
      turnId: nextHex(),
      sessionId: sessionId ?? `cs-lab-${serial}`,
      startedAtUtc: clock.iso(),
      completedAtUtc: null,
      outcome: null,
      journal: [],
      clientKey,
      message: request.message,
      reply: '',
    };
    target.turns.set(turn.turnId, turn);
    messageSerial += 1;
    writeMessage(target, turn.sessionId!, message('user', request.message, clock.iso(), messageSerial, attachments.length === 0 ? {} : { attachments: [...attachments] }));
    written?.(messageSerial);
    run(fence.location, target, turn);
    if (scenario === 'interrupted') return answer(fence, { outcome: 'interrupted' }, protocol);
    const stream = open(fence, turn, 0);
    return answer(fence, { outcome: 'streaming', streamId: stream.streamId, turnId: turn.turnId, sessionId: turn.sessionId }, protocol);
  }

  async function turnEvents(command: string, args: LabArgs, open: Open, protocol: 1 | 2) {
    await gate(command);
    const { request, fence, place: target } = admit<{ fence: HostFenceV1; turnId: string; after: number }>(args, 'turnEvents');
    if (!isNanoCloudTurnId(request.turnId) || !Number.isSafeInteger(request.after)) throw refusal('invalid');
    const turn = target.turns.get(request.turnId);
    if (scenario === 'lost' && turn !== undefined) {
      // A server restart: the turn and its unwritten answer are gone.
      turn.cancel?.();
      target.turns.delete(turn.turnId);
      return answer(fence, { outcome: 'turn-lost' }, protocol);
    }
    if (turn === undefined) return answer(fence, { outcome: 'turn-lost' }, protocol);
    const stream = open(fence, turn, request.after);
    return answer(fence, { outcome: 'streaming', streamId: stream.streamId, turnId: turn.turnId, sessionId: turn.sessionId }, protocol);
  }

  /** A v2 read or close names a stream id; a blank one is refused before the fence, as the host does. */
  function streamRequest(args: LabArgs, command: 'readStream' | 'closeStream'): { request: { fence: HostFenceV1; streamId: string }; fence: HostFenceV1 } {
    const request = decodeRequest<{ fence: HostFenceV1; streamId: string }>(args, command);
    if (isNanoCloudBlank(request.streamId)) throw refusal('invalid');
    return { request, fence: admitFence(request).fence };
  }

  // Cloud pipelines: the same gate, call log and location admission as every command of this host.
  const graphsScenario = cloudOptions.graphs !== undefined ? cloudOptions.graphs
    : typeof window === 'undefined' ? null : graphsScenarioFromSearch(window.location.search);
  const graphs = graphsScenario === null ? undefined
    : createLabCloudGraphs(graphsScenario, { clock, gate, admit: (request) => admitFence(request).fence });

  const C = NANO_CLOUD_COMMANDS_V1;
  const V2 = NANO_CLOUD_COMMANDS_V2;
  const card: NanoCloudCaseCardV1 = {
    id: '38b42879-2892-4ce5-b705-d38fb15c3e46',
    title: 'Synthetic reconciliation',
    version: 3, revision: 1, state: 'review', updatedAtUtc: clock.iso(),
    canDecide: true, independent: false,
    responsibility: 'owner',
    question: 'Approve this draft?',
  };
  const atUtc = card.updatedAtUtc;
  const caseDetail: NanoCloudCaseDetailV1 = {
    card,
    history: [{ action: 'created', version: 1, revision: 1, atUtc }, { action: 'draft-ready', version: 3, revision: 1, atUtc }],
    files: [{ id: 'fbca0194-c3ca-462e-a468-ac693ba1829a', kind: 'result', name: 'Reconciliation.csv', revision: 1, sha256: 'a'.repeat(64), atUtc }],
    summary: { billed: '125.00', verifiedBilled: '100.00', expected: '98.50', difference: '1.50', unresolved: 1, currency: 'RUB' },
    question: 'Approve this draft?', receiptId: null,
  };
  const jobs: NanoCloudScheduleV1[] = [{
    id: 'runtime', name: 'Synthetic digest', enabled: false, state: 'paused', scheduleKind: 'cron',
    intervalMinutes: null, cronExpression: '0 9 * * *', runAt: null, nextRunAt: null, lastRunAt: null,
  }];
  const graphSchedules = [{
    source: 'graph', id: 'bf0bb3ce-c528-4c40-8674-b295e62e9fba', draftId: 'cc5296d2-0cc0-4d95-a392-4c097253a5fa',
    draftRevision: 7, name: 'Synthetic digest', enabled: true, state: 'scheduled', scheduleKind: 'interval',
    intervalMinutes: 30, runAt: null, nextRunAt: '2026-12-17T16:30:00Z', lastRunAt: '2026-12-17T16:00:00Z', timeZone: 'UTC',
  }] as const;
  const handlers: LabHandlers = {
    ...(caseScenario(cloudOptions.cases) ? caseLab(cloudOptions.cases, card, gate, admitFence, cloudOptions.bookmarks !== false, cloudOptions.workCases ?? cloudOptions.cases === 'work') : {}),
    ...(graphs?.handlers ?? {}),
    [NANO_CLOUD_OPEN_CATALOG_V1]: async (args) => {
      await gate(NANO_CLOUD_OPEN_CATALOG_V1);
      const { fence, request } = admit<{ fence: HostFenceV1; destination: string }>(args, 'catalogPage');
      const allowed = request.destination === 'graphs' ? pages || graphs?.declared() === true : pages;
      if (!allowed) throw refusal('feature-unavailable');
      return answer(fence, {});
    },
    [catalog.skills]: async (args) => {
      await gate(catalog.skills);
      const { fence, request } = admit<{ fence: HostFenceV1; agentId: number }>(args, 'catalogSkill');
      if (!pages || request.agentId !== 0) throw refusal('feature-unavailable');
      return answer(fence, { items: [{ name: 'Table summary', description: 'Compare totals', category: 'Tables' }] });
    },
    [catalog.tasks]: async (args) => {
      await gate(catalog.tasks);
      const { fence } = admit(args, 'catalog');
      if (!cloudOptions.schedules) throw refusal('feature-unavailable');
      return answer(fence, { items: pages ? [{
        id: 1, title: 'Synthetic report', state: 'Running', assignedAgentName: 'Editor',
        createdAtUtc: '2026-12-17T08:00:00Z', completedAtUtc: null,
      }] : [] });
    },
    [catalog.schedules]: async (args) => {
      await gate(catalog.schedules);
      const { fence } = admit(args, 'catalog');
      if (!cloudOptions.schedules) throw refusal('feature-unavailable');
      return answer(fence, { items: jobs });
    },
    [NANO_CLOUD_SCHEDULES_V2]: async (args) => {
      await gate(NANO_CLOUD_SCHEDULES_V2);
      const { fence } = admit(args, 'catalog');
      if (cloudOptions.schedules !== 'graphs' && !pages) throw refusal('feature-unavailable');
      return {
        protocol: 2, fence, items: jobs, graphSchedules,
      } satisfies NanoCloudSchedulesAnswerV2;
    },
    [NANO_CLOUD_SCHEDULES_V3]: async (args) => {
      await gate(NANO_CLOUD_SCHEDULES_V3);
      const { fence } = admit(args, 'catalog');
      if (!pages) throw refusal('feature-unavailable');
      return {
        protocol: 3, fence, graphSchedules,
        items: jobs.map((job) => ({ ...job, lastRunAt: '2026-12-17T14:00:00Z', lastRunFailed: true })),
      } satisfies NanoCloudSchedulesAnswerV3;
    },
    [B.cases]: async (args) => {
      await gate(B.cases);
      const { fence } = admit(args, 'cases');
      if (!cloudOptions.cases) throw refusal('feature-unavailable');
      return answer(fence, { cases: [card] });
    },
    [B.detail]: async (args) => {
      await gate(B.detail);
      const { fence, request } = admit<NanoCloudCaseRequestV1>(args, 'detail');
      if (!cloudOptions.cases || request.id !== card.id || cloudOptions.cases === 'missing') throw refusal('not-found');
      if (cloudOptions.cases === 'conflict') throw refusal('invalid');
      return answer(fence, { detail: caseDetail });
    },
    [B.openTarget]: async (args) => {
      await gate(B.openTarget);
      const { fence, request } = admit<NanoCloudTargetRequestV1>(args, 'target');
      const allowWork = caseScenario(cloudOptions.cases) && (cloudOptions.workCases ?? cloudOptions.cases === 'work');
      const validBusiness = allowWork ? NANO_CLOUD_CASE_ID.test(request.id) : request.id === card.id;
      if (request.kind === 'business' ? (cloudOptions.cases !== 'ready' && !caseScenario(cloudOptions.cases)) || !validBusiness : !NANO_CLOUD_TRANSFER_ID.test(request.id)) {
        throw refusal('not-found');
      }
      // No browser, credentials or navigation in the Lab.
      return answer(fence, {});
    },
    [NANO_CLOUD_OPEN_BUSINESS_SECTION_V1]: async (args) => {
      await gate(NANO_CLOUD_OPEN_BUSINESS_SECTION_V1);
      const { fence, request } = admit<NanoCloudBusinessSectionRequestV1>(args, 'section');
      if (!sectionGrants.some((grant) => grant.id === SECTION[request.destination].id)
        || (sections === 'revoked' && (request.destination === 'audit' || request.destination === 'devices'))) {
        throw refusal('feature-unavailable');
      }
      return answer(fence, {});
    },
    [NANO_CLOUD_OPEN_ASSISTANT_V1]: async (args) => {
      await gate(NANO_CLOUD_OPEN_ASSISTANT_V1);
      const { fence, request } = admit<NanoCloudAssistantRequestV1>(args, 'assistant');
      if (request.destination === 'new' ? !creation || assistants === 'revoked' : !department) {
        throw refusal('feature-unavailable');
      }
      return answer(fence, {});
    },
    [NANO_CLOUD_CONTEXT_COMMAND_V2]: async () => {
      await gate(NANO_CLOUD_CONTEXT_COMMAND_V2);
      return { protocol: NANO_CLOUD_CONTEXT_PROTOCOL_V3, context: contextV2() };
    },
    [C.context]: async () => {
      await gate(C.context);
      return { protocol: NANO_CLOUD_CONTEXT_PROTOCOL_V3, context: context() };
    },
    [C.conversations]: async (args) => {
      await gate(C.conversations);
      const { fence, place: target } = admit(args, 'conversations');
      const conversations = [...target.conversations.values()].map((item) => ({ ...item.record }));
      return answer(fence, { conversations });
    },
    [C.history]: async (args) => {
      await gate(C.history);
      const { request, fence, place: target } = admit<{ fence: HostFenceV1; sessionId: string; offset?: number | null; limit?: number | null }>(args, 'history');
      const { sessionId } = request;
      const offset = request.offset ?? undefined;
      const limit = request.limit ?? undefined;
      if (!isNanoCloudSessionId(sessionId) || (limit !== undefined && (limit < 1 || limit > NANO_CLOUD_HISTORY_PAGE_MAX)) || (offset !== undefined && offset > 2_147_483_647)) throw refusal('invalid');
      const item = target.conversations.get(sessionId);
      if (item === undefined) throw refusal('not-found');
      const size = limit ?? 50;
      const start = offset ?? Math.max(0, item.messages.length - size);
      const messages = item.messages.slice(start, start + size);
      return answer(fence, { page: { sessionId, messages, offset: start, hasOlder: start > 0 } });
    },
    [C.send]: (args) => send(C.send, args, openStream, 1),
    [C.turnEvents]: (args) => turnEvents(C.turnEvents, args, openStream, 1),
    [C.turns]: async (args) => {
      await gate(C.turns);
      const { fence, place: target } = admit(args, 'turns');
      const turns = [...target.turns.values()].sort((left, right) => Number(left.outcome !== null) - Number(right.outcome !== null)).map(turnState);
      return answer(fence, { turns });
    },
    [C.stop]: async (args) => {
      await gate(C.stop);
      const { request, fence, place: target } = admit<{ fence: HostFenceV1; turnId: string }>(args, 'stop');
      if (!isNanoCloudTurnId(request.turnId)) throw refusal('invalid');
      const turn = target.turns.get(request.turnId);
      if (turn === undefined) throw refusal('turn-not-found');
      if (turn.outcome === null) {
        turn.pendingApproval = undefined;
        append(fence.location, turn, { type: 'stopped', sessionId: turn.sessionId });
        finish(fence.location, target, turn, 'stopped', turn.reply !== '');
        append(fence.location, turn, 'complete');
      }
      return answer(fence, { turn: turnState(turn) });
    },
    [C.approval]: async (args) => {
      await gate(C.approval);
      const { request, fence, place: target } = admit<{ fence: HostFenceV1; turnId: string; requestId: string; choice: 'once' | 'deny' }>(args, 'approval');
      if (!isNanoCloudTurnId(request.turnId) || isNanoCloudBlank(request.requestId)) throw refusal('invalid');
      const turn = target.turns.get(request.turnId);
      if (turn === undefined) throw refusal('turn-not-found');
      if (turn.outcome !== null) throw refusal('turn-not-running');
      if (turn.pendingApproval !== request.requestId) throw refusal('approval-not-pending');
      turn.pendingApproval = undefined;
      const approved = request.choice === 'once';
      append(fence.location, turn, {
        type: 'approval',
        sessionId: turn.sessionId,
        approval: { requestId: request.requestId, kind: 'command', command: RUN_COMMAND, description: null, timeoutSeconds: null, expiresAtUtc: null, outcome: approved ? 'approved' : 'denied' },
      });
      append(fence.location, turn, { type: 'step', sessionId: turn.sessionId, step: { id: 'step-run', tool: 'terminal', label: 'Synthetic command', emoji: null, status: 'completed' } });
      if (!approved) turn.reply = 'The synthetic command was not run. ';
      resume.get(turn)?.();
      return answer(fence, { turn: turnState(turn) });
    },
    [C.closeStream]: async (args) => {
      await gate(C.closeStream);
      const { request, fence } = admit<{ fence: HostFenceV1; streamId: string }>(args, 'closeStream');
      const stream = streams.get(request.streamId);
      if (stream === undefined || !sameFence(stream.fence, fence)) return answer(fence, { closed: false });
      // Host-local: the reader goes, the synthetic server turn keeps running.
      end(stream, { reason: 'closed' });
      return answer(fence, { closed: true });
    },
    [V2.send]: (args) => send(V2.send, args, openReader, NANO_CLOUD_STREAM_PROTOCOL),
    [V2.turnEvents]: (args) => turnEvents(V2.turnEvents, args, openReader, NANO_CLOUD_STREAM_PROTOCOL),
    [V2.readStream]: async (args) => {
      await gate(V2.readStream);
      const { request, fence } = streamRequest(args, 'readStream');
      const base = { protocol: NANO_CLOUD_STREAM_PROTOCOL, fence, streamId: request.streamId };
      const reader = readers.get(request.streamId);
      if (reader === undefined || !sameFence(reader.fence, fence)) return { ...base, outcome: 'not-open' as const };
      // One outstanding read per stream: a protocol invariant, not a queue.
      if (reader.waiting !== undefined) throw refusal('read-pending');
      const frame = await new Promise<NanoCloudStreamFrameV1>((resolve) => {
        reader.waiting = resolve;
        pump(reader);
      });
      return { ...base, outcome: 'frame' as const, turnId: reader.turn.turnId, frame };
    },
    [V2.closeStream]: async (args) => {
      await gate(V2.closeStream);
      const { request, fence } = streamRequest(args, 'closeStream');
      const reader = readers.get(request.streamId);
      if (reader === undefined || !sameFence(reader.fence, fence)) return answer(fence, { closed: false }, NANO_CLOUD_STREAM_PROTOCOL);
      // Host-local: the reader goes, the synthetic server turn keeps running.
      leave(reader, { reason: 'closed' });
      return answer(fence, { closed: true }, NANO_CLOUD_STREAM_PROTOCOL);
    },
  };

  // Sign-out, expiry, a new sign-in and a workspace switch end the old location's readers.
  bus.on(NANO_ACCOUNT_EVENT_V1, () => {
    syncAccountCustody();
    revokeStale();
  });

  /** The place of `location`, seeded on first use while it is the current location. */
  function placeAt(location: string): LabCloudPlace | undefined {
    const known = places.get(location);
    if (known !== undefined) return known;
    const current = context();
    return current !== null && workLocationKeyV1(current.location) === location ? place(location, current.location.workspaceId) : undefined;
  }

  const richSessions = (): LabRichSessions => ({
    get(location, sessionId) {
      const item = placeAt(location)?.conversations.get(sessionId);
      return item === undefined ? undefined : { title: item.record.title, messages: item.messages };
    },
    all: (location) => [...(placeAt(location)?.conversations.entries() ?? [])].map(([id, item]) => [id, { title: item.record.title, messages: item.messages }] as const),
    remove: (location, sessionId) => placeAt(location)?.conversations.delete(sessionId) ?? false,
    create(location, sessionId, title, values) {
      const target = placeAt(location);
      if (target === undefined) return;
      const item = record(target, sessionId);
      item.record.title = title;
      for (const value of values) writeMessage(target, sessionId, value);
    },
    turn(location, turnId) {
      const turn = placeAt(location)?.turns.get(turnId);
      return turn === undefined ? undefined : { sessionId: turn.sessionId, running: turn.outcome === null };
    },
    busy: (location, sessionId) => [...(placeAt(location)?.turns.values() ?? [])].some((turn) => turn.sessionId === sessionId && turn.outcome === null),
    abandon(streamId) {
      // Host-local, as a close: the reader goes, the synthetic server turn keeps running.
      const reader = readers.get(streamId);
      if (reader !== undefined) leave(reader, { reason: 'closed' });
    },
    async send(request, attachments) {
      let messageId: number | null = null;
      const { fence, clientMessageId, sessionId, message: text, model } = request;
      const sent = await send('nano_cloud_send_rich_v1', { request: { fence, clientMessageId, sessionId, message: text, model } }, openReader, NANO_CLOUD_STREAM_PROTOCOL, attachments, (id) => {
        messageId = id;
      });
      const { protocol: _protocol, fence: _fence, ...outcome } = sent;
      return { answer: outcome, messageId };
    },
  });

  const instance: LabNanoCloud = {
    handlers,
    scenario,
    currentFence,
    contextV2,
    calls,
    hold: (command) => void held.add(command),
    release: (command) => {
      held.delete(command);
      const waiting = gates.get(command) ?? [];
      gates.delete(command);
      for (const resolve of waiting) resolve();
    },
    openStreams: () => streams.size + readers.size,
    richSessions,
  };
  currentLabNanoCloud = instance;
  return instance;
}
