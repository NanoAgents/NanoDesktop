import type { NanoCloudErrorCodeV1 } from '../../../../contracts/nano-cloud-v1';
import { NANO_CLOUD_ERROR_COPY } from './nanoCloudErrors';
import { decodeNanoCloudRichError, type NanoCloudRichErrorCodeV1 } from './nanoCloudRichWire';

/**
 * The error codes the Nano cloud rich family adds and their English copy
 * (ADR-084). Pure: no transport and no host singleton,
 * so the browser shell bundles it with the presentation it shares with Desktop.
 */
export type NanoCloudRichClientErrorCode = NanoCloudRichErrorCodeV1 | 'invalid-answer' | 'unknown';

/** English source strings of the codes this contract adds; the locale catalog translates them. */
export const NANO_CLOUD_RICH_ERROR_COPY: Readonly<Record<Exclude<NanoCloudRichErrorCodeV1, NanoCloudErrorCodeV1>, string>> = {
  'turn-busy': 'A reply is still being written in this conversation. Try again when it has finished.',
  'steer-not-accepted': 'Nano cannot take a correction right now. Send it as a new message instead.',
  'session-rejected': 'Nano Cloud cannot do this for this conversation.',
  'attachment-format': 'Nano Cloud does not accept this file type or content.',
  'attachment-count': 'Too many attachments for one message.',
  'attachment-too-large': 'The attachments are too large for one message.',
  'attachment-empty': 'This file is empty.',
  'attachment-pending': 'A file is still uploading. Send when every file is uploaded.',
  'attachment-changed': 'An attached file changed after this message was first sent. Attach it again to send it as a new message.',
  'upload-not-found': 'Nano Cloud no longer has an uploaded file. Upload it again.',
  'upload-gone': 'Nano Cloud dropped the partial upload. Start the upload again.',
  'storage-quota': 'The storage of your profile is full.',
  'file-changed': 'The file changed after you picked it. Pick it again.',
  'file-unavailable': 'Nano Desktop could not read or write the file.',
  'file-not-found': 'This file is no longer available.',
  'handle-unknown': 'This file is no longer available in this window. Pick it again or reload the conversation.',
  'step-pending': 'This file is already being uploaded or sent.',
  'proposal-closed': 'This suggestion was already decided.',
  'linked-limit': 'No further linked conversation can start right now.',
  'linked-disabled': 'Linked conversations are turned off.',
  'linked-not-found': 'This linked conversation is no longer available.',
  'linked-rejected': 'The linked conversation did not take this decision.',
  'dialog-unavailable': 'The system file dialog could not open.',
};

/** The English source string of any code this client reports. */
export function nanoCloudRichErrorCopy(code: NanoCloudRichClientErrorCode): string {
  return Object.hasOwn(NANO_CLOUD_RICH_ERROR_COPY, code)
    ? NANO_CLOUD_RICH_ERROR_COPY[code as keyof typeof NANO_CLOUD_RICH_ERROR_COPY]
    : NANO_CLOUD_ERROR_COPY[code as keyof typeof NANO_CLOUD_ERROR_COPY];
}

export class NanoCloudRichOperationError extends Error {
  constructor(readonly code: NanoCloudRichClientErrorCode) {
    super(nanoCloudRichErrorCopy(code));
    this.name = 'NanoCloudRichOperationError';
  }
}

/** A rejected invoke as a typed error: a host `{ code }` the contract names, else `unknown`. */
export function nanoCloudRichError(cause: unknown): NanoCloudRichOperationError {
  if (cause instanceof NanoCloudRichOperationError) return cause;
  let value: unknown = cause;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = undefined;
    }
  }
  return new NanoCloudRichOperationError(decodeNanoCloudRichError(value)?.code ?? 'unknown');
}
