import { describe, expect, it } from 'vitest';
import { createTailClient, decodeTailChanged, decodeTailResult, TailOperationError, type TailV1 } from './tailClient';

const tail: TailV1 = {
  sessionId: 's', revision: 1, state: 'running', step: 1, round: 1, activity: 'reviewing', startedAt: '2026-12-25T10:00:00Z',
  steps: [{ kind: 'check', command: 'pnpm test' }, { kind: 'review', reviewers: [{ harness: 'codex', model: { provider: '', id: 'sol' } }] }],
  reviews: [{ reviewer: { harness: 'codex' }, state: 'running', sessionId: 'r' }],
};
const listen = async (): Promise<() => void> => () => undefined;

describe('tail client', () => {
  it('decodes what the host may send', () => {
    expect(decodeTailResult({ type: 'tail', sessionId: 's', tail })).toEqual({ type: 'tail', sessionId: 's', tail });
    expect(decodeTailResult({ type: 'tail', sessionId: 's' })).toEqual({ type: 'tail', sessionId: 's' });
    expect(decodeTailResult({ type: 'project', project: { workspaceId: 'w', checks: ['pnpm test'] } })).toBeDefined();
    expect(decodeTailChanged({ sessionId: 's', tail })).toEqual({ sessionId: 's', tail });
  });

  it('drops anything the contract does not allow', () => {
    const broken: unknown[] = [
      { ...tail, state: 'resting' },
      { ...tail, sessionId: 'other' },
      { ...tail, steps: [...tail.steps].reverse() },
      { ...tail, steps: [{ kind: 'check', command: ' ' }] },
      { ...tail, step: 3 },
      { ...tail, reason: 'mood' },
      { ...tail, startedAt: 'yesterday' },
      { ...tail, reviews: [{ reviewer: { harness: 'codex' }, state: 'sleeping' }] },
    ];
    for (const value of broken) {
      expect(decodeTailResult({ type: 'tail', sessionId: 's', tail: value })).toBeUndefined();
      expect(decodeTailChanged({ sessionId: 's', tail: value })).toBeUndefined();
    }
  });

  it('refuses an answer about something else and keeps coded refusals', async () => {
    const wrong = createTailClient(async <T>() => ({ type: 'tail', sessionId: 'other' }) as T, listen);
    await expect(wrong.request({ op: 'get', sessionId: 's' })).rejects.toMatchObject({ code: 'unavailable' });
    const refused = createTailClient(async () => { throw { code: 'no-git', message: 'No git.' }; }, listen);
    await expect(refused.request({ op: 'pause', sessionId: 's' })).rejects.toEqual(new TailOperationError('no-git', 'No git.'));
    const crashed = createTailClient(async () => { throw 'panic at /home/x'; }, listen);
    await expect(crashed.request({ op: 'list' })).rejects.toMatchObject({ code: 'unavailable', message: 'Next steps are unavailable right now.' });
  });
});
