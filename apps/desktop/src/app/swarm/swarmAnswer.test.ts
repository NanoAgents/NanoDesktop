import { describe, expect, it } from 'vitest';
import type { TimelineBlock } from '../../host-api/types';
import { readableAnswer, readableBlocks } from './swarmAnswer';

const t = (key: string): string => key;
const read = (text: string): string => readableAnswer(text, t);

describe('readableAnswer', () => {
  const plan = 'Two tasks.\n```json\n{"tasks":[{"title":"People","brief":"Line\\n\\nThe *.js files"},{"title":"Read {item}","brief":"b","items":["a.ts","b.ts"]}]}\n```';

  it('shows the lead’s words and the tasks by name', () => {
    expect(read(plan)).toBe('Two tasks.\n\n1. People\n2. Read a.ts\n3. Read b.ts');
    expect(read('{"reply":"On it","tasks":[{"title":"Fix *it*","brief":"c"}]}')).toBe('On it\n\n1. Fix \\*it\\*');
  });

  it('never shows JSON while the answer arrives, once its first key is there', () => {
    const answer = '{"reply":"On \\"it\\" \\u0416","tasks":[{"title":"People","brief":"a {b} [c]"},{"title":"Arms","brief":"d"}]}';
    for (let end = 9; end <= answer.length; end += 1) expect(read(answer.slice(0, end)), answer.slice(0, end)).not.toMatch(/[{}[\]]|brief|"tasks/u);
    expect(read('{"reply":"On i')).toBe('On i');
    expect(read('{"tasks":[{"title":"People","brief":"long te')).toBe('1. People');
  });

  it('shows a reviewer’s decision', () => {
    expect(read('Checked.\n{"pass":true}')).toBe('Checked.\n\nAccepted');
    expect(read('{"pass":false,"reason":"No test"}')).toBe('No test');
  });

  it('leaves every other text as it is written', () => {
    for (const text of ['Plain answer', '{"answer":42}', 'See {this}', '{"tasks": oops}}']) expect(read(text)).toBe(text);
  });

  it('keeps unchanged blocks', () => {
    const blocks: TimelineBlock[] = [
      { id: 'a', kind: 'assistant', status: 'complete', text: '{"pass":true}' },
      { id: 'b', kind: 'user', status: 'complete', text: '{"pass":true}' },
    ];
    const first = readableBlocks(blocks, t);
    expect(first.map((block) => block.text)).toEqual(['Accepted', '{"pass":true}']);
    expect(readableBlocks(blocks, t)[0]).toBe(first[0]);
  });
});
