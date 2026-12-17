/**
 * Server records of the cloud conversations family mapped onto the existing
 * conversation presentation (contracts/conversation-presentation-v1.ts).
 * The projection is ephemeral: cloud history stays server-owned and is
 * never stored or treated as a native workspace snapshot. The reference
 * mapping is the web's own (`HermesConversationPresentation.cs` with
 * `Home.Chat.cs` `MapRuntimeMessage` and `IsCustomerTranscriptMessage`):
 *
 * - `user` and `assistant` messages are the transcript; an assistant message
 *   that called tools (`finishReason: tool_calls`) is a note of the turn;
 * - `tool` and `system` messages are runtime records the web does not show
 *   either; any other role keeps the generic presentation, never a guess;
 * - reasoning is a collapsible thinking block, tool steps are generic tool
 *   rows (no plugin renderer), attachments are listed without a resource
 *   (opening and downloading are pending in v1).
 *
 * Pure: no Svelte state, transport or storage.
 */
import type { ConversationAttachment, ConversationIdentity, ConversationSnapshot } from '../../../../../contracts/conversation-presentation-v1';
import type { WorkspaceApproval } from '../../../../../contracts/workspace-v15';
import type { TimelineBlock } from '../../host-api/types';
import type {
  NanoCloudApprovalV1,
  NanoCloudAttachmentV1,
  NanoCloudHistoryMessageV1,
  NanoCloudStepV1,
} from '../../host-api/nanoCloudWire';
import type { ControlItem } from '../../shared/cloud-conversations/messageControls';
import type { CloudLiveSegment } from './cloudLiveReply';

/** Roles the web knows and keeps out of the transcript. */
const HIDDEN_ROLES = new Set(['tool', 'system']);

const id = (...parts: readonly (string | number)[]): string => JSON.stringify(parts);

function presentationOf(mimeType: string | null): ConversationAttachment['presentation'] {
  if (mimeType === null) return 'file';
  const type = mimeType.toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  return 'file';
}

function attachmentsOf(blockId: string, key: string, attachments: readonly NanoCloudAttachmentV1[], unavailable: string): ConversationAttachment[] {
  return attachments.map((attachment, index) => ({
    id: id('attachment', key, index),
    blockId,
    label: attachment.name ?? attachment.caption ?? attachment.type,
    ...(attachment.mimeType === null ? {} : { mediaType: attachment.mimeType }),
    presentation: presentationOf(attachment.mimeType),
    detail: unavailable,
    unavailable: true,
    openable: false,
    downloadable: false,
  }));
}

/** The stable key of a history message: its server id, else its position and content (as the web keys it). */
function messageKey(message: NanoCloudHistoryMessageV1, position: number): string {
  return message.id !== null ? `id:${message.id}` : `at:${position}:${message.timestampUtc ?? ''}:${message.role}:${message.content.length}`;
}

function renderable(message: NanoCloudHistoryMessageV1): boolean {
  return message.content.trim() !== '' || (message.reasoning ?? '').trim() !== '' || message.toolSteps.length > 0 || message.attachments.length > 0;
}

/**
 * The ids {@link historyBlocks} gives the history message at `position`: its
 * message block and its attachments in order. `undefined` for a message the
 * transcript does not show (the ids then name nothing on screen).
 */
export function historyMessageIds(message: NanoCloudHistoryMessageV1, position: number): { readonly block: string; readonly attachments: readonly string[] } | undefined {
  if (HIDDEN_ROLES.has(message.role.trim().toLowerCase()) || !renderable(message)) return undefined;
  const key = messageKey(message, position);
  return { block: id('message', key), attachments: message.attachments.map((_, index) => id('attachment', key, index)) };
}

export interface CloudCopy {
  /** Detail of an attachment that cannot be opened from Nano Desktop yet. */
  readonly attachmentUnavailable: string;
  /** Shown while the turn works and has no text yet. */
  readonly working: string;
  /** The turn failed (the server's own text is never shown). */
  readonly failed: string;
  /** The turn was stopped. */
  readonly stopped: string;
}

/** History pages (oldest first, `offset` of the first message) as blocks and attachments. */
export function historyBlocks(
  messages: readonly NanoCloudHistoryMessageV1[],
  offset: number,
  copy: CloudCopy,
): { blocks: TimelineBlock[]; attachments: ConversationAttachment[] } {
  const blocks: TimelineBlock[] = [];
  const attachments: ConversationAttachment[] = [];
  const seen = new Set<string>();
  messages.forEach((message, index) => {
    const role = message.role.trim().toLowerCase();
    if (HIDDEN_ROLES.has(role) || !renderable(message)) return;
    const key = messageKey(message, offset + index);
    // A page boundary may repeat a message; it is shown once.
    if (seen.has(key)) return;
    seen.add(key);
    const kind: TimelineBlock['kind'] = role === 'user' ? 'user' : role === 'assistant' ? (message.finishReason === 'tool_calls' ? 'thinking' : 'assistant') : 'unknown';
    const createdAt = message.timestampUtc ?? undefined;
    if ((message.reasoning ?? '').trim() !== '') {
      blocks.push({ id: id('reasoning', key), kind: 'thinking', text: message.reasoning ?? '', collapsible: true, status: 'complete', ...(createdAt ? { createdAt } : {}) });
    }
    const blockId = id('message', key);
    blocks.push({
      id: blockId,
      kind,
      text: message.content,
      status: 'complete',
      ...(createdAt ? { createdAt } : {}),
      ...(kind === 'unknown' ? { fallback: true, label: message.role } : {}),
    });
    message.toolSteps.forEach((step, stepIndex) => {
      blocks.push({
        id: id('tool', key, stepIndex),
        kind: 'tool',
        toolName: step.name,
        title: step.label ?? step.name,
        ...(step.label ? { safeSummary: step.label } : {}),
        ...(step.result !== null ? { text: step.result } : {}),
        collapsible: true,
        fallback: true,
        status: step.failed ? 'failed' : 'complete',
      });
    });
    attachments.push(...attachmentsOf(blockId, key, message.attachments, copy.attachmentUnavailable));
  });
  return { blocks, attachments };
}

/** A live tool step of a turn, as the latest event reported it. */
export interface CloudLiveStep {
  readonly key: string;
  readonly step: NanoCloudStepV1;
}

/** What a turn followed in this window shows on top of the history. */
export interface CloudLiveView {
  readonly turnId: string;
  /** The message this window sent, until the history has it. */
  readonly userText: string | null;
  readonly replies: readonly CloudLiveSegment[];
  readonly steps: readonly CloudLiveStep[];
  readonly attachments: readonly NanoCloudAttachmentV1[];
  /** The turn still runs as far as this window knows. */
  readonly running: boolean;
  readonly progress: boolean;
  readonly failed: boolean;
  readonly stopped: boolean;
  /** The turn may still run, but this window does not follow it: its reply was interrupted here. */
  readonly detached?: boolean;
  /** The send reached the server (absent: it did). */
  readonly delivered?: boolean;
}

export function liveBlocks(live: CloudLiveView, copy: CloudCopy): { blocks: TimelineBlock[]; attachments: ConversationAttachment[] } {
  const blocks: TimelineBlock[] = [];
  if (live.userText !== null) blocks.push({ id: id('live-user', live.turnId), kind: 'user', text: live.userText, status: 'complete' });
  const last = live.replies.at(-1);
  for (const reply of live.replies) {
    const streaming = live.running && reply === last;
    blocks.push({
      id: id('live', live.turnId, reply.key),
      kind: reply.closed ? 'thinking' : 'assistant',
      text: reply.text,
      status: streaming ? 'streaming' : live.stopped && reply === last ? 'interrupted' : 'complete',
    });
  }
  for (const { key, step } of live.steps) {
    blocks.push({
      id: id('live-tool', live.turnId, key),
      kind: 'tool',
      toolName: step.tool,
      title: step.label ?? step.tool,
      ...(step.label ? { safeSummary: step.label } : {}),
      collapsible: true,
      fallback: true,
      status: step.status === 'running' && live.running ? 'streaming' : 'complete',
    });
  }
  if (live.running && live.replies.length === 0) {
    blocks.push({ id: id('live-progress', live.turnId), kind: 'thinking', text: copy.working, status: 'streaming' });
  }
  if (live.failed) blocks.push({ id: id('live-error', live.turnId), kind: 'error', text: copy.failed, status: 'failed' });
  else if (live.stopped && live.replies.length === 0) blocks.push({ id: id('live-stopped', live.turnId), kind: 'assistant', text: copy.stopped, status: 'interrupted' });
  const answer = live.replies.filter((reply) => !reply.closed).at(-1);
  const holder = answer === undefined ? undefined : id('live', live.turnId, answer.key);
  const attachments = holder === undefined ? [] : attachmentsOf(holder, `live:${live.turnId}`, live.attachments, copy.attachmentUnavailable);
  return { blocks, attachments };
}

/**
 * The messages of a snapshot as the message footer sees them
 * (`shared/cloud-conversations/messageControls.ts`), in transcript order and
 * with the block ids {@link cloudSnapshot} gives them. Reasoning, tool steps,
 * a turn's notes (an assistant message that called tools, a closed live
 * segment) and the working note are parts of a message, not messages.
 */
export function cloudControlItems(input: Pick<CloudSnapshotInput, 'history' | 'offset' | 'live'>): ControlItem[] {
  const items: ControlItem[] = [];
  const seen = new Set<string>();
  input.history.forEach((message, index) => {
    const role = message.role.trim().toLowerCase();
    if (HIDDEN_ROLES.has(role) || !renderable(message)) return;
    const key = messageKey(message, input.offset + index);
    if (seen.has(key)) return;
    seen.add(key);
    if (role === 'assistant' && message.finishReason === 'tool_calls') return;
    items.push({
      blockId: id('message', key),
      kind: role === 'user' || role === 'assistant' ? role : 'unknown',
      text: message.content,
      messageId: message.id,
      interrupted: false,
      undelivered: false,
    });
  });
  const live = input.live;
  if (live === undefined) return items;
  if (live.userText !== null) {
    items.push({ blockId: id('live-user', live.turnId), kind: 'user', text: live.userText, messageId: null, interrupted: false, undelivered: live.delivered === false });
  }
  const answers = live.replies.filter((reply) => !reply.closed);
  const last = answers.at(-1);
  for (const reply of answers) {
    items.push({
      blockId: id('live', live.turnId, reply.key),
      kind: 'assistant',
      text: reply.text,
      messageId: null,
      interrupted: live.detached === true && reply === last,
      undelivered: false,
    });
  }
  if (live.failed) items.push({ blockId: id('live-error', live.turnId), kind: 'error', text: '', messageId: null, interrupted: false, undelivered: false });
  else if (live.stopped && live.replies.length === 0) {
    items.push({ blockId: id('live-stopped', live.turnId), kind: 'stopped', text: '', messageId: null, interrupted: false, undelivered: false });
  }
  return items;
}

/** A pending cloud approval as the shared approval card shows it; there is no default decision. */
export function cloudApproval(approval: NanoCloudApprovalV1, sessionId: string): WorkspaceApproval {
  const title = approval.command ?? approval.description ?? approval.kind;
  return {
    id: approval.requestId,
    sessionId,
    kind: approval.kind === 'command' ? 'command' : 'permission',
    title,
    description: approval.command !== null ? (approval.description ?? '') : '',
    decisions: ['deny', 'approve-once'],
    ...(approval.timeoutSeconds !== null && approval.timeoutSeconds > 0 ? { timeoutMs: approval.timeoutSeconds * 1000 } : {}),
  };
}

export interface CloudSnapshotInput {
  readonly identity: ConversationIdentity;
  readonly history: readonly NanoCloudHistoryMessageV1[];
  readonly offset: number;
  readonly hasOlder: boolean;
  readonly loading: boolean;
  readonly loadingOlder: boolean;
  readonly historyFailed: boolean;
  readonly live: CloudLiveView | undefined;
  readonly approval: NanoCloudApprovalV1 | undefined;
  readonly connection: ConversationSnapshot['connection'];
}

/** The display snapshot of one cloud conversation: history first, then the turn this window follows. */
export function cloudSnapshot(input: CloudSnapshotInput, copy: CloudCopy): ConversationSnapshot {
  const history = historyBlocks(input.history, input.offset, copy);
  const live = input.live === undefined ? { blocks: [], attachments: [] } : liveBlocks(input.live, copy);
  return {
    blocks: [...history.blocks, ...live.blocks],
    approvals: input.approval === undefined ? [] : [cloudApproval(input.approval, input.identity.sessionId)],
    attachments: [...history.attachments, ...live.attachments],
    connection: input.connection,
    loading: input.loading,
    ...(input.historyFailed ? { historyFailed: true } : {}),
    olderAvailable: input.hasOlder,
    olderLoading: input.loadingOlder,
  };
}
