/**
 * The owner-bound file transfer seam.
 *
 * Personal conversations (`shared/cloud-conversations`) and the data family
 * (files, results, documents, publications) share this one seam instead of
 * a second uploader: the WebView names a file only by the opaque handle the
 * host issued (`contracts/nano-cloud-rich-v1.ts`, "Fences and ownership").
 * The host opens the system dialogs, keeps paths, server tokens and document
 * keys, reads and streams the bytes, writes a download only to the path the
 * save dialog granted, and fences every step to the custody and location
 * that issued the handle.
 *
 * One port instance belongs to one presentation owner (account, location
 * and owner generation). Its implementation checks the fence each answer
 * repeats (`acceptNanoCloudFence`) and rejects with `PortFailure('stale')`
 * once the owner moved on, so no model holding the port applies an answer
 * of another owner.
 *
 * Pure: no Svelte state, Tauri, transport, timers, storage or network. A
 * browser host may implement the same port over its own chunk source later
 * without changing a consumer.
 */
import type {
  NanoCloudLocalFileV1,
  NanoCloudRichErrorCodeV1,
  NanoCloudUploadStateV1,
} from '../../../../../contracts/nano-cloud-rich-v1';

/** A picked file: handle, name without directory, size, route and the policy's MIME type of an upload. */
export type TransferFile = NanoCloudLocalFileV1;
/** The upload state the host reports after one step. */
export type TransferUploadState = NanoCloudUploadStateV1;

export type TransferPickResult =
  | { readonly outcome: 'picked'; readonly files: readonly TransferFile[] }
  | { readonly outcome: 'cancelled' };

/** `interrupted`: the transfer broke off; the granted target is unchanged and nothing partial remains. */
export type TransferSaveResult =
  | { readonly outcome: 'saved'; readonly bytes: number }
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'interrupted' };

/** `unconfirmed`: the server may still hold the partial upload until it drops it itself. */
export type TransferCancelResult = 'cancelled' | 'unconfirmed';

export interface FileTransferPort {
  /** Opens the system file dialog in the host; the host classifies each file by the current policy. */
  pick(): Promise<TransferPickResult>;
  /** Exactly one host request of the resumable upload of `file`. Never repeated by the port. */
  uploadStep(file: string): Promise<TransferUploadState>;
  cancelUpload(file: string): Promise<TransferCancelResult>;
  /** Drops picked-file handles; the host forgets their paths. Resolves how many it still knew. */
  release(files: readonly string[]): Promise<number>;
  /** Opens the system save dialog in the host and streams the server file of `file` to the granted path. */
  save(file: string): Promise<TransferSaveResult>;
}

/** A refusal of the contract, an answer outside it, or `stale`: the answer belonged to an owner that is gone. */
export type PortFailureCode = NanoCloudRichErrorCodeV1 | 'invalid-answer' | 'unknown' | 'stale';

export class PortFailure extends Error {
  constructor(readonly code: PortFailureCode) {
    super(code);
    this.name = 'PortFailure';
  }
}

/** The code of a rejected port call; an error without one is `unknown`. */
export function failureCode(error: unknown): PortFailureCode {
  if (typeof error === 'object' && error !== null) {
    const code = Object.getOwnPropertyDescriptor(error, 'code')?.value as unknown;
    if (typeof code === 'string' && code.length > 0) return code as PortFailureCode;
  }
  return 'unknown';
}

/** A Svelte-store-compatible value: `subscribe` runs at once and after every change. */
export interface Readable<T> {
  subscribe(run: (value: T) => void): () => void;
  get(): T;
}

export interface Cell<T> extends Readable<T> {
  set(value: T): void;
}

export function cell<T>(initial: T): Cell<T> {
  let value = initial;
  const runs = new Set<(value: T) => void>();
  return {
    get: () => value,
    set(next) {
      value = next;
      for (const run of [...runs]) run(next);
    },
    subscribe(run) {
      runs.add(run);
      run(value);
      return () => {
        runs.delete(run);
      };
    },
  };
}
