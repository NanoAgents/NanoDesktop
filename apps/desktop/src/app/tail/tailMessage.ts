import { TAIL_MESSAGE_PREFIX_V1, TAIL_NOTE_PREFIX_V1, type TailStepV1 } from '../../../../../contracts/chat-tail-v1';

/** The last line of a message sent with next steps: it tells the agent to leave them to the application. */
export function withNote(text: string, steps: readonly TailStepV1[] | undefined): string {
  return steps?.length ? `${text}\n\n${TAIL_NOTE_PREFIX_V1} ${steps.map((step) => step.kind).join(', ')}]` : text;
}

/** The person's own words of a message: what the chat shows, copies and names itself after. */
export function withoutNote(text: string): string {
  const at = text.lastIndexOf(TAIL_NOTE_PREFIX_V1);
  // The bridges list a message's images after its last line.
  const rest = at >= 0 ? /^[a-z, ]*\]\s*?((?:\n\[image\])*)\s*$/u.exec(text.slice(at + TAIL_NOTE_PREFIX_V1.length)) : null;
  return rest ? text.slice(0, at).trimEnd() + rest[1]! : text;
}

/** An edited message with the note the queued one was sent with. */
export function keepNote(queued: string, edited: string): string {
  return edited + queued.slice(withoutNote(queued).length);
}

/** The host's messages by their first words (`src-tauri/src/tail/words.rs`). */
const SERVICE: readonly (readonly [string, string])[] = [
  ['The check failed', 'The check failed'],
  ['Reviewers read', 'Reviewers’ remarks'],
  ['Commit the work', 'Commit'],
  ['Open a pull request', 'Pull request'],
  ['Your previous turn stopped', 'Continue'],
];

/** A message the application wrote to the author, or `undefined` for a person's own words. */
export function serviceMessage(text: string): { title: string; body: string } | undefined {
  if (!text.startsWith(TAIL_MESSAGE_PREFIX_V1)) return undefined;
  const body = text.slice(TAIL_MESSAGE_PREFIX_V1.length).trim();
  return { title: SERVICE.find(([start]) => body.startsWith(start))?.[1] ?? 'Next step', body };
}
