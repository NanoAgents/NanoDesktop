import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NanoCloudHistoryMessageV1 } from '../../host-api/nanoCloudWire';
import { hostFence } from '../../shared/location/workLocation';
import { CloudDrafts, NEW_CONVERSATION } from './cloudDrafts';
import { CloudLiveReply } from './cloudLiveReply';
import { cloudApproval, historyBlocks, liveBlocks, type CloudCopy } from './cloudPresentation';

const COPY: CloudCopy = { attachmentUnavailable: 'Unavailable', working: 'Working…', failed: 'Failed', stopped: 'Stopped' };

function message(role: string, content: string, extra: Partial<NanoCloudHistoryMessageV1> = {}): NanoCloudHistoryMessageV1 {
  return { id: null, role, content, reasoning: null, timestampUtc: null, finishReason: null, toolName: null, toolSteps: [], attachments: [], ...extra };
}

describe('cloud history presentation', () => {
  it('maps the transcript as the web does, with the generic presentation for an unknown role', () => {
    const { blocks, attachments } = historyBlocks(
      [
        message('user', 'Question', { id: 1 }),
        message('system', 'Runtime prompt', { id: 2 }),
        message('assistant', 'Let me look.', { id: 3, finishReason: 'tool_calls', reasoning: 'Thinking it over' }),
        message('tool', 'raw tool output', { id: 4 }),
        message('assistant', 'Answer', { id: 5, toolSteps: [{ id: 's1', name: 'web_search', label: 'Search', result: 'Found', failed: false }] }),
        message('assistant', 'Picture', { id: 6, attachments: [{ type: 'image', name: 'map.png', mimeType: 'image/png', caption: null }] }),
        message('critic', 'A runtime role this version does not know', { id: 7 }),
        message('assistant', '   ', { id: 8 }),
      ],
      0,
      COPY,
    );
    expect(blocks.map((block) => [block.kind, block.text ?? block.title])).toEqual([
      ['user', 'Question'],
      ['thinking', 'Thinking it over'],
      ['thinking', 'Let me look.'],
      ['assistant', 'Answer'],
      ['tool', 'Found'],
      ['assistant', 'Picture'],
      ['unknown', 'A runtime role this version does not know'],
    ]);
    expect(blocks.find((block) => block.kind === 'unknown')).toMatchObject({ fallback: true, label: 'critic' });
    expect(attachments).toEqual([
      expect.objectContaining({ label: 'map.png', presentation: 'image', unavailable: true, openable: false, downloadable: false, detail: 'Unavailable' }),
    ]);
    expect(new Set(blocks.map((block) => block.id)).size).toBe(blocks.length);
  });

  it('shows a message repeated across a page boundary once, keyed by position without an id', () => {
    const page = [message('user', 'Same'), message('user', 'Same')];
    expect(historyBlocks(page, 10, COPY).blocks).toHaveLength(2);
    const repeated = [message('user', 'Once', { id: 9 }), message('user', 'Once', { id: 9 })];
    expect(historyBlocks(repeated, 0, COPY).blocks).toHaveLength(1);
  });

  it('maps a pending approval with no default decision', () => {
    expect(cloudApproval({ requestId: 'apr-1', kind: 'command', command: 'echo synthetic', description: 'Runs a command.', timeoutSeconds: 30, expiresAtUtc: null, outcome: null }, 'cs-1')).toEqual({
      id: 'apr-1',
      sessionId: 'cs-1',
      kind: 'command',
      title: 'echo synthetic',
      description: 'Runs a command.',
      decisions: ['deny', 'approve-once'],
      timeoutMs: 30_000,
    });
    expect(cloudApproval({ requestId: 'apr-2', kind: 'tool', command: null, description: 'Use a tool', timeoutSeconds: null, expiresAtUtc: null, outcome: null }, 'cs-1')).toMatchObject({ kind: 'permission', title: 'Use a tool', description: '' });
  });

  it('shows the live turn on top: the sent message, notes, the streaming answer and its end', () => {
    const reply = new CloudLiveReply();
    reply.addText('Let me check. ');
    reply.closeOpenSegment();
    reply.addText('It is');
    // A snapshot repeats everything received so far; only its new part is added.
    reply.addText('Let me check. It is sunny.');
    const view = { turnId: 't1', userText: 'Weather?', replies: reply.replies, steps: [], attachments: [], running: true, progress: true, failed: false, stopped: false };
    expect(liveBlocks(view, COPY).blocks.map((block) => [block.kind, block.text, block.status])).toEqual([
      ['user', 'Weather?', 'complete'],
      ['thinking', 'Let me check. ', 'complete'],
      ['assistant', 'It is sunny.', 'streaming'],
    ]);
    expect(liveBlocks({ ...view, replies: [], running: true }, COPY).blocks.at(-1)).toMatchObject({ kind: 'thinking', text: 'Working…', status: 'streaming' });
    expect(liveBlocks({ ...view, replies: [], running: false, stopped: true }, COPY).blocks.at(-1)).toMatchObject({ kind: 'assistant', text: 'Stopped', status: 'interrupted' });
    expect(liveBlocks({ ...view, running: false, failed: true }, COPY).blocks.at(-1)).toMatchObject({ kind: 'error', text: 'Failed' });
  });
});

describe('cloud live reply', () => {
  it('adds only the new part of a snapshot and keeps a delta stream', () => {
    const reply = new CloudLiveReply();
    reply.addText('Hello');
    reply.addText('Hello, world');
    reply.addText('!');
    expect(reply.replies.map((item) => item.text)).toEqual(['Hello, world!']);
  });

  it('a final answer text replaces the open reply; a separate final text after a note is its own reply', () => {
    const answer = new CloudLiveReply();
    answer.addText('Draft');
    answer.complete('Note and Final', 'Final');
    expect(answer.replies.map((item) => [item.text, item.closed])).toEqual([['Final', false]]);

    const separate = new CloudLiveReply();
    separate.addText('Checking first.');
    separate.closeOpenSegment();
    separate.complete('The result.', null);
    expect(separate.replies.map((item) => [item.text, item.closed])).toEqual([
      ['Checking first.', true],
      ['The result.', false],
    ]);

    const media = new CloudLiveReply();
    media.addText('Here it is.\nMEDIA: file.png');
    media.complete('Here it is.', null);
    expect(media.replies.map((item) => item.text)).toEqual(['Here it is.']);
  });

  it('a blank reply is no reply', () => {
    const reply = new CloudLiveReply();
    reply.addText('   ');
    reply.closeOpenSegment();
    reply.complete(null, null);
    expect(reply.replies).toEqual([]);
  });
});

const LOCATION = { kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' } as const;
const STAMP_1 = 'prsStamp00000000000001';
const STAMP_2 = 'prsStamp00000000000002';
const STAMP_3 = 'prsStamp00000000000003';
const OWNER = hostFence(LOCATION, 1, STAMP_1);
const KEY = `piui.location.v1:cloud.drafts:${OWNER.location}`;

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

describe('cloud drafts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps a draft under its stable owner and rebinds it to a new generation of that owner', async () => {
    const drafts = new CloudDrafts();
    expect(() => drafts.bind({ location: OWNER.location, accountGeneration: 1 }), 'an unstamped cloud fence is refused').toThrow(TypeError);
    drafts.bind(OWNER);
    expect(drafts.set(OWNER, NEW_CONVERSATION, 'Hello')).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(localStorage.getItem(KEY)).toBe('{"new":"Hello"}');

    const next = hostFence(LOCATION, 2, STAMP_2);
    drafts.bind(next);
    expect(drafts.get(next, NEW_CONVERSATION)).toBe('Hello');
    expect(drafts.get(OWNER, NEW_CONVERSATION), 'the ended generation reads nothing').toBe('');
    expect(drafts.set(OWNER, NEW_CONVERSATION, 'Late'), 'the ended generation writes nothing').toBe(false);
    expect(drafts.get(next, NEW_CONVERSATION)).toBe('Hello');

    const rotated = hostFence(LOCATION, 2, STAMP_3);
    drafts.bind(rotated);
    expect(drafts.get(rotated, NEW_CONVERSATION)).toBe('Hello');
    expect(drafts.get(next, NEW_CONVERSATION), 'the ended custody stamp reads nothing').toBe('');
    expect(drafts.set(next, NEW_CONVERSATION, 'Stale'), 'the ended custody stamp writes nothing').toBe(false);
    expect(localStorage.getItem(KEY)).not.toContain(STAMP_1);
    expect(localStorage.getItem(KEY)).not.toContain(STAMP_2);
    expect(localStorage.getItem(KEY)).not.toContain(STAMP_3);
  });

  it('clears an acknowledged draft only when nobody edited it meanwhile', () => {
    const drafts = new CloudDrafts();
    drafts.bind(OWNER);
    drafts.set(OWNER, 'cs-1', 'Send me');
    const acknowledge = drafts.captureAcknowledgement(OWNER, 'cs-1');
    drafts.set(OWNER, 'cs-1', 'Send me');
    acknowledge();
    expect(drafts.get(OWNER, 'cs-1')).toBe('Send me');
    const second = drafts.captureAcknowledgement(OWNER, 'cs-1');
    second();
    expect(drafts.get(OWNER, 'cs-1')).toBe('');
  });

  it('sign-out teardown forgets drafts in memory and cancels a pending write; what is stored is left to the account cleanup', async () => {
    const drafts = new CloudDrafts();
    drafts.bind(OWNER);
    drafts.set(OWNER, NEW_CONVERSATION, 'Saved');
    drafts.flush();
    drafts.set(OWNER, NEW_CONVERSATION, 'Pending');
    drafts.forgetAll();
    await vi.advanceTimersByTimeAsync(1_000);
    // The pending text is never written, and the stored drafts are not deleted by the teardown.
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({ [NEW_CONVERSATION]: 'Saved' });
    expect(drafts.get(OWNER, NEW_CONVERSATION)).toBe('');
    expect(drafts.set(OWNER, NEW_CONVERSATION, 'Late'), 'nothing is bound after the teardown').toBe(false);
  });

  it('an ordinary unbind writes the pending draft at once', () => {
    const drafts = new CloudDrafts();
    drafts.bind(OWNER);
    drafts.set(OWNER, NEW_CONVERSATION, 'Typed just now');
    drafts.unbind();
    expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')).toEqual({ [NEW_CONVERSATION]: 'Typed just now' });
  });
});
