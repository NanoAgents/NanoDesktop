/**
 * The message footer actions of a cloud conversation, with the rules of the
 * web footer
 * (`HermesConversationMessageControls.ControlsFor`, `Home.Chat.cs`,
 * `Home.Branch.cs`):
 *
 * - user, assistant, error and stopped messages have controls; the last one
 *   has none while a message is being sent;
 * - copy: a user or assistant message with text;
 * - edit: a user message with text, not while sending; its text goes back
 *   into the composer and is sent as a new turn;
 * - branch: when the conversation can branch, for a user or assistant
 *   message the server numbered; disabled while another branch is pending,
 *   busy on the message being branched;
 * - refresh: the last message, when its reply was interrupted;
 * - repeat: otherwise the last assistant, error or stopped message that was
 *   delivered, when a reply can start; it sends the last own question again
 *   as a new turn (the runtime cannot cut its history), never replacing the
 *   earlier answer.
 *
 * A control id is bound to the exact message value: a changed message gets
 * a new id and an id is never given to another message. `resolve` applies
 * the same rules again, so a stale id or a disabled action does nothing.
 */
import type { ConversationMessageAction, ConversationMessageControls } from '../../../../../contracts/conversation-presentation-v1';

export interface ControlItem {
  /** The presentation block of the message. */
  readonly blockId: string;
  /** Runtime-defined; `user`, `assistant`, `error` and `stopped` have controls. */
  readonly kind: string;
  readonly text: string;
  /** The server's message id (the branch point); `null` when the server did not number it. */
  readonly messageId: number | null;
  readonly interrupted: boolean;
  /** The send of this message is not known to have reached the server. */
  readonly undelivered: boolean;
}

export interface ControlOptions {
  readonly sending: boolean;
  /** Chat is available and no reply runs (the caller's rule); a last own question is required too. */
  readonly replyCanStart: boolean;
  /** The conversation is a saved session the owner may branch. */
  readonly canBranch: boolean;
  readonly branchingBlockId: string | null;
  readonly copiedBlockId: string | null;
}

export type ControlIntent =
  | { readonly kind: 'copy'; readonly text: string }
  | { readonly kind: 'edit'; readonly text: string }
  | { readonly kind: 'branch'; readonly blockId: string; readonly messageId: number }
  | { readonly kind: 'repeat'; readonly prompt: string }
  | { readonly kind: 'refresh' };

const CONTROLLED = new Set(['user', 'assistant', 'error', 'stopped']);
const hasText = (text: string) => text.trim().length > 0;

/** The text "repeat" sends: the last own question with text, trimmed. */
export function lastUserPrompt(items: readonly ControlItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === 'user' && hasText(item.text)) return item.text.trim();
  }
  return null;
}

function actionsFor(item: ControlItem, last: boolean, options: ControlOptions, prompt: string | null): ConversationMessageControls['actions'] | undefined {
  if (!CONTROLLED.has(item.kind) || (options.sending && last)) return undefined;
  const actions: ConversationMessageControls['actions'] = [];
  const talk = item.kind === 'user' || item.kind === 'assistant';
  if (talk && hasText(item.text)) actions.push({ kind: 'copy' });
  if (item.kind === 'user' && hasText(item.text) && !options.sending) actions.push({ kind: 'edit' });
  if (options.canBranch && talk && item.messageId !== null) {
    actions.push({ kind: 'branch', disabled: options.branchingBlockId !== null, busy: options.branchingBlockId === item.blockId });
  }
  if (last && item.interrupted) actions.push({ kind: 'refresh' });
  else if (last && (item.kind === 'assistant' || item.kind === 'error' || item.kind === 'stopped') && !item.undelivered
    && options.replyCanStart && prompt !== null) actions.push({ kind: 'repeat' });
  return actions;
}

export interface MessageControls {
  controlsFor(items: readonly ControlItem[], options: ControlOptions): ConversationMessageControls[];
  /** What `action` of `controlId` does now, or undefined when the rules no longer offer it. */
  resolve(controlId: string, action: ConversationMessageAction, items: readonly ControlItem[], options: ControlOptions): ControlIntent | undefined;
}

export function createMessageControls(): MessageControls {
  // One id per exact message value, never reused: a counter, not a hash.
  const ids = new Map<string, string>();
  let next = 0;
  const idOf = (item: ControlItem) => {
    const value = JSON.stringify([item.blockId, item.kind, item.text, item.messageId, item.interrupted, item.undelivered]);
    let id = ids.get(value);
    if (id === undefined) {
      next += 1;
      id = `message-control:${next}`;
      ids.set(value, id);
    }
    return id;
  };

  function controlsFor(items: readonly ControlItem[], options: ControlOptions): ConversationMessageControls[] {
    const prompt = lastUserPrompt(items);
    const result: ConversationMessageControls[] = [];
    items.forEach((item, index) => {
      const actions = actionsFor(item, index === items.length - 1, options, prompt);
      if (actions === undefined) return;
      result.push({ id: idOf(item), blockId: item.blockId, actions, copied: options.copiedBlockId === item.blockId });
    });
    return result;
  }

  return {
    controlsFor,
    resolve(controlId, action, items, options) {
      const index = items.findIndex((item) => ids.get(JSON.stringify([item.blockId, item.kind, item.text, item.messageId, item.interrupted, item.undelivered])) === controlId);
      if (index < 0) return undefined;
      const item = items[index];
      const prompt = lastUserPrompt(items);
      const offered = actionsFor(item, index === items.length - 1, options, prompt)?.find((entry) => entry.kind === action);
      if (offered === undefined || offered.disabled === true || offered.busy === true) return undefined;
      switch (action) {
        case 'copy':
          return { kind: 'copy', text: item.text };
        case 'edit':
          return { kind: 'edit', text: item.text };
        case 'branch':
          return item.messageId === null ? undefined : { kind: 'branch', blockId: item.blockId, messageId: item.messageId };
        case 'repeat':
          return prompt === null ? undefined : { kind: 'repeat', prompt };
        case 'refresh':
          return { kind: 'refresh' };
      }
    },
  };
}
