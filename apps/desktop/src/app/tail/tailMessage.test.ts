import { describe, expect, it } from 'vitest';
import { TAIL_MESSAGE_PREFIX_V1 } from '../../../../../contracts/chat-tail-v1';
import { buildMessageControls, messageText } from '../branch/messageActions';
import { keepNote, serviceMessage, withNote, withoutNote } from './tailMessage';

describe('messages of the next steps', () => {
  const steps = [{ kind: 'check' as const, command: 'pnpm test' }, { kind: 'commit' as const }];

  it('adds one closing line for the agent and takes it off again', () => {
    const sent = withNote('Do it, then commit', steps);
    expect(sent).toMatch(/^Do it, then commit\n\n\[Nano Desktop .*: check, commit\]$/);
    expect(withoutNote(sent)).toBe('Do it, then commit');
    expect(withNote('Plain', undefined)).toBe('Plain');
  });

  it('keeps the images listed after the note, and the note of an edited message', () => {
    const sent = withNote('Look', steps);
    expect(withoutNote(`${sent}\n[image]\n[image]`)).toBe('Look\n[image]\n[image]');
    expect(keepNote(sent, 'Look here')).toBe(withNote('Look here', steps));
    expect(keepNote('Plain', 'Other')).toBe('Other');
  });

  it('keeps a message that only quotes the note', () => {
    const quoted = `${withNote('A', steps)} is what it wrote`;
    expect(withoutNote(quoted)).toBe(quoted);
  });

  it('copies and edits the person’s words without the note', async () => {
    expect(await messageText({ id: 'a', kind: 'user', text: withNote('Mine', steps) })).toBe('Mine');
  });

  it('names an application message and offers nothing on it', () => {
    const text = `${TAIL_MESSAGE_PREFIX_V1}\n\nCommit the work of this task.`;
    expect(serviceMessage(text)).toEqual({ title: 'Commit', body: 'Commit the work of this task.' });
    expect(serviceMessage('Commit the work')).toBeUndefined();
    expect(buildMessageControls([{ id: 'u', kind: 'user', status: 'complete', text }] as never)).toEqual([]);
  });
});
