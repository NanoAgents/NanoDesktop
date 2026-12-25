import { describe, expect, it } from 'vitest';
import { defaultReviewers, findReviewer, planSteps, readySteps, sameSteps, type PlanInput, type ReviewAgent } from './tailPlan';

const claude: ReviewAgent = { harness: 'claude-code', loading: false, models: [{ id: 'opus', name: 'Opus 5.6' }, { id: 'opus-old', name: 'Opus 5.5' }] };
const codex: ReviewAgent = { harness: 'codex', loading: false, models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }, { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }] };
const pi: ReviewAgent = { harness: 'pi', loading: false, models: [{ id: 'claude-opus-5-6', name: 'Claude Opus 5.6', provider: 'anthropic' }] };
const base: PlanInput = { intent: undefined, always: undefined, manual: {}, checks: ['pnpm test'], author: { harness: 'claude-code' }, agents: [pi, claude, codex] };

describe('reviewers', () => {
  it('come from another vendor when one is installed', () => {
    expect(defaultReviewers(base)).toEqual([{ harness: 'codex' }]);
    expect(defaultReviewers({ ...base, author: { harness: 'codex' } })).toEqual([{ harness: 'claude-code' }]);
    expect(defaultReviewers({ ...base, author: { harness: 'pi', provider: 'openai-codex' } })).toEqual([{ harness: 'claude-code' }]);
    expect(defaultReviewers(base, 2)).toEqual([{ harness: 'codex' }, { harness: 'claude-code' }]);
    expect(defaultReviewers({ ...base, agents: [claude] })).toEqual([{ harness: 'claude-code' }]);
    expect(defaultReviewers({ ...base, agents: [] })).toEqual([]);
  });

  it('are found by the names people say', () => {
    expect(findReviewer('sol', base.agents).reviewer?.model?.id).toBe('gpt-6.2-sol');
    expect(findReviewer('gpt 6.1 sol', base.agents).reviewer?.model?.id).toBe('gpt-6.1-sol');
    expect(findReviewer('опусом', base.agents).reviewer).toEqual({ harness: 'claude-code', model: { provider: '', id: 'opus', name: 'Opus 5.6' } });
    expect(findReviewer('Codex', base.agents).reviewer).toEqual({ harness: 'codex' });
    expect(findReviewer('claude code', base.agents).reviewer).toEqual({ harness: 'claude-code' });
  });

  it('are never replaced by a model nobody named', () => {
    expect(findReviewer('gpt 7 sol', base.agents)).toEqual({ loading: false });
    expect(findReviewer('gemini', base.agents)).toEqual({ loading: false });
    expect(findReviewer('gemini', [{ ...codex, models: [], loading: true }])).toEqual({ loading: true });
  });
});

describe('steps', () => {
  it('follow the words in the fixed order', () => {
    const steps = planSteps({ ...base, intent: { pr: true, review: { names: ['sol'], count: 2 }, check: {} } });
    expect(readySteps(steps)).toEqual([
      { kind: 'check', command: 'pnpm test' },
      { kind: 'review', reviewers: [expect.objectContaining({ harness: 'codex' }), expect.objectContaining({ harness: 'codex' })] },
      { kind: 'pr' },
    ]);
  });

  it('wait for the person when a command or a model is unknown', () => {
    expect(readySteps(planSteps({ ...base, checks: [], intent: { check: {} } }))).toBeUndefined();
    const unknown = planSteps({ ...base, intent: { review: { names: ['gemini'], count: 1 } } });
    expect(unknown).toEqual([{ kind: 'review', slots: [{ asked: 'gemini' }] }]);
    expect(readySteps(unknown)).toBeUndefined();
  });

  it('put the hand over the words and the words over the project', () => {
    const always = [{ kind: 'check' as const, command: 'pnpm check' }, { kind: 'commit' as const }];
    expect(readySteps(planSteps({ ...base, always }))).toEqual(always);
    expect(readySteps(planSteps({ ...base, always, intent: { check: { command: 'cargo test' } } }))).toEqual([{ kind: 'check', command: 'cargo test' }, { kind: 'commit' }]);
    expect(readySteps(planSteps({ ...base, always, intent: { pr: true }, manual: { commit: null, pr: null } }))).toEqual([always[0]]);
  });

  it('compare by content', () => {
    expect(sameSteps([{ kind: 'pr' }], [{ kind: 'pr' }])).toBe(true);
    expect(sameSteps([{ kind: 'pr' }], undefined)).toBe(false);
  });
});
