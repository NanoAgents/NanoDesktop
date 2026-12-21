import { describe, expect, it } from 'vitest';
import { DICTATION_ERROR_COPY } from './dictation';
import { PendingRecordings, partOf, type PendingRecording } from './dictationPendingStore.svelte';
import { retryPending } from './dictationRetry';
import type { DictationTransport } from './dictationSession.svelte';

const SCOPE = 'chat:1';
const NOW = 5_000_000;

function segment(part: number, patch: Partial<PendingRecording> = {}): PendingRecording {
  return { id: 'long', scope: SCOPE, part, blob: new Blob([new Uint8Array([part + 1])], { type: 'audio/webm' }), mimeType: 'audio/webm', durationMs: 300_000, createdAt: NOW, reason: 'unsent', ...patch };
}

async function filled(count: number): Promise<PendingRecordings> {
  const pending = new PendingRecordings(undefined, () => NOW);
  for (let part = 0; part < count; part += 1) await pending.put(segment(part));
  return pending;
}

/** Answers by the first byte of the clip: `answers[part]`, an Error to fail with. */
function transportOf(answers: readonly (string | Error)[], log: number[] = []): DictationTransport {
  return {
    dictate: async (request) => {
      const part = Buffer.from(request.audioBase64, 'base64')[0]! - 1;
      log.push(part);
      const answer = answers[part] ?? '';
      if (answer instanceof Error) throw { code: 'credits-exhausted' };
      return { text: answer };
    },
  };
}

const run = (pending: PendingRecordings, over: Partial<Parameters<typeof retryPending>[0]> = {}) =>
  retryPending({
    pending,
    scope: SCOPE,
    id: 'long',
    transport: () => transportOf(['one', 'two', 'three']),
    maxBytes: () => undefined,
    canSend: () => true,
    canDeliver: () => true,
    onText: () => undefined,
    pause: async () => undefined,
    ...over,
  });

describe('retrying a recording of several segments', () => {
  it('sends the segments in order, puts the words in and leaves nothing behind', async () => {
    const pending = await filled(3);
    const words: string[] = [];
    const sent: number[] = [];
    await expect(run(pending, { transport: () => transportOf(['one', 'two', 'three'], sent), onText: (text) => void words.push(text) })).resolves.toEqual({ kind: 'done' });
    expect(sent).toEqual([0, 1, 2]);
    expect(words).toEqual(['one', 'two', 'three']);
    expect(pending.get(SCOPE)).toBeUndefined();
  });

  it('stops at the first failure, records why and keeps that segment and the ones after it', async () => {
    const pending = await filled(3);
    const sent: number[] = [];
    const result = await run(pending, { transport: () => transportOf(['one', new Error('down'), 'three'], sent) });
    expect(result).toEqual({ kind: 'failed', error: 'You are out of Nano credits.' });
    expect(sent).toEqual([0, 1]);
    expect(pending.segments(SCOPE).map(partOf)).toEqual([1, 2]);
    expect(pending.get(SCOPE)).toMatchObject({ reason: 'failed', error: 'You are out of Nano credits.' });
  });

  it('asks again before every segment whether it may go on, and uploads nothing once it may not', async () => {
    const pending = await filled(3);
    let allowed = true;
    const sent: number[] = [];
    const result = await run(pending, {
      transport: () => transportOf(['one', 'two', 'three'], sent),
      // The composer goes away while the first words are put in.
      onText: () => void (allowed = false),
      canSend: () => allowed,
      canDeliver: () => allowed,
    });
    expect(result).toEqual({ kind: 'stopped' });
    expect(sent).toEqual([0]);
    expect(pending.segments(SCOPE).map(partOf)).toEqual([1, 2]);
  });

  it('puts in words already transcribed when the source goes away during the upload, and sends nothing after them', async () => {
    const pending = await filled(2);
    let available = true;
    const sent: number[] = [];
    const words: string[] = [];
    const transport = transportOf(['one', 'two'], sent);
    const result = await run(pending, {
      transport: () => ({
        dictate: async (request) => {
          const answer = await transport.dictate(request);
          // The plan ran out while this segment was being transcribed.
          available = false;
          return answer;
        },
      }),
      canSend: () => available,
      onText: (text) => void words.push(text),
    });
    expect(result).toEqual({ kind: 'stopped' });
    expect(words).toEqual(['one']);
    expect(sent).toEqual([0]);
    expect(pending.segments(SCOPE).map(partOf)).toEqual([1]);
  });

  it('uploads nothing when it may not go on from the start', async () => {
    const pending = await filled(2);
    const sent: number[] = [];
    await expect(run(pending, { transport: () => transportOf(['one', 'two'], sent), canSend: () => false })).resolves.toEqual({ kind: 'stopped' });
    expect(sent).toEqual([]);
    expect(pending.segments(SCOPE)).toHaveLength(2);
  });

  it('takes the source that is active for each segment, not the one of the first', async () => {
    const pending = await filled(3);
    const used: string[] = [];
    let active = 'nano';
    await run(pending, {
      transport: () => {
        const source = active;
        return {
          dictate: async () => {
            used.push(source);
            // The person changes the source during the first upload.
            active = 'groq';
            return { text: 'words' };
          },
        };
      },
    });
    expect(used).toEqual(['nano', 'groq', 'groq']);
  });

  it('stops when the words could not be put in, and keeps the segment', async () => {
    const pending = await filled(2);
    await expect(run(pending, { onText: () => false })).resolves.toEqual({ kind: 'stopped' });
    expect(pending.segments(SCOPE).map(partOf)).toEqual([0, 1]);
  });

  it('stops when the recording was deleted or replaced meanwhile', async () => {
    const pending = await filled(2);
    const sent: number[] = [];
    const result = await run(pending, {
      transport: () => transportOf(['one', 'two'], sent),
      onText: () => void pending.remove(SCOPE),
    });
    expect(result).toEqual({ kind: 'stopped' });
    expect(sent).toEqual([0]);
  });

  it('does not keep silence behind words, whether it came before them or after', async () => {
    const pending = await filled(4);
    const result = await run(pending, { transport: () => transportOf(['', 'words', '', 'more']) });
    expect(result).toEqual({ kind: 'done' });
    expect(pending.get(SCOPE)).toBeUndefined();
  });

  it('does not leave the silent segments in front of one that failed', async () => {
    const pending = await filled(3);
    const result = await run(pending, { transport: () => transportOf(['', 'words', new Error('down')]) });
    expect(result.kind).toBe('failed');
    expect(pending.segments(SCOPE).map(partOf)).toEqual([2]);
  });

  it('reports a recording with no words at all, and keeps every segment as heard nothing', async () => {
    const pending = await filled(2);
    const result = await run(pending, { transport: () => transportOf(['', '  ']) });
    expect(result).toEqual({ kind: 'failed', error: DICTATION_ERROR_COPY.empty });
    expect(pending.segments(SCOPE).map((item) => item.reason)).toEqual(['empty', 'empty']);
  });
});
