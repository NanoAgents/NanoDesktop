import { describe, expect, it } from 'vitest';
import { limitReset, limitText, resetTime } from './usageLimit';

const RESET = '2026-12-24T15:00:00.000Z';
const block = (kind: string, status = 'complete', text = '') =>
  ({ kind, label: kind === 'custom' ? 'Usage limit' : 'x', status, text }) as Parameters<typeof limitReset>[0]['blocks'][number];
const limit = block('custom', 'failed', `A Codex usage limit prevents this turn. It resets at ${RESET}.`);
const chat = (blocks: ReturnType<typeof block>[], status = 'idle') => ({ session: { status }, blocks });

describe('usage limit of a chat', () => {
  it('is the one that stopped the last turn', () => {
    expect(limitReset(chat([block('user'), limit]))).toBe(Date.parse(RESET));
    expect(limitReset(chat([block('user'), limit, block('error')]))).toBe(Date.parse(RESET));
    expect(limitReset(chat([block('user'), limit, block('user'), block('assistant')]))).toBeUndefined();
    expect(limitReset(chat([block('user'), limit], 'running'))).toBeUndefined();
  });

  it('is not a warning, and not one without a time', () => {
    expect(limitReset(chat([block('user'), block('custom', 'complete', limit.text ?? '')]))).toBeUndefined();
    expect(limitReset(chat([block('user'), block('custom', 'failed', 'A Codex usage limit prevents this turn.')]))).toBeUndefined();
  });

  it('is told in local time, with the date only on another day', () => {
    const at = new Date(2026, 11, 28, 15, 5).getTime();
    expect(resetTime(at, at - 60_000, 'en')).toBe('15:05');
    expect(resetTime(at, at - 3 * 86_400_000, 'en')).toBe('28 Dec, 15:05');
    const said = limitText(limit.text ?? '', 'en', (key, values = []) => key.replace('{0}', String(values[0])));
    expect(said).not.toContain('2026-12-24T');
    expect(said).toMatch(/^A Codex usage limit prevents this turn\. It resets at .*\d\d:\d\d\.$/);
    expect(limitText('A future sentence.', 'en', (key) => key)).toBe('A future sentence.');
  });
});
