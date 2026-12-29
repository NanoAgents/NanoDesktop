import { hostInvoke } from './transport';
import { workspaceError } from './workspaceClient';
import {
  CHAT_DOCUMENTS_ROUTE,
  type ChatDocumentCommand,
  type ChatDocumentResult,
} from '../../../../contracts/chat-documents-v1';

export type * from '../../../../contracts/chat-documents-v1';
export { CHAT_DOCUMENTS_ROUTE, CHAT_DOCUMENT_MAX_BYTES } from '../../../../contracts/chat-documents-v1';

export const CHAT_DOCUMENT_ERRORS: Readonly<Record<string, string>> = {
  CHAT_FILE_UNAVAILABLE: 'This file is no longer available.',
  CHAT_FILE_FAILED: 'The file action could not be completed.',
  CHAT_DOCUMENT_UNSUPPORTED: 'This document cannot be shown.',
  CHAT_DOCUMENT_CHANGED: 'The file changed. Check it and decide again.',
};

const REVISION = /^[0-9a-f]{64}$/;

export function decodeChatDocumentResult(command: ChatDocumentCommand, value: unknown): ChatDocumentResult | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const result = value as Record<string, unknown>;
  if (result.protocol !== 1 || result.sessionId !== command.sessionId || result.fileId !== command.fileId) return undefined;
  if (typeof result.revision !== 'string' || !REVISION.test(result.revision)) return undefined;
  const valid = command.type === 'read'
    ? result.type === 'document' && typeof result.data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(result.data)
    : result.type === 'written';
  return valid ? (value as ChatDocumentResult) : undefined;
}

async function send(command: ChatDocumentCommand): Promise<ChatDocumentResult> {
  let raw: unknown;
  try {
    raw = await hostInvoke<unknown>(CHAT_DOCUMENTS_ROUTE, { command });
  } catch (error) {
    throw workspaceError(error, CHAT_DOCUMENT_ERRORS);
  }
  const result = decodeChatDocumentResult(command, raw);
  if (!result) throw workspaceError(undefined);
  return result;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export async function readChatDocument(sessionId: string, fileId: string): Promise<{ bytes: Uint8Array; revision: string }> {
  const result = await send({ type: 'read', sessionId, fileId });
  if (result.type !== 'document') throw workspaceError(undefined);
  const binary = atob(result.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { bytes, revision: result.revision };
}

/** Returns the revision of the written file. */
export async function writeChatDocument(sessionId: string, fileId: string, revision: string, bytes: Uint8Array): Promise<string> {
  return (await send({ type: 'write', sessionId, fileId, revision, data: toBase64(bytes) })).revision;
}
