import { describe, expect, it } from 'vitest';
import { lookupRussian } from '../../features/locale/ruCatalog';
import type { TeammateStatusV1, TeammateV1 } from '../../host-api/teammatesClient';
import {
  boardTargetAfterLaunchChange, boardTargetFor, boardTargetLabel, boardTargetProblem,
  eligibleBoardTeammates, teammateAssignable,
} from './boardTarget';

function teammate(id: string, handle: string, patch: Partial<TeammateV1> = {}): TeammateV1 {
  return {
    id,
    handle,
    name: handle,
    color: '#e0364a',
    avatar: 'A',
    role: '',
    kind: { type: 'pipeline' },
    launchCommandId: 'launch-a',
    cardInput: { type: 'auto' },
    board: { read: true, comment: true, create: true, move: false, claim: false, assign: true },
    maxConcurrentRuns: 1,
    wake: { onAssign: 'ask', onMention: false },
    enabled: true,
    revision: 1,
    createdAt: '2026-09-26T10:00:00Z',
    updatedAt: '2026-09-26T10:00:00Z',
    ...patch,
  };
}

function status(teammateId: string, patch: Partial<TeammateStatusV1> = {}): TeammateStatusV1 {
  return { teammateId, availability: 'idle', liveRunIds: [], queued: 0, ...patch };
}

describe('board-linked automation teammate options', () => {
  const alice = teammate('mate-a', 'alice', { name: 'Alice', revision: 4 });
  const bob = teammate('mate-b', 'bob', { name: 'Bob', revision: 2 });
  const disabled = teammate('mate-off', 'off', { enabled: false });
  const otherPipeline = teammate('mate-other', 'other', { launchCommandId: 'launch-b' });
  const notAssignable = teammate('mate-bad', 'bad');
  const missingCreate = teammate('mate-nocreate', 'nocreate', {
    board: { read: true, comment: true, create: false, move: false, claim: false, assign: true },
  });
  const missingAssign = teammate('mate-noassign', 'noassign', {
    board: { read: true, comment: true, create: true, move: false, claim: false, assign: false },
  });
  const statuses = [
    status('mate-a'),
    status('mate-b'),
    status('mate-off'),
    status('mate-other'),
    status('mate-bad', { notAssignableReason: 'The pipeline needs a "card" text input.' }),
    status('mate-nocreate'),
    status('mate-noassign'),
  ];

  it('offers only enabled, assignable teammates of the selected launch command with live revisions', () => {
    const options = eligibleBoardTeammates([disabled, notAssignable, missingCreate, missingAssign, otherPipeline, bob, alice], statuses, 'launch-a');
    expect(options).toEqual([
      { id: 'mate-a', handle: 'alice', name: 'Alice', revision: 4 },
      { id: 'mate-b', handle: 'bob', name: 'Bob', revision: 2 },
    ]);
    expect(eligibleBoardTeammates([alice], statuses, 'launch-b')).toEqual([]);
    expect(eligibleBoardTeammates([alice], statuses, '')).toEqual([]);
    expect(teammateAssignable(status('mate-a'))).toBe(true);
    expect(teammateAssignable(status('mate-a', { notAssignableReason: 'Missing card input.' }))).toBe(false);
    expect(teammateAssignable(undefined)).toBe(false);
  });

  it('defaults to plain schedules and saves the live revision only for an explicit selection', () => {
    const options = eligibleBoardTeammates([alice], statuses, 'launch-a');
    expect(boardTargetFor('', options)).toBeUndefined();
    expect(boardTargetFor('mate-a', options)).toEqual({ teammateId: 'mate-a', teammateRevision: 4 });
    expect(boardTargetFor('gone', options)).toBeUndefined();
  });

  it('does not silently retarget a saved teammate whose live revision changed', () => {
    const saved = { teammateId: 'mate-a', teammateRevision: 3 };
    const options = eligibleBoardTeammates([alice], statuses, 'launch-a');
    expect(boardTargetProblem('mate-a', options, saved, false)).toBe('saved-changed');
    expect(boardTargetFor('mate-a', options, false, saved)).toBeUndefined();
    // Choosing the live option again is an explicit decision and saves the live revision.
    expect(boardTargetProblem('mate-a', options, saved, true)).toBe('');
    expect(boardTargetFor('mate-a', options, true, saved)).toEqual({ teammateId: 'mate-a', teammateRevision: 4 });
    // A saved target that still matches its live revision stays valid.
    const current = { teammateId: 'mate-a', teammateRevision: 4 };
    expect(boardTargetProblem('mate-a', options, current, false)).toBe('');
    expect(boardTargetFor('mate-a', options, false, current)).toEqual(current);
  });

  it('keeps stale saved ids visible but excluded from selectable options', () => {
    const options = eligibleBoardTeammates([alice], statuses, 'launch-a');
    const saved = { teammateId: 'removed', teammateRevision: 1 };
    expect(options.some((option) => option.id === 'removed')).toBe(false);
    expect(boardTargetProblem('removed', options, saved, false)).toBe('saved-unavailable');
    expect(boardTargetFor('removed', options, false, saved)).toBeUndefined();
    expect(boardTargetLabel('removed', [alice])).toBe('removed');
    expect(boardTargetLabel('mate-a', [alice])).toBe('@alice');
    const disabledSaved = { teammateId: 'mate-off', teammateRevision: 1 };
    expect(boardTargetProblem('mate-off', options, disabledSaved, false)).toBe('saved-unavailable');
  });

  it('drops the target on a launch-command change without picking another teammate', () => {
    const teammates = [alice, otherPipeline];
    expect(boardTargetAfterLaunchChange('launch-b', 'mate-a', teammates, statuses)).toBe('');
    expect(boardTargetAfterLaunchChange('launch-a', 'mate-a', teammates, statuses)).toBe('mate-a');
    expect(boardTargetAfterLaunchChange('launch-b', '', teammates, statuses)).toBe('');
    expect(boardTargetAfterLaunchChange('launch-b', 'mate-other', teammates, statuses)).toBe('mate-other');
  });

  it('has Russian copy for the board-linked automation labels and warnings', () => {
    const keys = [
      'Board card',
      'Board card for {0}',
      'No board card (ordinary schedule)',
      'Saved target {0} (unavailable)',
      'Selected target {0} (unavailable)',
      'Saved target {0} has changed or is no longer available for this pipeline. Choose a teammate or no board card.',
      'Saved board target has changed or is no longer available. Choose a teammate or no board card.',
      'Selected target {0} is no longer available. Choose a teammate or no board card.',
      'Choose an available board teammate or no board card.',
      'On time or event, Nano Desktop creates a tracked board card for {0}. Only the run’s orchestrator can use the teammate’s board capabilities. Child teammates must be set to start when assigned. The run starts only if the project board is enabled in automatic mode; ordinary schedules work as before.',
      'No teammate runs this pipeline with board read, create and assign permissions. Enable them on the Team screen.',
      'Board-linked automations always skip a run while the previous run is still working.',
    ];
    for (const key of keys) {
      const translated = lookupRussian(key);
      expect(translated, key).toBeTruthy();
      expect(translated, key).not.toBe(key);
      expect(translated, key).toMatch(/[а-яё]/i);
      expect(translated, key).not.toMatch(/Nano/i);
    }
    const explanation = lookupRussian(keys[9] ?? '') ?? '';
    expect(explanation).toContain('отслеживаемую карточку');
    expect(explanation).toContain('координатор');
    expect(explanation).toContain('автоматическом режиме');
    expect(lookupRussian('Board card for {0}')).toContain('{0}');
    expect(lookupRussian('Saved target {0} (unavailable)')).toContain('{0}');
  });
});
