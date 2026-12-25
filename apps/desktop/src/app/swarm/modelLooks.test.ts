import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateAvatar } from 'open-bot-avatar';
import { describe, expect, it } from 'vitest';
import type { SwarmModelV2, SwarmRecipeV2 } from '../../../../../contracts/swarm-v2';
import { botParts, castOf } from './bots';
import { BOT_SHAPES } from './botShapes';
import { shapesFor } from './modelLooks';

const list = readFileSync(resolve(__dirname, '../../../../../docs/SWARM_BOTS_RU.md'), 'utf8')
  .split('\n')
  .flatMap((line) => {
    const row = /^\| (.+?) \| `([a-z-]+)` \|/.exec(line);
    return row?.[1] && row[2] ? row[1].split(', ').map((name) => [name, row[2] ?? ''] as const) : [];
  });
const row = (id: string, harness: SwarmModelV2['harness'], name?: string) => ({ id, harness, ...(name ? { model: { id: name, name } } : {}), share: 50 });
const recipe = (over: Partial<SwarmRecipeV2>): SwarmRecipeV2 => ({ work: [], strong: [], check: [], concurrent: 4, attempts: 1, maxTasks: 10, onLimit: 'wait', access: 'read', ...over });

describe('looks of models', () => {
  it('reads the list', () => expect(list.length).toBeGreaterThan(80));
  it.each(list)('%s is a %s', (name, shape) => expect(shapesFor('codex', name)[0]).toBe(shape));

  it.each([...BOT_SHAPES.values()])('$id can be drawn', (shape) => {
    expect(validateAvatar(shape)).toMatchObject({ ok: true });
  });

  it('knows every shape it names and always finds one more', () => {
    for (const [name] of list) for (const shape of shapesFor('pi', name)) expect(BOT_SHAPES.has(shape), shape).toBe(true);
    for (const harness of ['claude-code', 'codex', 'pi', 'nano', 'hermes', 'prime-agent', 'acp:opencode', 'acp:unknown']) expect(BOT_SHAPES.has(shapesFor(harness, undefined)[0] ?? '')).toBe(true);
    expect(shapesFor('pi', 'zebra-9')).toEqual(shapesFor('codex', 'Zebra-9'));
  });

  it('gives two versions of a model two shapes and one model one shape in every role', () => {
    const cast = castOf(recipe({
      lead: row('l', 'claude-code', 'Claude Opus 5.6'),
      work: [row('a', 'codex', 'GPT-6.2-Sol'), row('b', 'codex', 'GPT-6.1-Sol'), row('c', 'codex')],
      check: [row('d', 'claude-code', 'Claude Opus 5.6')],
    }));
    expect([cast('claude-code', 'Claude Opus 5.6'), cast('codex', 'GPT-6.2-Sol'), cast('codex', 'GPT-6.1-Sol'), cast('codex', undefined)]).toEqual(['witch-hat', 'sun', 'burst', 'scroll']);
  });

  it('marks a lead and a reviewer', () => {
    const parts = (role: 'work' | 'lead' | 'check') => botParts({ shape: 'square', color: '#112233', role, face: 'open', turn: 0 }).length;
    expect(parts('lead')).toBe(parts('work') + 1);
    expect(parts('check')).toBe(parts('work') + 2);
    expect(botParts({ shape: 'nobody', color: '#112233', role: 'work', face: 'open', turn: 0 })).toEqual([]);
  });
});
