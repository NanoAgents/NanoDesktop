import { describe, expect, it } from 'vitest';
import { readTimedCues, unsafeCueText } from './timedCues';

describe('local subtitle review', () => {
  it('keeps the exact shared time range and separate WebVTT voice annotations', () => {
    const source = [
      '\uFEFFWEBVTT demo', '', 'NOTE not speech', '', 'cue-id',
      '02:01.000 --> 02:05.123 align:start',
      '<v.team label-a>Первая строка', 'и ещё одна.</v><v label-b>Next.</v>',
    ].join('\n');
    expect(readTimedCues(source)).toEqual([
      { interval: '02:01.000 – 02:05.123', voice: 'label-a', text: 'Первая строка\nи ещё одна.' },
      { interval: '02:01.000 – 02:05.123', voice: 'label-b', text: 'Next.' },
    ]);
  });

  it('keeps SRT order and punctuation without inferring a speaker from a colon', () => {
    const source = [
      '1', '00:00:00,300 --> 00:00:03,440', 'Speaker 1: check', 'the figures.',
      '', ' ', '', '2', '00:00:03,000 --> 00:00:04,321', 'No deadline.',
    ].join('\r\n');
    expect(readTimedCues(source)).toEqual([
      { interval: '00:00:00,300 – 00:00:03,440', voice: '', text: 'Speaker 1: check\nthe figures.' },
      { interval: '00:00:03,000 – 00:00:04,321', voice: '', text: 'No deadline.' },
    ]);
  });

  it.each([
    '00:04.000 --> 00:04.000\nZero',
    '00:11.001 --> 00:11.000\nBackwards',
    '00:15.000 --> 00:64.200\nOutside the clock',
    '00:15.000 --> 00:16.000\n',
    '00:15.000 --> 00:16.000\nText\n00:16.000 --> 00:17.000\nMissing separator',
    '00:15.000 --> 00:16.000\n<v label>Text</v> unassigned',
    '00:15.000 --> 00:16.000\nDeadline \u061C10-12',
  ])('refuses the entire input when a later cue is malformed or misleading (%#)', (bad) => {
    expect(readTimedCues('WEBVTT\n\n00:00.000 --> 00:01.000\nKeep me\n\n' + bad)).toBeUndefined();
  });

  it('refuses directional controls in editable fields and permits ordinary Unicode joins', () => {
    for (const mark of ['\u061C', '\u200E', '\u200F', '\u202E', '\u2067', '\u0085']) {
      expect(unsafeCueText('10' + mark + '-12')).toBe(true);
    }
    expect(unsafeCueText('10-12 · 👩\u200D💻')).toBe(false);
  });
});
