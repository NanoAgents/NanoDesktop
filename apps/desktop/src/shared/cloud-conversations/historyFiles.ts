/**
 * Full history and the server files of history attachments.
 */
import type { ConversationAttachment } from '../../../../../contracts/conversation-presentation-v1';
import type { NanoCloudFileRefV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import type { NanoCloudHistoryMessageV1 } from '../../../../../contracts/nano-cloud-v1';
import { PortFailure, type FileTransferPort, type TransferSaveResult } from '../cloud-transfer/transferPort';
import type { CloudConversationPort } from './richPort';

export interface CollectedMessage {
  readonly message: NanoCloudHistoryMessageV1;
  /** The message's position in the conversation (`page.offset` + index). */
  readonly position: number;
  /** The file references of this message (`attachment` indexes its attachments). */
  readonly files: readonly NanoCloudFileRefV1[];
}

const keyOf = (entry: CollectedMessage) => (entry.message.id === null ? `at:${entry.position}` : `id:${entry.message.id}`);

/**
 * The whole history of `sessionId`, oldest first, for print and the full
 * view (`Home.ConversationHistory.cs`): the latest page, then older pages
 * backwards by `pageSize` until the first. It never replaces the live
 * transcript or its paging. It stops with `stale` when the owner changes
 * between pages, refuses a page of another session and paging that does not
 * advance, and keeps each message once.
 */
export async function collectFullHistory(
  port: Pick<CloudConversationPort, 'history'>,
  sessionId: string,
  pageSize: number,
  isCurrent: () => boolean,
  signal?: AbortSignal,
): Promise<readonly CollectedMessage[]> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new TypeError('A page size is a positive integer.');
  const collected: CollectedMessage[] = [];
  const keys = new Set<string>();
  let offset: number | undefined;
  for (;;) {
    signal?.throwIfAborted();
    if (!isCurrent()) throw new PortFailure('stale');
    const { page, files } = await port.history(sessionId, offset === undefined ? {} : { offset, limit: pageSize });
    signal?.throwIfAborted();
    if (!isCurrent()) throw new PortFailure('stale');
    if (page.sessionId.toLowerCase() !== sessionId.toLowerCase()) throw new PortFailure('invalid-answer');
    const fresh: CollectedMessage[] = [];
    page.messages.forEach((message, index) => {
      const entry = { message, position: page.offset + index, files: files.filter((ref) => ref.message === index) };
      const key = keyOf(entry);
      if (!keys.has(key)) {
        keys.add(key);
        fresh.push(entry);
      }
    });
    collected.unshift(...fresh);
    if (!page.hasOlder || page.offset === 0) break;
    const next = Math.max(0, page.offset - pageSize);
    if (offset !== undefined && next >= offset) throw new PortFailure('invalid-answer');
    offset = next;
  }
  return collected;
}

/**
 * The server files of the shown attachments, by the attachment ids of the
 * shared presentation. `add` takes the references of one history page with
 * `attachmentId(message, attachment)`, the owner's id of
 * `page.messages[message].attachments[attachment]` (the desktop's
 * `historyBlocks`), so this module makes no second id scheme. An index
 * belongs to one owner; its handles end with the host's scope.
 */
export class HistoryFileIndex {
  readonly #refs = new Map<string, NanoCloudFileRefV1>();

  add(files: readonly NanoCloudFileRefV1[], attachmentId: (message: number, attachment: number) => string | undefined): this {
    for (const ref of files) {
      const id = attachmentId(ref.message, ref.attachment);
      if (id !== undefined) this.#refs.set(id, ref);
    }
    return this;
  }

  get size(): number {
    return this.#refs.size;
  }

  fileOf(attachmentId: string): string | null {
    return this.#refs.get(attachmentId)?.file ?? null;
  }

  documentOf(attachmentId: string): string | null {
    return this.#refs.get(attachmentId)?.document ?? null;
  }

  sourceOf(attachmentId: string): string | null {
    return this.#refs.get(attachmentId)?.source ?? null;
  }

  clear(): void {
    this.#refs.clear();
  }
}

/**
 * The attachments with what their server files allow. One with a server
 * file is available and can be downloaded (the shared card offers a download
 * only for an available attachment), so the owner's "cannot be opened yet"
 * detail is dropped from it; opening stays as the owner set it. Every other
 * attachment keeps its own presentation and the generic fallback.
 */
export function withServerFiles(attachments: readonly ConversationAttachment[], index: HistoryFileIndex): ConversationAttachment[] {
  return attachments.map((attachment) => {
    if (index.fileOf(attachment.id) === null) return attachment;
    const { unavailable: _unavailable, detail: _detail, ...rest } = attachment;
    return { ...rest, downloadable: true };
  });
}

/** Saves the server file of `attachmentId` to the path the save dialog grants; `file-not-found` when it has none. */
export async function downloadHistoryFile(transfer: Pick<FileTransferPort, 'save'>, index: HistoryFileIndex, attachmentId: string): Promise<TransferSaveResult> {
  const file = index.fileOf(attachmentId);
  if (file === null) throw new PortFailure('file-not-found');
  return transfer.save(file);
}
