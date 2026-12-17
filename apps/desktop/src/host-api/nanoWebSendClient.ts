import {
  NANO_WEB_SEND_COMMAND, NANO_WEB_SEND_COMMAND_V2, NANO_WEB_SEND_PREVIEW_COMMAND, NANO_WEB_SEND_RECEIPT_COMMAND,
  type NanoWebSendPreviewV1, type NanoWebSendPreviewRequestV1,
  type NanoWebSendErrorV1,
  type NanoWebSendRequestV1, type NanoWebSendRequestV2,
  type NanoWebSendV2,
} from '../../../../contracts/nano-web-send-v1';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

/** Every failure leaves the local chat, its history and its files exactly as they were. */
export const NANO_WEB_SEND_ERROR_COPY: Readonly<Record<NanoWebSendErrorV1, string>> = {
  'safe-mode': 'Safe mode is on, so this chat cannot be sent to Nano Web. Nothing was changed.',
  'sign-in-required': 'Sign in to Nano to continue this chat in Nano Web. Nothing was changed.',
  busy: 'Another chat is being sent to Nano Web. Nothing was changed.',
  'consent-required': 'Confirm that you want to send this chat and the selected files. Nothing was changed.',
  invalid: 'This chat or one of its files cannot be sent. Nothing was changed.',
  'not-found': 'This chat was not found on this computer. Nothing was changed.',
  'workspace-not-allowed': 'Choose one of your Nano workspaces. Nothing was changed.',
  'profile-unavailable': 'Refresh your Nano account to check access to the selected workspace. Nothing was changed.',
  'selection-changed': 'The chat, account or previous copy changed. Review your selection again. Nothing was changed.',
  'file-unavailable': 'A selected file is no longer available or changed while it was read. Nothing was changed.',
  'nothing-to-send': 'This chat has no complete messages to send yet. Nothing was changed.',
  'too-large': 'This chat with its files is larger than Nano Web accepts. Nothing was changed.',
  offline: 'The connection was lost. The local chat is unchanged. Check whether the copy arrived.',
  'rate-limited': 'Too many requests to Nano. Try again in a moment. Nothing was changed.',
  'credits-exhausted': 'This workspace cannot take new dialogs right now. Nothing was changed.',
  'feature-unavailable': 'Nano Web does not accept chats from this computer for this workspace. Nothing was changed.',
  'attachments-not-supported': 'Nano Web cannot take files with a dialog yet. Send the chat without files. Nothing was changed.',
  'invalid-archive': 'Nano Web did not accept this chat. Nothing was changed.',
  'in-progress': 'Nano Web is still receiving this copy. The local chat is unchanged.',
  conflict: 'Nano Web already holds a different chat for this send. Try again. Nothing was changed.',
  unavailable: 'The result could not be confirmed. The local chat is unchanged.',
};

const KNOWN = new Set<string>(Object.keys(NANO_WEB_SEND_ERROR_COPY));

/** A host answer outside the contract is `unavailable`. */
export function nanoWebSendError(failure: unknown): NanoWebSendErrorV1 {
  return typeof failure === 'string' && KNOWN.has(failure) ? (failure as NanoWebSendErrorV1) : 'unavailable';
}

/** A typed failure; its message is the English copy the interface translates. */
export class NanoWebSendOperationError extends Error {
  readonly code: NanoWebSendErrorV1;

  constructor(code: NanoWebSendErrorV1) {
    super(NANO_WEB_SEND_ERROR_COPY[code]);
    this.name = 'NanoWebSendOperationError';
    this.code = code;
  }
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The host's answer is checked like any IPC value: `undefined` is a malformed one. */
export function decodeNanoWebSend(value: unknown): NanoWebSendV2 | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { workspaceName, imported, skipped, attachments, replayed, transferId } = value as Record<string, unknown>;
  if (typeof workspaceName !== 'string' || !count(imported) || imported < 1 || !count(skipped) || !count(attachments) || typeof replayed !== 'boolean') {
    return undefined;
  }
  if (transferId !== undefined && !isTransfer(transferId)) return;
  return { workspaceName, imported, skipped, attachments, replayed, ...(transferId === undefined ? {} : { transferId }) };
}

const isTransfer = (value: unknown): value is string => typeof value === 'string' && /^ctr_[A-Za-z0-9_-]{22}$/.test(value);
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isFile = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const unique = (items: unknown, valid: (item: unknown) => item is string): items is string[] =>
  Array.isArray(items) && items.every(valid) && new Set(items).size === items.length;

export function decodeNanoWebPreview(raw: unknown): NanoWebSendPreviewV1 | undefined {
  if (!object(raw) || !isDigest(raw.ticket) || !Array.isArray(raw.messages)) return;
  const { previousTransferId, ticket } = raw;
  if (previousTransferId !== null && !isTransfer(previousTransferId)) return;
  const messages: NanoWebSendPreviewV1['messages'][number][] = [];
  const seen = new Set<string>();
  for (const row of raw.messages as unknown[]) {
    if (!object(row)) return;
    const { id, role, text } = row;
    if (!isDigest(id) || seen.has(id) || (role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text.trim()) return;
    seen.add(id);
    messages.push({ id, role, text });
  }
  if (raw.pending === null) return { messages, previousTransferId, ticket, pending: null };
  if (!object(raw.pending)) return;
  const { messages: ids, attachmentIds, unavailable, canCheck } = raw.pending;
  if (typeof unavailable !== 'boolean' || typeof canCheck !== 'boolean' || !unique(ids, isDigest) || !unique(attachmentIds, isFile)
    || (!unavailable && (!canCheck || !ids.length || !ids.every((id) => seen.has(id))))
    || (!canCheck && (ids.length || attachmentIds.length))) return;
  return { messages, previousTransferId, ticket, pending: { messages: ids, attachmentIds, unavailable, canCheck } };
}

export interface NanoWebSendClient {
  preview(request: NanoWebSendPreviewRequestV1): Promise<NanoWebSendPreviewV1>;
  receipt(request: NanoWebSendPreviewRequestV1 & { readonly ticket: string }): Promise<NanoWebSendV2 | null>;
  /**
   * Sends a copy of the chat to the chosen workspace. Refuses a request without
   * the person's consent before it reaches the host.
   */
  send(request: NanoWebSendRequestV1 | NanoWebSendRequestV2): Promise<NanoWebSendV2>;
}

/** The invoke seam lets the UI Lab host answer in tests, as for the other Nano clients. */
export function createNanoWebSendClient(invoke: HostInvoke): NanoWebSendClient {
  async function call(command: string, request: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (hostRemote) throw new NanoWebSendOperationError('feature-unavailable');
    try {
      return await invoke<unknown>(command, { request });
    } catch (failure) {
      throw new NanoWebSendOperationError(nanoWebSendError(failure));
    }
  }
  return {
    async preview({ sessionId, workspaceId }) {
      const decoded = decodeNanoWebPreview(await call(NANO_WEB_SEND_PREVIEW_COMMAND, { sessionId, workspaceId }));
      if (!decoded) throw new NanoWebSendOperationError('unavailable');
      return decoded;
    },
    async receipt({ sessionId, workspaceId, ticket }) {
      const result = await call(NANO_WEB_SEND_RECEIPT_COMMAND, { sessionId, workspaceId, ticket });
      if (result === null) return null;
      const decoded = decodeNanoWebSend(result);
      if (!decoded?.replayed || !decoded.transferId) throw new NanoWebSendOperationError('unavailable');
      return decoded;
    },
    async send(request) {
      // The type says `true`; a caller outside the type system must not slip past it.
      if ((request.consent as unknown) !== true) throw new NanoWebSendOperationError('consent-required');
      const selected = 'selection' in request;
      const choice = selected ? request.selection : undefined;
      if (selected && (!choice || !isDigest(choice.ticket) || !unique(choice.messages, isDigest) || !choice.messages.length
        || !['copy', 'retry', 'separate'].includes(choice.intent))) throw new NanoWebSendOperationError('invalid');
      const answer = await call(selected ? NANO_WEB_SEND_COMMAND_V2 : NANO_WEB_SEND_COMMAND, {
        sessionId: request.sessionId,
        workspaceId: request.workspaceId,
        attachmentIds: [...request.attachmentIds],
        ...(choice ? { selection: { ticket: choice.ticket, messages: [...choice.messages], intent: choice.intent } } : {}),
        consent: true,
      });
      const decoded = decodeNanoWebSend(answer);
      if (decoded === undefined) throw new NanoWebSendOperationError('unavailable');
      return decoded;
    },
  };
}

export const nanoWebSend: NanoWebSendClient = createNanoWebSendClient(hostInvoke);
