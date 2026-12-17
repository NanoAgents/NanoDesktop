import type { NanoWebSendErrorV1, NanoWebSendPreviewV1, NanoWebSendRequestV2, NanoWebSendV2 } from '../../../../../contracts/nano-web-send-v1';
import type { LabHandlers } from './labHandlers';
import { isUuid } from './labRandom';
import type { LabState } from './labState';
import type { LabNanoAccount } from './nanoAccountFake';

/**
 * "Continue in Nano Web" (`nano_web_send_v1`). The Lab has no server, so the
 * scenario decides what the host would meet, with the host's own rules applied
 * first (consent, safe mode, sign-in, the account's workspaces, the chat, the
 * approved file ids):
 * - `ready`: the chat is sent; sending the same snapshot again (same chat,
 *   workspace, files and messages) answers `replayed` and makes no second dialog;
 * - `attachments-refused`: Nano Web cannot take files with a dialog yet, as the
 *   server answers today: a send with files is `attachments-not-supported`, a
 *   send without files works;
 * - `in-progress`: the first attempt is still running on the server
 *   (`in-progress`); the next one with the same snapshot succeeds;
 * - `offline`: Nano cannot be reached.
 * Every refusal leaves the lab chat and its files untouched, and the Lab never
 * makes a network request. Each accepted send is recorded on
 * `window.__piuiLabNanoWebSends` (no ids of files, no text) for the e2e specs.
 */
export const LAB_WEB_SEND_SCENARIOS = ['ready', 'attachments-refused', 'in-progress', 'offline', 'lost-reply'] as const;
export type LabWebSendScenario = (typeof LAB_WEB_SEND_SCENARIOS)[number];

/** `?web-send=attachments-refused`. */
export function webSendScenarioFromSearch(search: string): LabWebSendScenario {
  const requested = new URLSearchParams(search).get('web-send');
  return LAB_WEB_SEND_SCENARIOS.find((name) => name === requested) ?? 'ready';
}

export interface LabWebSendRecord {
  readonly workspaceId: string;
  readonly attachments: number;
  readonly replayed: boolean;
}

declare global {
  interface Window {
    __piuiLabNanoWebSends?: LabWebSendRecord[];
  }
}

export function createLabNanoWebSend(
  state: LabState,
  account: LabNanoAccount,
  scenario: LabWebSendScenario,
  /** The chat file ids the host's registry knows for a session (`workspace_chat_files_v1` list). */
  knownFiles: (sessionId: string) => Promise<readonly string[]>,
): LabHandlers {
  const records: LabWebSendRecord[] = [];
  if (typeof window !== 'undefined') window.__piuiLabNanoWebSends = records;
  /** Snapshots the "server" already holds: the idempotency key of the host. */
  const held = new Map<string, NanoWebSendV2>();
  type Attempt = { messages: readonly string[]; attachmentIds: readonly string[]; key: string };
  const pending = new Map<string, Attempt>();
  const latest = new Map<string, string>();
  const synthetic = new Map<string, string>();
  function stamp(value: unknown): string {
    const key = JSON.stringify(value);
    if (!synthetic.has(key)) synthetic.set(key, (synthetic.size + 1).toString(16).padStart(64, '0'));
    return synthetic.get(key)!;
  }
  let lost = scenario === 'lost-reply';
  let running = scenario === 'in-progress';

  function fail(code: NanoWebSendErrorV1): never {
    throw code;
  }

  function preview(request: { sessionId?: string; workspaceId?: string } | undefined) {
    if (state.safeMode) fail('safe-mode');
    const status = account.status();
    if (status.state !== 'signed-in') fail('sign-in-required');
    if (status.capabilities?.contextTransfer === false) fail('feature-unavailable');
    const workspace = status.workspaces.find((item) => item.id === request?.workspaceId);
    if (!workspace) fail('workspace-not-allowed');
    if (!request?.sessionId || !isUuid(request.sessionId)) fail('invalid');
    const record = state.sessions.get(request.sessionId);
    if (!record) fail('not-found');
    const scope = JSON.stringify([status.device?.id, workspace.id, request.sessionId]);
    const messages: NanoWebSendPreviewV1['messages'][number][] = [];
    for (const block of record.blocks) {
      if ((block.kind !== 'user' && block.kind !== 'assistant') || block.status !== 'complete'
        || block.truncated === true || !block.text?.trim()) continue;
      messages.push({ id: stamp([scope, block.id, block.kind, block.text]), role: block.kind, text: block.text });
    }
    const prior = pending.get(scope);
    const previousTransferId = latest.get(scope) ?? null;
    const result: NanoWebSendPreviewV1 = {
      messages, previousTransferId,
      ticket: stamp([scope, status.revision, messages.map((m) => m.id), prior, previousTransferId]),
      pending: prior ? { messages: prior.messages, attachmentIds: prior.attachmentIds, canCheck: true,
        unavailable: !prior.messages.every((id) => messages.some((m) => m.id === id)) } : null,
    };
    return { scope, result, prior };
  }

  async function send(args: unknown, selectedCommand: boolean): Promise<NanoWebSendV2> {
    const { request } = (args ?? {}) as { request?: Partial<NanoWebSendRequestV2> };
    // Like the host: consent first, then safe mode and sign-in, then the ids.
    if (request?.consent !== true) fail('consent-required');
    if (selectedCommand ? !request.selection : 'selection' in request) fail('invalid');
    if (state.safeMode) fail('safe-mode');
    const status = account.status();
    if (status.state !== 'signed-in') fail('sign-in-required');
    if (status.capabilities?.contextTransfer === false) fail('feature-unavailable');
    const workspace = status.workspaces.find((item) => item.id === request.workspaceId);
    if (workspace === undefined) fail('workspace-not-allowed');

    const { sessionId, attachmentIds } = request;
    if (typeof sessionId !== 'string' || !isUuid(sessionId)) fail('invalid');
    if (!Array.isArray(attachmentIds) || attachmentIds.some((id) => typeof id !== 'string')) fail('invalid');
    const record = state.sessions.get(sessionId);
    if (record === undefined) fail('not-found');
    const ids = attachmentIds as readonly string[];
    if (ids.some((id) => !isUuid(id)) || new Set(ids).size !== ids.length) fail('invalid');
    if (ids.length > 0) {
      const known = new Set(await knownFiles(sessionId));
      // An id the registry never handed out for this chat fails the whole send.
      if (ids.some((id) => !known.has(id))) fail('file-unavailable');
    }
    const { result, scope, prior } = preview(request);
    const choice = request.selection;
    const selected = choice?.messages ?? result.messages.map((m) => m.id);
    const same = (a: readonly string[], b: readonly string[]) => JSON.stringify(a) === JSON.stringify(b);
    if (choice && (choice.ticket !== result.ticket || !same(selected, result.messages.filter((m) => selected.includes(m.id)).map((m) => m.id))
      || (prior ? choice.intent !== 'separate' && !(choice.intent === 'retry' && same(selected, prior.messages) && same(ids, prior.attachmentIds))
        : choice.intent !== 'copy'))) fail('selection-changed');
    if (!selected.length) fail('nothing-to-send');
    if (scenario === 'attachments-refused' && ids.length > 0) fail('attachments-not-supported');
    const snapshot = JSON.stringify([scope, ids, selected]);
    if (choice) pending.set(scope, { messages: selected, attachmentIds: ids, key: snapshot });
    if (scenario === 'offline') fail('offline');
    if (running) {
      running = false;
      fail('in-progress');
    }
    const replayed = held.has(snapshot);
    const transferId = held.get(snapshot)?.transferId ?? 'ctr_' + (held.size + 1).toString().padStart(22, '0');
    const answer = { workspaceName: workspace.name, imported: selected.length, skipped: 0, attachments: ids.length, replayed };
    held.set(snapshot, { ...answer, transferId });
    records.push({ workspaceId: workspace.id, attachments: ids.length, replayed });
    if (lost) {
      lost = false;
      fail('offline');
    }
    if (choice) {
      pending.delete(scope);
      latest.set(scope, transferId);
    }
    return choice ? { ...answer, transferId } : answer;
  }

  return {
    nano_web_send_preview_v1: (args) => preview((args as { request?: Partial<NanoWebSendRequestV2> })?.request).result,
    nano_web_send_receipt_v1: (args) => {
      const { request } = (args ?? {}) as { request?: Partial<NanoWebSendRequestV2> & { ticket?: string } };
      const { scope, result, prior } = preview(request);
      if (!prior || result.ticket !== request?.ticket) fail('selection-changed');
      const receipt = held.get(prior.key);
      if (!receipt?.transferId) return null;
      pending.delete(scope);
      latest.set(scope, receipt.transferId);
      return { ...receipt, replayed: true };
    },
    nano_web_send_v1: (args) => send(args, false),
    nano_web_send_v2: (args) => send(args, true),
  };
}
