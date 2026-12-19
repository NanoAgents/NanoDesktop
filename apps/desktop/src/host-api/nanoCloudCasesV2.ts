/** Closed, owner-fenced IPC for the company's case journal, not for the remote shell. */
import {
  CASE_ISSUES, NANO_CLOUD_CASES_COMMANDS_V2 as commands,
  type CaseBookmark, type CaseIssue, type CasePost, type CaseRequests, type CaseReceipt, type CaseTable, type CaseView,
} from '../../../../contracts/nano-cloud-cases-v2';
import type { NanoCloudCaseFileV1 } from '../../../../contracts/nano-cloud-cases-v1';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { isCustodyStamp } from '../shared/location/workLocation';
import { cloudFields, nanoCloudFencedRequest, acceptNanoCloudFence } from './nanoCloudWire';
import { type NanoCloudClientErrorCode, nanoCloudError } from './nanoCloudErrors';
import * as read from './nanoCloudCaseViews';
import { caseProjection } from './nanoCloudCases';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

export class CaseFailure extends Error {
  constructor(readonly code: CaseIssue | NanoCloudClientErrorCode) {
    super(code);
  }
}

function failure(error: unknown): CaseFailure {
  let raw = error;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) as unknown; } catch { return new CaseFailure('unknown'); }
  }
  const fields = cloudFields(raw, ['code']);
  return new CaseFailure(CASE_ISSUES.find((issue) => issue === fields?.code) ?? nanoCloudError(error).code);
}

function invalid(): never { throw new CaseFailure('invalid-answer'); }

export function validReceipt(command: Pick<CasePost, 'action' | 'requestId'> & { id?: string; version?: number }, result: CaseReceipt): boolean {
  return command.requestId === result.requestId
    && (command.action === 'create' || (command.id === result.caseId && command.version !== undefined && command.version + 1 === result.version))
    && (command.action !== 'approve' || (result.state === 'approved' && !!result.receiptId))
    && (command.action !== 'reject' || (result.state === 'returned' && !!result.receiptId));
}

/**
 * A mark is shown only for exactly the card on screen and a row of its full
 * report. Anything else is an unverifiable answer, never a guessed position.
 */
export function validBookmark(detail: CaseView, result: CaseBookmark | undefined, saved: number | undefined = undefined): result is CaseBookmark {
  const { id, version, revision } = detail.card;
  const rows = detail.rows?.length ?? 0;
  return !!result && result.caseId === id && result.version === version && result.revision === revision
    && (result.position === null || (result.position >= 1 && result.position <= rows))
    && (saved === undefined || result.position === saved);
}

export function cloudCaseActions(current: () => RequestFenceV1 | undefined, invoke: HostInvoke = hostInvoke) {
  // Disposal is the only operation allowed after a pane closes. A handle
  // stays bound to the owner that selected it, through any pending upload.
  const selected = new Map<string, { owner: RequestFenceV1; uploading?: Promise<unknown> }>();
  async function drop(owner: RequestFenceV1, handle: string) {
    if (hostRemote || owner.accountGeneration === null || !isCustodyStamp(owner.custodyStamp)) return;
    const { fence } = nanoCloudFencedRequest(owner);
    const response = await invoke<unknown>(commands.release, { request: { fence, handle } });
    const reply = cloudFields(response, ['protocol', 'fence', 'data']);
    if (reply?.protocol !== 2 || reply.data !== null || !acceptNanoCloudFence(owner, owner, reply.fence)) invalid();
  }

  async function call<K extends keyof CaseRequests>(key: K, fields: CaseRequests[K]): Promise<unknown> {
    const issued = current();
    if (!issued || issued.accountGeneration === null || !isCustodyStamp(issued.custodyStamp) || hostRemote) {
      throw new CaseFailure('stale-fence');
    }
    const { fence } = nanoCloudFencedRequest(issued);
    let raw;
    try {
      raw = await invoke<unknown>(commands[key], { request: { ...fields, fence } });
    } catch (error) {
      if (!acceptNanoCloudFence(current(), issued, fence)) throw new CaseFailure('stale-fence');
      throw failure(error);
    }
    const result = cloudFields(raw, ['protocol', 'fence', 'data']);
    if (result?.protocol !== 2) invalid();
    if (!acceptNanoCloudFence(current(), issued, result.fence)) {
      const orphan = key === 'pick' && acceptNanoCloudFence(issued, issued, result.fence) && read.pick(result.data);
      if (orphan) void drop(issued, orphan.handle).catch(() => undefined);
      throw new CaseFailure('stale-fence');
    }
    return result.data;
  }

  return {
    async desk() { return read.desk(await call('desk', {})) ?? invalid(); },
    async view(id: string) {
      if (!caseProjection.guid(id)) throw new CaseFailure('invalid');
      const result = read.view(await call('view', { id }));
      return result?.card.id === id ? result : invalid();
    },
    async changes(before: CaseView) {
      const { card: { id, version: after, revision }, deskVersion } = before;
      const result = read.changes(await call('changes', { id, after, revision, deskVersion }));
      if (result?.caseId !== id || result.afterVersion !== after
        || (!result.reload && (result.deskVersion !== deskVersion || result.revision !== revision))) invalid();
      return result;
    },
    async sources(detail: CaseView, position: number) {
      const { id, version, revision } = detail.card;
      const row = detail.rows?.[position - 1];
      if (!row || !Number.isInteger(position)) throw new CaseFailure('invalid');
      const result = read.sources(await call('sources', { id, version, position }));
      if (result?.caseId !== id || result.version !== version || result.revision !== revision
        || result.invoice.position !== position || result.invoice.fact.reference !== row.reference
        || result.invoice.fact.service !== row.service || result.invoice.fact.from !== row.date) invalid();
      return result;
    },
    /** The current employee's mark of this exact card, read for display or before a jump. */
    async bookmark(detail: CaseView) {
      const { id, version, revision } = detail.card;
      if (!detail.rows?.length) throw new CaseFailure('invalid');
      const result = read.bookmark(await call('bookmark', { id, version, revision }));
      return validBookmark(detail, result) ? result : invalid();
    },
    /** One explicit save of a full-report position under the stamp of the last read on this device. */
    async mark(detail: CaseView, position: number, stamp: string) {
      const { id, version, revision } = detail.card;
      if (!Number.isInteger(position) || !detail.rows?.[position - 1] || !caseProjection.guid(stamp)) throw new CaseFailure('invalid');
      const result = read.bookmark(await call('mark', { id, version, revision, position, stamp }));
      return validBookmark(detail, result, position) ? result : invalid();
    },
    async post(command: CasePost) {
      const uploading = call('post', { command });
      if ('inputs' in command) {
        for (const handle of Object.values(command.inputs)) {
          const selection = selected.get(handle);
          if (selection) selection.uploading = uploading;
        }
      }
      const result = read.receipt(await uploading);
      if (!result || !validReceipt(command, result)) throw new CaseFailure('unconfirmed');
      return result;
    },
    async receipt(requestId: string) {
      if (!caseProjection.guid(requestId)) throw new CaseFailure('invalid');
      const result = read.receipt(await call('receipt', { requestId }));
      return result?.requestId === requestId ? result : invalid();
    },
    async pick(table: CaseTable) {
      const owner = current();
      const result = read.pick(await call('pick', { table }));
      if (owner && result) selected.set(result.handle, { owner });
      return result === undefined ? invalid() : result;
    },
    async release(handle: string) {
      const selection = selected.get(handle);
      if (!selection) return;
      selected.delete(handle);
      await selection.uploading?.catch(() => undefined);
      await drop(selection.owner, handle);
    },
    async save(detail: CaseView, file: NanoCloudCaseFileV1) {
      if (!detail.files.includes(file)) throw new CaseFailure('invalid');
      const { id, version } = detail.card;
      const result = await call('save', { id, version, fileId: file.id, sha256: file.sha256 });
      return typeof result === 'boolean' ? result : invalid();
    },
  };
}

export type CaseActions = ReturnType<typeof cloudCaseActions>;
