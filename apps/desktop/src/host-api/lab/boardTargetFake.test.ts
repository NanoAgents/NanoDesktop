import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeammatesResultV1, TeammateV1 } from '../../../../../contracts/teammates-v1';
import type {
  AgentProfile, OrchestrationCatalogV6, OrchestrationRunV6, PipelineDefinition, RunSummary,
  ScheduleBoardTarget, ScheduleDefinition, ScheduleSnapshot,
} from './labContracts';
import type { LabHost } from './labHost';
import { labHost, rejection } from './labTestKit';

const REVIEW_INPUTS = { task: 'Check the board-linked automation path.' };

function projectId(host: LabHost, name: string): string {
  const project = host.state.projects.find((candidate) => candidate.name === name);
  if (project === undefined) throw new Error(`No project ${name}`);
  return project.id;
}

function call<T>(host: LabHost, route: string, request: Record<string, unknown>): Promise<T> {
  return host.invoke<T>(route, { request });
}

async function commands(host: LabHost, workspaceId: string): Promise<{ review: string; release: string }> {
  const catalog = await call<OrchestrationCatalogV6>(host, 'orchestration_catalog_v6', { workspaceId });
  const find = (name: string): string => {
    const command = catalog.launchCommands.find((item) => item.name === name);
    if (command === undefined) throw new Error(`No launch command ${name}`);
    return command.id;
  };
  return { review: find('Code review'), release: find('Release check') };
}

interface PipelineTeammateOptions {
  enabled?: boolean;
  board?: Partial<TeammateV1['board']>;
  wake?: TeammateV1['wake'];
  cardInput?: TeammateV1['cardInput'];
}

async function addPipelineTeammate(
  host: LabHost,
  workspaceId: string,
  handle: string,
  launchCommandId: string,
  options: PipelineTeammateOptions = {},
): Promise<TeammateV1> {
  const result = await host.invoke<TeammatesResultV1>('teammates_command_v1', {
    command: {
      type: 'save', workspaceId, teammate: {
        handle, name: handle, color: '#336699', avatar: 'R', role: 'Reviews scheduled work.',
        body: { type: 'pipeline', launchCommandId },
        cardInput: options.cardInput ?? { type: 'named', inputName: 'task' },
        board: {
          read: true, comment: true, create: true, move: true, claim: true, assign: true,
          ...options.board,
        },
        maxConcurrentRuns: 1, wake: options.wake ?? { onAssign: 'always', onMention: false },
        enabled: options.enabled ?? true,
      },
    },
  });
  if (result.type !== 'teammate') throw new Error('Expected a saved teammate.');
  return result.teammate;
}

async function addSimpleTeammate(
  host: LabHost,
  workspaceId: string,
  handle: string,
  board: Partial<TeammateV1['board']> = {},
): Promise<TeammateV1> {
  const result = await host.invoke<TeammatesResultV1>('teammates_command_v1', {
    command: {
      type: 'save', workspaceId, teammate: {
        handle, name: handle, color: '#336699', avatar: 'S', role: 'Writes simple deliverables.',
        body: {
          type: 'simple',
          agent: {
            harness: 'claude-code', modelProvider: 'anthropic-lab', model: 'lab-sonnet',
            permissionMode: 'workspace-write', instructions: 'Write the requested deliverable.',
          },
        },
        cardInput: { type: 'auto' },
        board: {
          read: false, comment: false, create: false, move: false, claim: false, assign: false,
          ...board,
        },
        maxConcurrentRuns: 1, wake: { onAssign: 'always', onMention: false }, enabled: true,
      },
    },
  });
  if (result.type !== 'teammate') throw new Error('Expected a saved teammate.');
  return result.teammate;
}

async function renameTeammate(host: LabHost, workspaceId: string, teammate: TeammateV1, name: string): Promise<TeammateV1> {
  const result = await host.invoke<TeammatesResultV1>('teammates_command_v1', {
    command: {
      type: 'save', workspaceId, teammate: {
        id: teammate.id, expectedRevision: teammate.revision, handle: teammate.handle, name,
        color: teammate.color, avatar: teammate.avatar, role: teammate.role,
        body: { type: 'pipeline', launchCommandId: teammate.launchCommandId },
        cardInput: teammate.cardInput, board: teammate.board, maxConcurrentRuns: teammate.maxConcurrentRuns,
        wake: teammate.wake, enabled: teammate.enabled,
      },
    },
  });
  if (result.type !== 'teammate') throw new Error('Expected a saved teammate.');
  return result.teammate;
}

function onceSchedule(
  id: string,
  launchCommandId: string,
  target?: ScheduleBoardTarget,
): ScheduleDefinition {
  return {
    id, name: id, launchCommandId,
    trigger: { type: 'once', at: '2026-09-27T10:00:00.000Z', timeZone: 'UTC' },
    missedRunPolicy: 'skip', overlapPolicy: 'skip', inputs: REVIEW_INPUTS,
    ...(target ? { boardTarget: target } : {}),
  };
}

async function startRelease(host: LabHost, workspaceId: string, release: string, runId: string): Promise<OrchestrationRunV6> {
  const catalog = await call<OrchestrationCatalogV6>(host, 'orchestration_catalog_v6', { workspaceId });
  const teamId = catalog.teams.find((item) => item.name === 'Release check')?.id;
  const pipelineId = catalog.pipelines.find((item) => item.name === 'Release check')?.id;
  return call<OrchestrationRunV6>(host, 'orchestration_start_run_v6', { workspaceId, runId, teamId, pipelineId, launchCommandId: release });
}

async function until(host: LabHost, check: () => Promise<boolean>): Promise<void> {
  for (let second = 0; second < 240; second += 1) {
    if (await check()) return;
    await vi.advanceTimersByTimeAsync(1_000);
  }
  throw new Error('The lab did not reach the expected state.');
}

describe('UI Lab board-linked automations', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('validates the opt-in board target and keeps legacy schedules unchanged', async () => {
    const host = labHost();
    const piui = projectId(host, 'piui');
    const { review, release } = await commands(host, piui);

    const legacy = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('plain', review),
    });
    expect(legacy.value.boardTarget).toBeUndefined();
    expect('boardTarget' in legacy.value).toBe(false);

    const worker = await addPipelineTeammate(host, piui, 'worker', review);
    const disabled = await addPipelineTeammate(host, piui, 'disabled-worker', review, { enabled: false });
    const target = { teammateId: worker.id, teammateRevision: worker.revision };
    const value = onceSchedule('linked', review, target);

    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: { ...value, overlapPolicy: 'allow' },
    }))).toMatchObject({ code: 'invalid' });
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: { ...value, launchCommandId: release },
    }))).toMatchObject({ code: 'invalid' });
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: { ...value, boardTarget: { ...target, teammateRevision: target.teammateRevision + 1 } },
    }))).toMatchObject({ code: 'invalid' });
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: { ...value, boardTarget: { teammateId: disabled.id, teammateRevision: disabled.revision } },
    }))).toMatchObject({ code: 'invalid' });

    const saved = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', { workspaceId: piui, value });
    expect(saved).toMatchObject({ enabled: false, value: { boardTarget: target } });
    const enabled = await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: saved.revision, enabled: true,
    });
    expect(enabled.enabled).toBe(true);

    const updated = await renameTeammate(host, piui, worker, 'Worker renamed');
    expect(updated.revision).toBe(worker.revision + 1);
    const disabledAgain = await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: enabled.revision, enabled: false,
    });
    expect(disabledAgain.enabled).toBe(false);
    expect(await rejection(call(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: disabledAgain.revision, enabled: true,
    }))).toMatchObject({ code: 'invalid' });
  });

  it('requires board read/create/assign authority on the director, not only assignability', async () => {
    const host = labHost();
    const piui = projectId(host, 'piui');
    const { review } = await commands(host, piui);
    const noRead = await addPipelineTeammate(host, piui, 'no-read', review, { board: { read: false } });
    const noCreate = await addPipelineTeammate(host, piui, 'no-create', review, { board: { create: false } });
    const noAssign = await addPipelineTeammate(host, piui, 'no-assign', review, { board: { assign: false } });
    for (const teammate of [noRead, noCreate, noAssign]) {
      const value = onceSchedule(`linked-${teammate.handle}`, review, {
        teammateId: teammate.id, teammateRevision: teammate.revision,
      });
      expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
        workspaceId: piui, value,
      })), teammate.handle).toMatchObject({ code: 'invalid' });
    }
  });

  it('requires the director orchestrator to be one live agent on pi, codex or claude-code', async () => {
    const host = labHost();
    const piui = projectId(host, 'piui');
    const { review } = await commands(host, piui);
    const director = await addPipelineTeammate(host, piui, 'director', review);
    const target: ScheduleBoardTarget = { teammateId: director.id, teammateRevision: director.revision };
    const attempt = (id: string) => call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule(id, review, target),
    });
    const workspace = host.state.orchestration.get(piui);
    if (workspace === undefined) throw new Error('Missing lab workspace.');
    const command = workspace.launchCommands.find((item) => item.value.id === review);
    const team = workspace.teams.find((item) => item.value.id === command?.value.teamId);
    const pipeline = workspace.pipelines.find((item) => item.value.id === command?.value.pipelineId);
    const member = team?.value.members.find((item) => item.id === team.value.orchestratorMemberId);
    const profile = workspace.profiles.find((item) => item.value.id === member?.profileId);
    const stepIndex = pipeline?.value.steps.findIndex((item) => item.assignedMemberId === team?.value.orchestratorMemberId) ?? -1;
    if (team === undefined || pipeline === undefined || profile === undefined || stepIndex < 0) {
      throw new Error('Missing seeded code review definitions.');
    }
    const originalStep = pipeline.value.steps[stepIndex];
    if (originalStep === undefined) throw new Error('Missing director step.');
    const mutablePipeline = pipeline as unknown as { value: PipelineDefinition };
    const mutableProfile = profile as unknown as { value: AgentProfile };
    const setStep = (patch: Partial<typeof originalStep>) => {
      mutablePipeline.value = {
        ...mutablePipeline.value,
        steps: mutablePipeline.value.steps.map((item, index) => (index === stepIndex ? { ...originalStep, ...patch } : item)),
      };
    };
    const setHarness = (harness: AgentProfile['harness']) => {
      mutableProfile.value = { ...mutableProfile.value, harness };
    };

    // Allowed harnesses with an ordinary agent step save.
    for (const harness of ['pi', 'codex', 'claude-code'] as const) {
      setHarness(harness);
      setStep({});
      await attempt(`roster-ok-${harness}`);
    }
    for (const harness of ['prime-agent', 'hermes', 'nano', 'acp:gemini-cli'] as const) {
      setHarness(harness);
      setStep({});
      expect(await rejection(attempt(`roster-harness-${harness}`)), harness).toMatchObject({ code: 'invalid' });
    }
    setHarness('codex');
    setStep({ executor: { type: 'llm' } });
    expect(await rejection(attempt('roster-llm'))).toMatchObject({ code: 'invalid' });
    setStep({ executionMode: 'callable' });
    expect(await rejection(attempt('roster-callable'))).toMatchObject({ code: 'invalid' });
    setStep({ condition: { sourceStepId: originalStep.id, field: 'ok', equals: true } });
    expect(await rejection(attempt('roster-conditional'))).toMatchObject({ code: 'invalid' });
    setStep({ router: { inputStepId: originalStep.id, mode: 'program', branches: [] } });
    expect(await rejection(attempt('roster-router'))).toMatchObject({ code: 'invalid' });
    setStep({});
    setHarness('pi');
    mutableProfile.value = {
      ...mutableProfile.value,
      toolPolicy: { rules: [{ tool: 'bash', decision: 'deny', enforcement: 'native', mandatory: false }] },
    };
    expect(await rejection(attempt('roster-pi-no-allow'))).toMatchObject({ code: 'invalid' });
  });

  it('accepts only explicit, current worker allowlists and a 1..8 child limit', async () => {
    const host = labHost();
    const piui = projectId(host, 'piui');
    const { review, release } = await commands(host, piui);
    const director = await addPipelineTeammate(host, piui, 'director', review);
    const worker = await addPipelineTeammate(host, piui, 'worker', review);
    const disabled = await addPipelineTeammate(host, piui, 'off-worker', review, { enabled: false });
    const ordinaryWriter = await addPipelineTeammate(host, piui, 'ordinary-writer', release, {
      cardInput: { type: 'auto' },
      board: { read: false, comment: false, create: false, move: false, claim: false, assign: false },
    });
    const simpleWorker = await addSimpleTeammate(host, piui, 'simple-writer');
    const base: ScheduleBoardTarget = { teammateId: director.id, teammateRevision: director.revision };
    const value = onceSchedule('linked', review, {
      ...base,
      workers: [{ teammateId: worker.id, teammateRevision: worker.revision }],
      maxChildren: 5,
    });

    const saved = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', { workspaceId: piui, value });
    expect(saved.value.boardTarget).toEqual({
      teammateId: director.id, teammateRevision: director.revision,
      workers: [{ teammateId: worker.id, teammateRevision: worker.revision }], maxChildren: 5,
    });

    // Ordinary writers from another pipeline with no board rights and simple
    // workers are valid allowlist entries; absent/empty workers mean none.
    const mixedWorkers = [
      { teammateId: worker.id, teammateRevision: worker.revision },
      { teammateId: ordinaryWriter.id, teammateRevision: ordinaryWriter.revision },
      { teammateId: simpleWorker.id, teammateRevision: simpleWorker.revision },
    ];
    const mixed = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('mixed-workers', review, { ...base, workers: mixedWorkers }),
    });
    expect(mixed.value.boardTarget).toMatchObject({ workers: mixedWorkers });
    const plain = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('empty-workers', review, { ...base, workers: [] }),
    });
    expect(plain.value.boardTarget).toEqual(base);
    expect(plain.value.boardTarget && 'workers' in plain.value.boardTarget).toBe(false);

    for (const maxChildren of [0, 9]) {
      expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
        workspaceId: piui, value: onceSchedule(`limit-${maxChildren}`, review, { ...base, maxChildren }),
      })), String(maxChildren)).toMatchObject({ code: 'invalid' });
    }
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('self-worker', review, {
        ...base, workers: [{ teammateId: director.id, teammateRevision: director.revision }],
      }),
    }))).toMatchObject({ code: 'invalid' });
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('duplicate-worker', review, {
        ...base, workers: [
          { teammateId: worker.id, teammateRevision: worker.revision },
          { teammateId: worker.id, teammateRevision: worker.revision },
        ],
      }),
    }))).toMatchObject({ code: 'invalid' });
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('bad-disabled', review, {
        ...base, workers: [{ teammateId: disabled.id, teammateRevision: disabled.revision }],
      }),
    }))).toMatchObject({ code: 'invalid' });
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('stale-worker', review, {
        ...base, workers: [{ teammateId: worker.id, teammateRevision: worker.revision + 1 }],
      }),
    }))).toMatchObject({ code: 'invalid' });
    expect(await rejection(call(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, value: onceSchedule('too-many', review, {
        ...base, workers: Array.from({ length: 9 }, () => ({ teammateId: worker.id, teammateRevision: worker.revision })),
      }),
    }))).toMatchObject({ code: 'invalid' });

    // A worker revision change invalidates enable and disables the record on retry.
    const enabled = await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: saved.revision, enabled: true,
    });
    const renamed = await renameTeammate(host, piui, worker, 'Worker changed');
    expect(renamed.revision).toBe(worker.revision + 1);
    const off = await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: enabled.revision, enabled: false,
    });
    expect(await rejection(call(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: off.revision, enabled: true,
    }))).toMatchObject({ code: 'invalid' });

    // Updating the allowlist with the new revision is accepted; changing the
    // child limit is execution-affecting and turns the schedule off.
    const refreshed = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, expectedRevision: off.revision,
      value: {
        ...value,
        boardTarget: {
          ...base,
          workers: [{ teammateId: renamed.id, teammateRevision: renamed.revision }],
          maxChildren: 5,
        },
      },
    });
    expect(refreshed.enabled).toBe(false);
    const enabledAgain = await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: refreshed.revision, enabled: true,
    });
    const changedLimit = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, expectedRevision: enabledAgain.revision,
      value: {
        ...refreshed.value,
        boardTarget: {
          ...base,
          workers: [{ teammateId: renamed.id, teammateRevision: renamed.revision }],
          maxChildren: 2,
        },
      },
    });
    expect(changedLimit.enabled).toBe(false);
    expect(changedLimit.value.boardTarget).toMatchObject({ maxChildren: 2 });
    const ids = (await call<ScheduleSnapshot[]>(host, 'orchestration_list_schedules_v7', { workspaceId: piui }))
      .map((item) => item.value.id);
    expect(ids).toEqual(expect.arrayContaining(['linked', 'mixed-workers', 'empty-workers']));
    for (const bad of [
      'limit-0', 'limit-9', 'self-worker', 'duplicate-worker', 'bad-disabled', 'stale-worker', 'too-many',
    ]) expect(ids).not.toContain(bad);
  });

  it('treats a changed board target or trigger as execution-affecting and disables the automation', async () => {
    const host = labHost();
    const piui = projectId(host, 'piui');
    const { review } = await commands(host, piui);
    const first = await addPipelineTeammate(host, piui, 'first', review);
    const second = await addPipelineTeammate(host, piui, 'second', review);
    const value = onceSchedule('linked', review, { teammateId: first.id, teammateRevision: first.revision });
    const saved = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', { workspaceId: piui, value });
    const enabled = await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: saved.revision, enabled: true,
    });
    expect(enabled.enabled).toBe(true);

    const retargeted = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, expectedRevision: enabled.revision,
      value: { ...value, boardTarget: { teammateId: second.id, teammateRevision: second.revision } },
    });
    expect(retargeted.enabled).toBe(false);
    expect(retargeted.triggerRevision).toBe(enabled.triggerRevision + 1);

    const enabledAgain = await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: 'linked', expectedRevision: retargeted.revision, enabled: true,
    });
    const retimed = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', {
      workspaceId: piui, expectedRevision: enabledAgain.revision,
      value: {
        ...retargeted.value,
        trigger: { type: 'once', at: '2026-09-28T10:00:00.000Z', timeZone: 'UTC' },
      },
    });
    expect(retimed.enabled).toBe(false);
    expect(retimed.value.boardTarget).toEqual({ teammateId: second.id, teammateRevision: second.revision });
  });

  it('copies the board link onto started event occurrences and turns off a stale target', async () => {
    const host = labHost();
    const piui = projectId(host, 'piui');
    const { review, release } = await commands(host, piui);
    const worker = await addPipelineTeammate(host, piui, 'worker', review);
    const helper = await addPipelineTeammate(host, piui, 'helper', review);
    const target = {
      teammateId: worker.id, teammateRevision: worker.revision,
      workers: [{ teammateId: helper.id, teammateRevision: helper.revision }], maxChildren: 3,
    };
    const event: ScheduleDefinition = {
      id: 'linked-event', name: 'Linked event', launchCommandId: review,
      trigger: { type: 'event', event: { kind: 'run-finished', launchCommandId: release, outcomes: ['succeeded'] } },
      missedRunPolicy: 'skip', overlapPolicy: 'skip', inputs: REVIEW_INPUTS, boardTarget: target,
    };
    const saved = await call<ScheduleSnapshot>(host, 'orchestration_save_schedule_v7', { workspaceId: piui, value: event });
    await call<ScheduleSnapshot>(host, 'orchestration_set_schedule_enabled_v7', {
      workspaceId: piui, id: event.id, expectedRevision: saved.revision, enabled: true,
    });
    await startRelease(host, piui, release, 'source-1');
    await until(host, async () => {
      const schedules = await call<ScheduleSnapshot[]>(host, 'orchestration_list_schedules_v7', { workspaceId: piui });
      return schedules.find((item) => item.value.id === event.id)?.lastOccurrence?.outcome === 'started';
    });
    const startedSchedules = await call<ScheduleSnapshot[]>(host, 'orchestration_list_schedules_v7', { workspaceId: piui });
    const started = startedSchedules.find((item) => item.value.id === event.id);
    expect(started?.lastOccurrence).toMatchObject({ outcome: 'started', boardTarget: target });
    const summaries = await call<RunSummary[]>(host, 'orchestration_list_runs_v6', { workspaceId: piui });
    expect(summaries.some((summary) => summary.id === started?.lastOccurrence?.runId)).toBe(true);

    const updated = await renameTeammate(host, piui, worker, 'Worker changed');
    expect(updated.revision).toBe(worker.revision + 1);
    await startRelease(host, piui, release, 'source-2');
    await until(host, async () => {
      const schedules = await call<ScheduleSnapshot[]>(host, 'orchestration_list_schedules_v7', { workspaceId: piui });
      const rule = schedules.find((item) => item.value.id === event.id);
      return rule?.lastOccurrence?.failureCode === 'launch-command-changed';
    });
    const staleSchedules = await call<ScheduleSnapshot[]>(host, 'orchestration_list_schedules_v7', { workspaceId: piui });
    const stale = staleSchedules.find((item) => item.value.id === event.id);
    expect(stale?.enabled).toBe(false);
    expect(stale?.lastOccurrence?.boardTarget).toBeUndefined();
  });
});
