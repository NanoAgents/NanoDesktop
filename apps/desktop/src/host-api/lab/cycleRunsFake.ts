import { ORCHESTRATION_EVENT_V6, type DesktopTimelineBlock } from './labContracts';
import type { LabEventBus } from './labBus';
import { SECOND } from './labClock';
import { labUuid } from './labRandom';
import { newLiveState } from './labState';
import { newRun, type LabRun } from './orchestration/runEngine';
import type { LabSessions } from './sessionRuntime';

/** What a simulated worker says it does, one after another. */
const WORK: readonly Partial<DesktopTimelineBlock>[] = [
  { kind: 'thinking', label: 'Thinking' },
  { kind: 'tool', label: 'Web search', toolName: 'WebSearch', title: 'growth of AI assistants 2026' },
  { kind: 'tool', label: 'Read', toolName: 'Read', title: 'metrics/week-52.csv' },
  { kind: 'tool', label: 'Command', toolName: 'Bash', title: 'python report.py --week 52' },
  { kind: 'assistant', label: 'Assistant' },
];

export interface LabCycleRuns {
  begin(workspaceId: string, runId: string, handle: string, trigger: LabRun['trigger']): void;
  end(workspaceId: string, runId: string, outcome: 'succeeded' | 'failed' | 'cancelled'): void;
}

/** Gives a simulated board run a record in Runs and an agent whose session streams while it works. */
export function createLabCycleRuns(runtime: LabSessions, bus: LabEventBus): LabCycleRuns {
  const stops = new Map<string, () => void>();
  const changed = (workspaceId: string, run: LabRun): void => {
    run.revision += 1;
    bus.emit(ORCHESTRATION_EVENT_V6, { protocol: 6, type: 'runChanged', workspaceId, runId: run.id, revision: run.revision });
  };
  return {
    begin(workspaceId, runId, handle, trigger) {
      const workspace = runtime.state.orchestration.get(workspaceId);
      const definition = workspace?.runs[0]?.definition;
      const sample = [...runtime.state.sessions.values()].find((record) => record.workspaceId === workspaceId);
      const step = definition?.pipeline.steps.find((item) => item.executor === undefined);
      if (!workspace || !definition || !sample || !step) return;
      const run = newRun(runId, { ...definition, pipeline: { ...definition.pipeline, name: `@${handle}`, steps: [{ ...step, dependencyStepIds: [] }] } }, {}, trigger);
      run.createdAt = new Date().toISOString();
      const sessionId = labUuid(`${runId}:session`);
      const task = run.tasks[0];
      if (task) Object.assign(task, { status: 'running', execution: { id: sessionId } });
      workspace.runs.push(run);
      const record = { ...structuredClone(sample), id: sessionId, title: `@${handle}`, runId, revision: 0, blocks: [] as DesktopTimelineBlock[], live: newLiveState('running', sample) };
      runtime.state.sessions.set(sessionId, record);
      let at = runId.length + handle.length;
      let cancel = (): void => undefined;
      const say = (): void => {
        const last = record.blocks.at(-1);
        if (last) {
          last.status = 'complete';
          runtime.publish(record, { type: 'block', block: { ...last } });
        }
        const next = { ...WORK[at % WORK.length], id: `${sessionId}:${at}`, status: 'streaming' } as DesktopTimelineBlock;
        at += 1;
        record.blocks.push(next);
        runtime.publish(record, { type: 'block', block: { ...next } });
        cancel = runtime.clock.after(3 * SECOND + (at % 3) * SECOND, say);
      };
      say();
      stops.set(runId, () => cancel());
      changed(workspaceId, run);
    },
    end(workspaceId, runId, outcome) {
      stops.get(runId)?.();
      stops.delete(runId);
      const run = runtime.state.orchestration.get(workspaceId)?.runs.find((item) => item.id === runId);
      const record = runtime.state.sessions.get(labUuid(`${runId}:session`));
      if (!run || !record) return;
      for (const block of record.blocks) block.status = 'complete';
      delete record.live;
      runtime.publishSession(record);
      const task = run.tasks[0];
      if (task) task.status = outcome;
      run.status = outcome;
      run.endedAt = new Date().toISOString();
      changed(workspaceId, run);
    },
  };
}
