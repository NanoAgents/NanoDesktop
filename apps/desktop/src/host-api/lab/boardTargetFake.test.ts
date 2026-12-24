import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeammatesResultV1, TeammateV1 } from '../../../../../contracts/teammates-v1';
import type {
  OrchestrationCatalogV6, OrchestrationRunV6, RunSummary, ScheduleDefinition, ScheduleSnapshot,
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

async function addPipelineTeammate(
  host: LabHost,
  workspaceId: string,
  handle: string,
  launchCommandId: string,
  enabled = true,
): Promise<TeammateV1> {
  const result = await host.invoke<TeammatesResultV1>('teammates_command_v1', {
    command: {
      type: 'save', workspaceId, teammate: {
        handle, name: handle, color: '#336699', avatar: 'R', role: 'Reviews scheduled work.',
        body: { type: 'pipeline', launchCommandId },
        cardInput: { type: 'named', inputName: 'task' },
        board: { read: true, comment: true, create: false, move: true, claim: true, assign: false },
        maxConcurrentRuns: 1, wake: { onAssign: 'never', onMention: false }, enabled,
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
  target?: { teammateId: string; teammateRevision: number },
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
    const disabled = await addPipelineTeammate(host, piui, 'disabled-worker', review, false);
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
    const target = { teammateId: worker.id, teammateRevision: worker.revision };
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
