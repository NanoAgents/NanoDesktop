import { describe, expect, it } from 'vitest';
import { accessFits, defaultRecipe, hasExtras, itemLines, newRow, recipeKey, rememberRecipe, restoreRecipe, splitsWork, SWARM_RECIPE_MEMORY_KEY, withAccess } from './recipe';

describe('swarm recipe', () => {
  it('starts on the preferred harness, else in the fixed order', () => {
    expect(defaultRecipe(['pi', 'codex'], 'pi').work).toMatchObject([{ harness: 'pi', share: 100 }]);
    expect(defaultRecipe(['pi', 'codex'], 'hermes').lead).toEqual({ harness: 'codex' });
    expect(defaultRecipe(['hermes'], '')).toMatchObject({ lead: { harness: 'hermes' }, access: 'read', concurrent: 12, maxTasks: 50, attempts: 3, onLimit: 'others' });
  });

  it('remembers and restores exactly', () => {
    const recipe = { ...defaultRecipe(['codex'], ''), access: 'write' as const, checkCommand: 'pnpm test', check: [newRow('pi')] };
    let saved = '';
    rememberRecipe(recipe, { setItem: (key, value) => { expect(key).toBe(SWARM_RECIPE_MEMORY_KEY); saved = value; } });
    expect(restoreRecipe(saved, ['codex'])).toEqual(recipe);
    expect(recipeKey(restoreRecipe(saved, ['codex'])!)).toBeTypeOf('string');
    expect(restoreRecipe(saved, ['pi'])).toBeUndefined();
  });

  it('knows which recipes use the folded settings', () => {
    const recipe = defaultRecipe(['codex'], '');
    expect(hasExtras(recipe)).toBe(false);
    expect(hasExtras({ ...recipe, check: [newRow('pi')] })).toBe(true);
    expect(hasExtras({ ...recipe, checkCommand: 'pnpm test' })).toBe(true);
    expect(splitsWork(recipe)).toBe(false);
    expect(splitsWork({ ...recipe, work: [...recipe.work, newRow('pi')] })).toBe(true);
  });

  it('refuses a wrong shape', () => {
    const recipe = defaultRecipe(['codex'], '');
    const broken = [
      null,
      'x',
      '{}',
      JSON.stringify({ ...recipe, concurrent: 101 }),
      JSON.stringify({ ...recipe, access: 'all' }),
      JSON.stringify({ ...recipe, work: [{ ...recipe.work[0], share: 1.5 }] }),
      JSON.stringify({ ...recipe, work: [recipe.work[0], recipe.work[0]] }),
      JSON.stringify({ ...recipe, lead: { harness: 'nope' } }),
    ];
    for (const raw of broken) expect(restoreRecipe(raw, ['codex'])).toBeUndefined();
  });

  it('knows which harness holds which access', () => {
    for (const access of ['read', 'write', 'full'] as const) {
      expect(accessFits('claude-code', access)).toBe(true);
      expect(accessFits('codex', access)).toBe(true);
    }
    expect([accessFits('pi', 'read'), accessFits('pi', 'write'), accessFits('nano', 'full')]).toEqual([true, false, true]);
    expect([accessFits('hermes', 'read'), accessFits('acp:x', 'write'), accessFits('prime-agent', 'full')]).toEqual([false, false, true]);
  });

  it('drops the check command with read access and blank task lines', () => {
    const recipe = { ...defaultRecipe(['codex'], ''), access: 'full' as const, checkCommand: 'x' };
    expect(withAccess(recipe, 'read')).not.toHaveProperty('checkCommand');
    expect(withAccess(recipe, 'write').checkCommand).toBe('x');
    expect(itemLines(' a \n\n b\n')).toEqual(['a', 'b']);
  });
});
