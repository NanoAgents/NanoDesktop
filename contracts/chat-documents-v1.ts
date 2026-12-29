/**
 * Nano Desktop chat documents v1 (ADR-116): the bytes of a `.docx` or `.xlsx` of a chat for the built-in
 * viewer, and the atomic write of a `.docx` after the person decided its tracked changes. Files are named by the
 * session id and the opaque id of chat files v1 (ADR-074); the same scope, checks and safe mode refusal apply.
 * Unknown fields are rejected.
 */
export const CHAT_DOCUMENTS_PROTOCOL = 1 as const;
export const CHAT_DOCUMENTS_ROUTE = 'workspace_chat_document_v1';
/** Largest document the host reads or writes. */
export const CHAT_DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;

export type ChatDocumentCommand =
  | { type: 'read'; sessionId: string; fileId: string }
  /** `revision` is the one `read` returned: a file changed since then is not overwritten. */
  | { type: 'write'; sessionId: string; fileId: string; revision: string; data: string };

export interface ChatDocumentReadResult {
  type: 'document';
  protocol: 1;
  sessionId: string;
  fileId: string;
  /** SHA-256 of the bytes, lowercase hex. */
  revision: string;
  /** Base64 of the file. */
  data: string;
}

export interface ChatDocumentWrittenResult {
  type: 'written';
  protocol: 1;
  sessionId: string;
  fileId: string;
  revision: string;
}

export type ChatDocumentResult = ChatDocumentReadResult | ChatDocumentWrittenResult;

/**
 * Besides `SAFE_MODE`, `NOT_TRUSTED`, `INVALID_ARGUMENT`, `CHAT_FILE_UNAVAILABLE` and `CHAT_FILE_FAILED`:
 * `CHAT_DOCUMENT_UNSUPPORTED` (not a `.docx`/`.xlsx` package, encrypted, or too large) and
 * `CHAT_DOCUMENT_CHANGED` (the file differs from `revision`).
 */
export type ChatDocumentErrorCode = 'CHAT_DOCUMENT_UNSUPPORTED' | 'CHAT_DOCUMENT_CHANGED';
