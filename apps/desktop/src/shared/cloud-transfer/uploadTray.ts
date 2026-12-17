/**
 * The attachment tray of one owner: picked files, their resumable uploads and
 * whether they can be sent.
 *
 * Rules (`contracts/nano-cloud-rich-v1.ts`, "Uploads"):
 * - One step at a time per file. A step whose answer says `uploading` moved
 *   the server's offset, so the tray asks for the next chunk; any other
 *   answer ends the run. A step that does not advance ends it too.
 * - `paused` (the answer was lost, or another request writes the file) and
 *   a refused step continue only by an explicit `resume`.
 * - Removing a file cancels its server upload, if it has one, and releases
 *   its handle; removing while a step is outstanding waits for that step.
 * - `take` hands the handles of a sendable tray to one outgoing message,
 *   which then owns them (`outgoing.ts`). The tray never sends.
 * - The limits are the server policy's; the tray adds none.
 */
import type { NanoCloudAttachmentPolicyV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import type { ConversationAttachment } from '../../../../../contracts/conversation-presentation-v1';
import { cell, failureCode, type FileTransferPort, type PortFailureCode, type Readable, type TransferFile, type TransferUploadState } from './transferPort';

export interface TrayItem {
  readonly file: TransferFile;
  readonly upload: TransferUploadState;
  /** A step or a cancellation of this file is outstanding. */
  readonly busy: boolean;
  /** The refusal of the last step; only `resume` or `remove` follows. */
  readonly failure: PortFailureCode | null;
  readonly removing: boolean;
}

export type TraySendable =
  | { readonly ok: true; readonly files: readonly string[] }
  | { readonly ok: false; readonly code: 'attachment-pending' | 'attachment-count' | 'attachment-too-large' | 'attachment-empty' };

export interface UploadTray extends Readable<readonly TrayItem[]> {
  /** Adds picked files (each handle once) in order. Starts nothing. */
  add(files: readonly TransferFile[]): void;
  /** Starts every upload nothing was sent for yet. */
  startPending(): Promise<void>;
  /** The explicit continuation of an upload that is not whole: paused, refused or stopped without progress. */
  resume(file: string): Promise<void>;
  remove(file: string): Promise<void>;
  /** Whether the tray can be sent under `policy`, and its handles in order. */
  sendable(policy: NanoCloudAttachmentPolicyV1): TraySendable;
  /** Hands every handle to an outgoing message and empties the tray without releasing them. */
  take(policy: NanoCloudAttachmentPolicyV1): TraySendable;
  /**
   * Drops these handles from the tray without cancelling or releasing them:
   * a message the server accepted owns their files now, and its owner
   * releases the handles. Others stay as they are.
   */
  forget(files: readonly string[]): void;
  /** The tray as the shared presentation shows attachments (`blockId` names the composer). */
  attachments(policy: NanoCloudAttachmentPolicyV1, blockId: string): ConversationAttachment[];
  /** Ends the tray: later answers are dropped and every handle is released. */
  dispose(): Promise<void>;
}

const initial = (file: TransferFile): TransferUploadState =>
  file.route === 'inline' ? { state: 'inline', size: file.size } : { state: 'pending', size: file.size };

const sent = (upload: TransferUploadState): number | null =>
  upload.state === 'uploading' ? upload.sent : upload.state === 'paused' ? upload.sent : upload.state === 'uploaded' ? upload.size : null;

/**
 * Whether removing the file asks the host to drop a partial upload: the host
 * knows whether the server has a session (a lost first step may have opened
 * one) and makes no request when it has none. A whole upload stays until the
 * server expires it.
 */
const cancellable = (item: TrayItem): boolean => item.file.route === 'upload' && item.upload.state !== 'uploaded';

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot).toLowerCase();
}

export function createUploadTray(port: FileTransferPort): UploadTray {
  const items = cell<readonly TrayItem[]>([]);
  let disposed = false;

  const find = (file: string) => items.get().find((item) => item.file.file === file);
  const update = (file: string, change: (item: TrayItem) => TrayItem | undefined) => {
    if (disposed) return;
    const next: TrayItem[] = [];
    for (const item of items.get()) {
      if (item.file.file !== file) next.push(item);
      else {
        const changed = change(item);
        if (changed !== undefined) next.push(Object.freeze(changed));
      }
    }
    items.set(Object.freeze(next));
  };

  async function finishRemoval(file: string): Promise<void> {
    const item = find(file);
    if (item === undefined) return;
    if (cancellable(item)) {
      update(file, (current) => ({ ...current, busy: true }));
      try {
        await port.cancelUpload(file);
      } catch {
        // The handle is released below either way; the server drops what it keeps by itself.
      }
    }
    update(file, () => undefined);
    try {
      await port.release([file]);
    } catch {
      // A released or foreign handle is already gone in the host.
    }
  }

  /** Steps while each answer advances the upload. */
  async function run(file: string): Promise<void> {
    const first = find(file);
    if (first === undefined || first.busy || first.removing || first.file.route !== 'upload' || first.upload.state === 'uploaded') return;
    update(file, (item) => ({ ...item, busy: true, failure: null }));
    let before = sent(first.upload);
    for (;;) {
      let upload: TransferUploadState;
      try {
        upload = await port.uploadStep(file);
      } catch (error) {
        if (disposed) return;
        const code = failureCode(error);
        update(file, (item) => ({ ...item, busy: false, failure: code }));
        break;
      }
      if (disposed) return;
      const current = find(file);
      if (current === undefined) return;
      const advanced = upload.state === 'uploading' && (before === null || upload.sent > before);
      update(file, (item) => ({ ...item, upload, busy: advanced && !item.removing }));
      if (upload.state !== 'uploading' || !advanced || current.removing) break;
      before = upload.sent;
    }
    if (find(file)?.removing) await finishRemoval(file);
  }

  function sendable(policy: NanoCloudAttachmentPolicyV1): TraySendable {
    const list = items.get();
    if (list.length > policy.maxCount) return { ok: false, code: 'attachment-count' };
    let total = 0;
    for (const item of list) {
      if (item.file.size === 0) return { ok: false, code: 'attachment-empty' };
      if (item.file.size > policy.maxFileBytes) return { ok: false, code: 'attachment-too-large' };
      total += item.file.size;
      const ready = item.upload.state === 'inline' || item.upload.state === 'uploaded';
      if (!ready || item.busy || item.removing || item.failure !== null) return { ok: false, code: 'attachment-pending' };
    }
    if (total > policy.maxTotalBytes) return { ok: false, code: 'attachment-too-large' };
    return { ok: true, files: Object.freeze(list.map((item) => item.file.file)) };
  }

  return {
    subscribe: items.subscribe,
    get: items.get,
    add(files) {
      if (disposed) return;
      const known = new Set(items.get().map((item) => item.file.file));
      const added = files
        .filter((file) => !known.has(file.file) && (known.add(file.file), true))
        .map((file) => Object.freeze({ file, upload: initial(file), busy: false, failure: null, removing: false }));
      if (added.length > 0) items.set(Object.freeze([...items.get(), ...added]));
    },
    async startPending() {
      const pending = items.get().filter((item) => item.upload.state === 'pending' && !item.busy && item.failure === null);
      await Promise.all(pending.map((item) => run(item.file.file)));
    },
    async resume(file) {
      // Any upload not yet whole: paused, refused, or a run that ended without progress.
      const item = find(file);
      if (item !== undefined && item.file.route === 'upload' && item.upload.state !== 'uploaded') await run(file);
    },
    async remove(file) {
      const item = find(file);
      if (item === undefined || item.removing) return;
      update(file, (current) => ({ ...current, removing: true }));
      // An outstanding step finishes the removal when it returns.
      if (!item.busy) await finishRemoval(file);
    },
    sendable,
    take(policy) {
      const result = sendable(policy);
      if (result.ok && !disposed) items.set(Object.freeze([]));
      return result;
    },
    forget(files) {
      if (disposed || files.length === 0) return;
      const gone = new Set(files);
      const kept = items.get().filter((item) => !gone.has(item.file.file));
      if (kept.length !== items.get().length) items.set(Object.freeze(kept));
    },
    attachments(policy, blockId) {
      const images = new Set(policy.imageExtensions);
      return items.get().map((item) => {
        const progress = item.upload.state === 'uploading' && item.upload.size > 0
          ? Math.floor((item.upload.sent * 100) / item.upload.size)
          : item.upload.state === 'uploaded' ? 100 : undefined;
        return {
          id: JSON.stringify(['tray', item.file.file]),
          blockId,
          label: item.file.name,
          ...(item.file.mimeType === null ? {} : { mediaType: item.file.mimeType }),
          presentation: images.has(extensionOf(item.file.name)) ? ('image' as const) : ('file' as const),
          ...(progress === undefined ? {} : { progress }),
          ...(item.failure === null ? {} : { unavailable: true }),
          openable: false,
          downloadable: false,
        };
      });
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      const handles = items.get().map((item) => item.file.file);
      items.set(Object.freeze([]));
      if (handles.length === 0) return;
      try {
        await port.release(handles);
      } catch {
        // Another custody or location already dropped them in the host.
      }
    },
  };
}
