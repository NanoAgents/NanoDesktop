import {
  NANO_CHAT_TITLE_MAX_CHARS_V1,
  type NanoChatTitleAnswerV1,
  type NanoChatTitleRequestV1,
} from '../../../../contracts/nano-account-v1';
import { nanoAccountError } from './nanoAccountClient';
import { hostInvoke, type HostInvoke } from './transport';

/**
 * Client of `nano_chat_title_v1` (ADR-102). The Rust host picks the Nano mode,
 * builds the prompt and holds every credential; this client sends reply text
 * and validates the answer. A failure is a rejected promise: the caller keeps
 * the current title and shows nothing.
 */
export const NANO_CHAT_TITLE_COMMAND = 'nano_chat_title_v1' as const;

/** The answer exactly as the contract describes it: one line without control characters, at most 80 characters. */
export function decodeChatTitle(value: unknown): NanoChatTitleAnswerV1 | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { title } = value as { title?: unknown };
  if (typeof title !== 'string') return undefined;
  const trimmed = title.trim();
  if (!trimmed || /\p{Cc}/u.test(trimmed) || [...trimmed].length > NANO_CHAT_TITLE_MAX_CHARS_V1) return undefined;
  return { title: trimmed };
}

export interface ChatTitleClient {
  suggest(request: NanoChatTitleRequestV1): Promise<NanoChatTitleAnswerV1>;
}

export function createChatTitleClient(invoke: HostInvoke): ChatTitleClient {
  return {
    suggest: async (request) => {
      let answer: unknown;
      try {
        answer = await invoke<unknown>(NANO_CHAT_TITLE_COMMAND, { request });
      } catch (error) {
        throw nanoAccountError(error);
      }
      const decoded = decodeChatTitle(answer);
      if (!decoded) throw nanoAccountError(undefined);
      return decoded;
    },
  };
}

export const chatTitleHost: ChatTitleClient = createChatTitleClient(hostInvoke);
