import { CHAT_DOCUMENTS_ROUTE, type ChatDocumentCommand, type ChatDocumentResult } from '../../../../../contracts/chat-documents-v1';
import { demoDocx, demoXlsx } from '../../lib/ooxml/fixtures';
import { demoFiles } from './chatFilesFake';
import { workspaceFailure } from './labErrors';
import { requireRecord } from './labGuards';
import type { LabHandlers } from './labHandlers';
import { isUuid } from './labRandom';
import { decodeArgument, tagged, string } from './labSchema';
import { verifiedProject, type LabState } from './labState';
import type { LabSessions } from './sessionRuntime';

/**
 * Chat documents v1 (ADR-116) for the UI Lab: the demo chat's `.docx` and `.xlsx` live in memory, with the
 * host's revision check. No file is read or written.
 */
const schema = tagged('type', {
  read: { sessionId: string, fileId: string },
  write: { sessionId: string, fileId: string, revision: string, data: string },
});

const stored = new WeakMap<LabState, Map<string, Uint8Array>>();

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));

async function revisionOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function chatDocument(runtime: LabSessions, command: ChatDocumentCommand): Promise<ChatDocumentResult> {
  const { state } = runtime;
  if (state.safeMode) throw workspaceFailure('SAFE_MODE');
  if (!isUuid(command.sessionId) || !isUuid(command.fileId)) throw workspaceFailure('INVALID_ARGUMENT');
  verifiedProject(state, requireRecord(state, command.sessionId).workspaceId, true);
  const { sessionId, fileId } = command;
  const file = demoFiles(state, sessionId).find((candidate) => candidate.file.id === fileId)?.file;
  if (!file) throw workspaceFailure('CHAT_FILE_UNAVAILABLE');
  const files = stored.get(state) ?? new Map<string, Uint8Array>();
  stored.set(state, files);
  let bytes = files.get(fileId);
  if (!bytes) {
    if (file.name.endsWith('.docx')) bytes = demoDocx();
    else if (file.name.endsWith('.xlsx')) bytes = demoXlsx();
    else throw workspaceFailure('CHAT_DOCUMENT_UNSUPPORTED');
    files.set(fileId, bytes);
  }
  if (command.type === 'read') {
    return { type: 'document', protocol: 1, sessionId, fileId, revision: await revisionOf(bytes), data: toBase64(bytes) };
  }
  if ((await revisionOf(bytes)) !== command.revision) throw workspaceFailure('CHAT_DOCUMENT_CHANGED');
  const written = Uint8Array.from(atob(command.data), (character) => character.charCodeAt(0));
  files.set(fileId, written);
  return { type: 'written', protocol: 1, sessionId, fileId, revision: await revisionOf(written) };
}

export function chatDocumentsHandlers(runtime: LabSessions): LabHandlers {
  return {
    [CHAT_DOCUMENTS_ROUTE]: (args) => chatDocument(runtime, decodeArgument<ChatDocumentCommand>(args, 'command', schema)),
  };
}
