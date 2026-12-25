import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TAIL_ERROR_COPY } from '../../../app/tail/tails.svelte';
import { translate } from '../language';

describe('Russian copy for next steps', () => {
  it('translates every string the components and the status line show', () => {
    const base = new URL('../../../app/tail/', import.meta.url);
    const keys = new Set<string>();
    for (const name of readdirSync(base).filter((file) => file.endsWith('.svelte') || file === 'tailText.ts')) {
      for (const match of readFileSync(new URL(name, base), 'utf8').matchAll(/\bt\('((?:[^'\\]|\\.)+)'/g)) keys.add(match[1] ?? '');
    }
    expect(keys.size).toBeGreaterThan(40);
    expect([...keys].filter((key) => translate(key, 'ru') === key)).toEqual([]);
  });

  it('translates every refusal', () => {
    expect(Object.values(TAIL_ERROR_COPY).filter((key) => translate(key, 'ru') === key)).toEqual([]);
  });
});
