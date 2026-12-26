import { describe, expect, it } from 'vitest';
import { lookupRussian } from '../../features/locale/ruCatalog';
import type { TeammateStatusV1, TeammateV1 } from '../../host-api/teammatesClient';
import {
  boardMaxChildrenProblem, boardMaxChildrenValue, boardTargetAfterLaunchChange, boardTargetFor, boardTargetLabel,
  boardTargetProblem, boardWorkerSelection, eligibleBoardTeammates, eligibleBoardWorkers, teammateAssignable,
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
  const ordinaryWriter = teammate('mate-writer', 'writer', {
    launchCommandId: 'launch-b',
    revision: 7,
    board: { read: false, comment: false, create: false, move: false, claim: false, assign: false },
  });
  const simpleWorker = teammate('mate-simple', 'simple-worker', {
    kind: { type: 'simple', profileId: 'profile-simple' },
    launchCommandId: 'launch-simple',
    revision: 3,
    board: { read: false, comment: false, create: false, move: false, claim: false, assign: false },
  });
  const statuses = [
    status('mate-a'),
    status('mate-b'),
    status('mate-off'),
    status('mate-other'),
    status('mate-bad', { notAssignableReason: 'The pipeline needs a "card" text input.' }),
    status('mate-nocreate'),
    status('mate-noassign'),
    status('mate-writer'),
    status('mate-simple'),
  ];

  it('offers only enabled, assignable teammates of the selected launch command with live revisions', () => {
    const options = eligibleBoardTeammates([
      disabled, notAssignable, missingCreate, missingAssign, otherPipeline, ordinaryWriter, simpleWorker, bob, alice,
    ], statuses, 'launch-a');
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

  it('offers any enabled assignable worker from another pipeline, including simple boardless workers, excluding the director', () => {
    const teammates = [alice, bob, disabled, notAssignable, ordinaryWriter, simpleWorker];
    const options = eligibleBoardWorkers(teammates, statuses, 'mate-a');
    expect(options).toEqual([
      { id: 'mate-b', handle: 'bob', name: 'Bob', revision: 2 },
      { id: 'mate-simple', handle: 'simple-worker', name: 'simple-worker', revision: 3 },
      { id: 'mate-writer', handle: 'writer', name: 'writer', revision: 7 },
    ]);
    expect(eligibleBoardWorkers(teammates, statuses, 'launch-a', 'mate-a')).toEqual(options);
    expect(eligibleBoardWorkers(teammates, statuses, 'mate-b')).toEqual([
      { id: 'mate-a', handle: 'alice', name: 'Alice', revision: 4 },
      { id: 'mate-simple', handle: 'simple-worker', name: 'simple-worker', revision: 3 },
      { id: 'mate-writer', handle: 'writer', name: 'writer', revision: 7 },
    ]);
  });

  it('defaults to no workers and omits optional fields from legacy board targets', () => {
    const options = eligibleBoardTeammates([alice, bob], statuses, 'launch-a');
    const target = boardTargetFor('mate-a', options);
    expect(target).toEqual({ teammateId: 'mate-a', teammateRevision: 4 });
    expect(target && 'workers' in target).toBe(false);
    expect(target && 'maxChildren' in target).toBe(false);
    expect(boardWorkerSelection([], options)).toEqual({ workers: [], issues: [], staleIds: [] });
  });

  it('saves explicit worker allowlists with live revisions and a non-default child limit', () => {
    const options = eligibleBoardTeammates([alice, bob], statuses, 'launch-a');
    const workers = boardWorkerSelection(['mate-b'], options, [], ['mate-b'], 'mate-a');
    expect(workers).toEqual({ workers: [{ teammateId: 'mate-b', teammateRevision: 2 }], issues: [], staleIds: [] });
    expect(boardTargetFor('mate-a', options, true, undefined, {
      workers: workers.workers, maxChildren: 4,
    })).toEqual({
      teammateId: 'mate-a', teammateRevision: 4,
      workers: [{ teammateId: 'mate-b', teammateRevision: 2 }], maxChildren: 4,
    });
    // 8 is the default and stays absent so older targets keep their shape.
    expect(boardTargetFor('mate-a', options, true, undefined, { maxRework: 0 })).toMatchObject({ maxRework: 0 });
    expect(boardTargetFor('mate-a', options, true, undefined, { maxRework: 1 })).not.toHaveProperty('maxRework');
    expect(boardTargetFor('mate-a', options, true, undefined, { workers: [], maxChildren: 8 })).toEqual({
      teammateId: 'mate-a', teammateRevision: 4,
    });
  });

  it('flags saved workers whose revision changed or that are no longer available without updating them silently', () => {
    const options = eligibleBoardTeammates([alice, bob], statuses, 'launch-a');
    const savedWorkers = [
      { teammateId: 'mate-b', teammateRevision: 1 },
      { teammateId: 'removed', teammateRevision: 1 },
    ];
    const stale = boardWorkerSelection(['mate-b', 'removed'], options, savedWorkers, [], 'mate-a');
    expect(stale.workers).toEqual([]);
    expect(stale.staleIds).toEqual(['mate-b', 'removed']);
    expect(stale.issues).toEqual([
      { teammateId: 'mate-b', kind: 'saved-changed' },
      { teammateId: 'removed', kind: 'saved-unavailable' },
    ]);
    // Re-selecting explicitly accepts the live revision; removing clears the warning.
    const reconfirmed = boardWorkerSelection(['mate-b'], options, savedWorkers, ['mate-b'], 'mate-a');
    expect(reconfirmed).toEqual({
      workers: [{ teammateId: 'mate-b', teammateRevision: 2 }], issues: [], staleIds: [],
    });
    const removed = boardWorkerSelection([], options, savedWorkers, [], 'mate-a');
    expect(removed).toEqual({ workers: [], issues: [], staleIds: [] });
    // A matching saved revision needs no extra confirmation.
    const current = boardWorkerSelection(['mate-b'], options, [{ teammateId: 'mate-b', teammateRevision: 2 }], [], 'mate-a');
    expect(current).toEqual({ workers: [{ teammateId: 'mate-b', teammateRevision: 2 }], issues: [], staleIds: [] });
  });

  it('rejects selecting the director, unknown workers or more than eight workers', () => {
    const options = eligibleBoardTeammates([alice, bob], statuses, 'launch-a');
    expect(boardWorkerSelection(['mate-a'], options, [], ['mate-a'], 'mate-a').issues).toEqual([
      { teammateId: 'mate-a', kind: 'self' },
    ]);
    expect(boardWorkerSelection(['gone'], options, [], ['gone'], 'mate-a').issues).toEqual([
      { teammateId: 'gone', kind: 'choose' },
    ]);
    const nine = Array.from({ length: 9 }, (_, index) => `worker-${index}`);
    const tooMany = boardWorkerSelection(nine, options, [], nine, 'mate-a');
    expect(tooMany.issues.some((issue) => issue.kind === 'limit')).toBe(true);
  });

  it('validates the child card limit between 1 and 8', () => {
    expect(boardMaxChildrenValue('1')).toBe(1);
    expect(boardMaxChildrenValue('8')).toBe(8);
    expect(boardMaxChildrenValue(4)).toBe(4);
    expect(boardMaxChildrenProblem('1')).toBe('');
    for (const raw of ['', '0', '9', '1.5', 'abc', '-1']) {
      expect(boardMaxChildrenValue(raw), String(raw)).toBeUndefined();
      expect(boardMaxChildrenProblem(raw), String(raw)).toBe('range');
    }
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
      'When due, Nano Desktop creates a tracked board card for {0}. Needs the board in automatic mode and a Pi, Codex or Claude Code agent director (not a model-only, callable or conditional step). One final read-only synthesis also uses tokens; no extra approval is asked inside the director run.',
      'No teammate runs this pipeline with board read, create and assign permissions. Enable them on the Team screen.',
      'Board-linked automations always skip a run while the previous run is still working.',
      'Loading teammates…',
      'Allowed workers',
      'Choose teammates the coordinator may assign child cards to. None are selected by default.',
      'Teammates the coordinator may assign',
      'Saved worker {0} (unavailable)',
      'No other teammate of this pipeline has board read, create and assign permissions.',
      'No other enabled assignable teammate is available.',
      'Choose at most 8 workers.',
      'Saved worker {0} has changed since the automation was saved. Re-select it to accept the current version or remove it.',
      'Saved worker {0} is no longer available for this pipeline. Remove it or choose another teammate.',
      'Saved worker {0} is no longer available. Remove it or choose another teammate.',
      'Only workers set to “Starts when assigned” start a run on their own. “Ask me” waits for you in the Inbox; “Starts only when you press Start run” only assigns the card.',
      'Maximum child cards per run',
      'Automatic reworks per run',
      '1 to 8. Default 8.',
      'Enter a whole number from 1 to 8.',
      'Wait for the teammate list to finish loading.',
      'Saved workers have changed or are no longer available. Re-select or remove them.',
      'Choose an available worker or remove it.',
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
    expect(explanation).toContain('токены');
    expect(explanation).toContain('подтверждений');
    const concise = lookupRussian('When due, Nano Desktop creates a tracked board card for {0}. Needs the board in automatic mode and a Pi, Codex or Claude Code agent director (not a model-only, callable or conditional step). One final read-only synthesis also uses tokens; no extra approval is asked inside the director run.') ?? '';
    expect(concise).toContain('отслеживаемую карточку');
    expect(concise).toContain('токены');
    expect(concise).toContain('подтверждений');
    expect(lookupRussian('Board card for {0}')).toContain('{0}');
    expect(lookupRussian('Saved target {0} (unavailable)')).toContain('{0}');
    expect(lookupRussian('Only workers set to “Starts when assigned” start a run on their own. “Ask me” waits for you in the Inbox; “Starts only when you press Start run” only assigns the card.')).toContain('«Спросить меня»');
    expect(lookupRussian('Maximum child cards per run')).toContain('дочерних');
  });
});
