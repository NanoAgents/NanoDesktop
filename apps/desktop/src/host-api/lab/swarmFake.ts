import {
  MAX_SWARM_ATTEMPTS,
  MAX_SWARM_CONCURRENT,
  MAX_SWARM_SHARE,
  MAX_SWARM_TASKS,
  SWARM_CHANGED_EVENT_V1,
  SWARM_PROTOCOL,
  SWARM_RUN_PREFIX,
  type SwarmAttemptV1,
  type SwarmChangedEventV1,
  type SwarmCommandV1,
  type SwarmErrorCodeV1,
  type SwarmLevelV1,
  type SwarmModelV1,
  type SwarmProblemV1,
  type SwarmRecipeV1,
  type SwarmResultV1,
  type SwarmRowFactV1,
  type SwarmRowV1,
  type SwarmRunSummaryV1,
  type SwarmRunV1,
  type SwarmSavedRecipeV1,
  type SwarmTaskV1,
} from '../../../../../contracts/swarm-v1';
import type { LabEventBus } from './labBus';
import type { LabHandlers } from './labHandlers';
import { arrayOf, decodeArgument, enumOf, object, option, string, tagged, u32 } from './labSchema';
import { harnessIdentitySchema, workspaceModelSchema } from './labSchemas';
import { newQueue, verifiedProject } from './labState';
import { labNanoLaunchReady } from './nanoAccountFake';
import type { LabSessions } from './sessionRuntime';

/**
 * UI Lab fake of `swarm_command_v1` (ADR-104): recipes and runs live in memory
 * and a run plays itself on the lab clock. No agent runs.
 */
export const LAB_SWARM_PLAN_MS = 2_000;
export const LAB_SWARM_TASK_MS = 1_500;
export const LAB_SWARM_CHECK_MS = 600;
export const LAB_SWARM_SUM_MS = 1_500;
export const LAB_SWARM_LIMIT_MS = 5_000;
export const LAB_SWARM_LEAD_TASKS = 24;

const modelFields = {
  harness: harnessIdentitySchema,
  model: option(workspaceModelSchema),
  thinkingLevel: option(string),
  serviceTier: option(enumOf(['fast'])),
};
const rowSchema = object({ ...modelFields, id: string, share: u32 });
const recipeSchema = object({
  lead: option(object(modelFields)),
  work: arrayOf(rowSchema),
  strong: arrayOf(rowSchema),
  check: arrayOf(rowSchema),
  access: enumOf(['read', 'write', 'full']),
  concurrent: u32,
  maxTasks: u32,
  attempts: u32,
  onLimit: enumOf(['wait', 'others']),
  checkCommand: option(string),
});
const commandSchema = tagged('type', {
  recipes: {},
  saveRecipe: { id: option(string), name: string, recipe: recipeSchema },
  deleteRecipe: { id: string },
  check: { workspaceId: string, recipe: recipeSchema },
  start: { workspaceId: string, recipe: recipeSchema, goal: string, items: option(arrayOf(string)), title: option(string) },
  runs: { workspaceId: option(string) },
  run: { runId: string },
  task: { runId: string, taskId: string },
  pause: { runId: string },
  resume: { runId: string },
  stop: { runId: string },
  retry: { runId: string, taskIds: option(arrayOf(string)) },
  setConcurrent: { runId: string, concurrent: u32 },
  setRows: { runId: string, level: enumOf(['work', 'strong', 'check']), rows: arrayOf(rowSchema) },
  apply: { runId: string },
  deleteRun: { runId: string },
});

const READS: ReadonlySet<SwarmCommandV1['type']> = new Set(['recipes', 'check', 'runs', 'run', 'task']);

interface TaskMeta {
  brief: string;
  attempts: SwarmAttemptV1[];
  /** Failed work attempts since the start or the person's last retry. */
  failures: number;
  /** The scripted single failure already happened. */
  stumbled: boolean;
}

interface LabRun {
  run: SwarmRunV1;
  meta: Map<string, TaskMeta>;
  items: string[] | undefined;
  /** Smooth weighted round robin credit per `level:rowId`. */
  credits: Map<string, number>;
  cancels: Set<() => void>;
  limitedOnce: boolean;
}

function failure(code: SwarmErrorCodeV1): { code: SwarmErrorCodeV1; message: string; recoverable: boolean } {
  return { code, message: code, recoverable: true };
}

function validRows(rows: readonly SwarmRowV1[]): boolean {
  return rows.every((row) => row.id !== '' && row.share <= MAX_SWARM_SHARE) && new Set(rows.map((row) => row.id)).size === rows.length;
}

const within = (value: number, max: number): boolean => value >= 1 && value <= max;

export function createLabSwarm(runtime: LabSessions, bus: LabEventBus): { handlers: LabHandlers } {
  const { state, clock } = runtime;
  const recipes = new Map<string, SwarmSavedRecipeV1>();
  const runs = new Map<string, LabRun>();

  const available = (harness: SwarmModelV1['harness']): boolean => {
    if (state.harnesses.find((summary) => summary.kind === harness)?.status !== 'available') return false;
    if (harness !== 'nano') return true;
    const status = state.nanoAccount?.status();
    return status !== undefined && labNanoLaunchReady(status);
  };

  function problems(recipe: SwarmRecipeV1): SwarmProblemV1[] {
    const found: SwarmProblemV1[] = [];
    if (recipe.work.length === 0) found.push({ code: 'no-rows', level: 'work' });
    else if (recipe.work.every((row) => row.share === 0)) found.push({ code: 'no-share', level: 'work' });
    const model = (item: SwarmModelV1, level: SwarmLevelV1, rowId: string | undefined): void => {
      const where = { level, ...(rowId === undefined ? {} : { rowId }) };
      if (!available(item.harness)) {
        found.push({ code: 'harness-unavailable', ...where });
        return;
      }
      const { harness } = item;
      const fullOnly = harness === 'hermes' || harness === 'prime-agent' || harness.startsWith('acp:');
      const noWrite = (harness === 'pi' || harness === 'nano') && (level === 'work' || level === 'strong');
      if ((fullOnly && recipe.access !== 'full') || (noWrite && recipe.access === 'write')) found.push({ code: 'needs-full-access', ...where });
    };
    if (recipe.lead) model(recipe.lead, 'lead', undefined);
    for (const level of ['work', 'strong', 'check'] as const) for (const row of recipe[level]) model(row, level, row.id);
    if (recipe.checkCommand && recipe.access === 'read') found.push({ code: 'command-needs-write' });
    if (
      !validRows(recipe.work) || !validRows(recipe.strong) || !validRows(recipe.check)
      || !within(recipe.concurrent, MAX_SWARM_CONCURRENT) || !within(recipe.maxTasks, MAX_SWARM_TASKS) || !within(recipe.attempts, MAX_SWARM_ATTEMPTS)
    ) found.push({ code: 'invalid' });
    return found;
  }

  const runOf = (runId: string): LabRun => {
    const found = runs.get(runId);
    if (found === undefined) throw failure('NOT_FOUND');
    return found;
  };

  const inFlight = (task: SwarmTaskV1): boolean => task.status === 'running' || task.status === 'checking';

  function commit(entry: LabRun): void {
    const { run } = entry;
    run.revision += 1;
    run.updatedAt = clock.iso();
    run.total = run.tasks.length;
    run.done = run.tasks.filter((task) => task.status === 'done').length;
    run.running = run.tasks.filter(inFlight).length;
    const event: SwarmChangedEventV1 = { protocol: SWARM_PROTOCOL, runId: run.id, workspaceId: run.workspaceId, revision: run.revision };
    bus.emit(SWARM_CHANGED_EVENT_V1, event);
  }

  function schedule(entry: LabRun, ms: number, action: () => void): void {
    const cancel = clock.after(ms, () => {
      entry.cancels.delete(cancel);
      action();
    });
    entry.cancels.add(cancel);
  }

  function cancelAll(entry: LabRun): void {
    for (const cancel of entry.cancels) cancel();
    entry.cancels.clear();
    for (const row of entry.run.rows) delete row.limitedUntil;
  }

  function fact(entry: LabRun, level: SwarmLevelV1, rowId: string): SwarmRowFactV1 {
    let found = entry.run.rows.find((row) => row.level === level && row.rowId === rowId);
    if (found === undefined) {
      found = { level, rowId, started: 0, running: 0, done: 0, failed: 0 };
      entry.run.rows.push(found);
    }
    return found;
  }

  /** `undefined`: nothing of this level can start now. */
  function pick(entry: LabRun, level: 'work' | 'strong' | 'check'): SwarmRowV1 | undefined {
    const { recipe } = entry.run;
    const limited = (row: SwarmRowV1): boolean => fact(entry, level, row.id).limitedUntil !== undefined;
    const usable = recipe[level].filter((row) => available(row.harness) && (recipe.onLimit === 'wait' || !limited(row)));
    const shared = usable.filter((row) => row.share > 0);
    const candidates = shared.length > 0 ? shared : usable;
    const weight = (row: SwarmRowV1): number => (shared.length > 0 ? row.share : 1);
    const next = candidates.map((row) => ({ row, credit: (entry.credits.get(`${level}:${row.id}`) ?? 0) + weight(row) }));
    let best = next[0];
    for (const item of next) if (best !== undefined && item.credit > best.credit) best = item;
    if (best === undefined || limited(best.row)) return undefined;
    best.credit -= candidates.reduce((sum, row) => sum + weight(row), 0);
    for (const item of next) entry.credits.set(`${level}:${item.row.id}`, item.credit);
    return best.row;
  }

  function attempt(entry: LabRun, task: SwarmTaskV1, level: 'work' | 'strong' | 'check', row: SwarmRowV1): SwarmAttemptV1 {
    const record = fact(entry, level, row.id);
    record.started += 1;
    record.running += 1;
    const created: SwarmAttemptV1 = {
      id: state.ids.next('swarm-attempt'),
      level,
      rowId: row.id,
      harness: row.harness,
      ...(row.model ? { modelName: row.model.name } : {}),
      sessionId: state.ids.next('swarm-session'),
      outcome: 'running',
      startedAt: clock.iso(),
    };
    entry.meta.get(task.id)?.attempts.push(created);
    const { sessionId } = created;
    state.sessions.set(sessionId, {
      id: sessionId, workspaceId: entry.run.workspaceId, harness: row.harness, title: task.title,
      ...(row.model ? { model: row.model } : {}), runId: `${SWARM_RUN_PREFIX}${entry.run.id}`,
      updatedAt: clock.iso(), permissionMode: 'read-only', revision: 1,
      blocks: [{ id: `${sessionId}-task`, kind: 'user', label: 'You', status: 'complete', text: entry.meta.get(task.id)?.brief ?? task.title }],
      usage: [], composer: newQueue(), turnSerial: 0,
    });
    return created;
  }

  function end(entry: LabRun, item: SwarmAttemptV1, outcome: SwarmAttemptV1['outcome'], text: string | undefined): void {
    item.outcome = outcome;
    item.endedAt = clock.iso();
    if (text !== undefined) {
      item.text = text;
      state.sessions.get(item.sessionId)?.blocks.push({ id: `${item.sessionId}-answer`, kind: 'assistant', label: 'Agent', status: 'complete', text });
    }
    if (item.rowId === undefined) return;
    const record = fact(entry, item.level, item.rowId);
    record.running = Math.max(0, record.running - 1);
    if (outcome === 'answer') record.done += 1;
    if (outcome === 'failed') record.failed += 1;
  }

  function finishTask(entry: LabRun, task: SwarmTaskV1): void {
    task.status = 'done';
    delete task.note;
    if (entry.run.recipe.access !== 'read') task.files = 1;
    limitOneRow(entry);
  }

  /** Halfway through, one busy work row hits its limit for a few seconds. */
  function limitOneRow(entry: LabRun): void {
    const { tasks, recipe } = entry.run;
    if (entry.limitedOnce || tasks.filter((task) => task.status === 'done').length < Math.ceil(tasks.length / 2)) return;
    const row = recipe.work.find((item) => fact(entry, 'work', item.id).started > 0);
    if (row === undefined) return;
    entry.limitedOnce = true;
    fact(entry, 'work', row.id).limitedUntil = clock.now() + LAB_SWARM_LIMIT_MS;
    schedule(entry, LAB_SWARM_LIMIT_MS, () => {
      delete fact(entry, 'work', row.id).limitedUntil;
      pump(entry);
      commit(entry);
    });
  }

  function review(entry: LabRun, task: SwarmTaskV1): void {
    const { recipe } = entry.run;
    if (recipe.check.length === 0 && !recipe.checkCommand) {
      finishTask(entry, task);
      return;
    }
    task.status = 'checking';
    const row = pick(entry, 'check');
    const reviewing = row === undefined ? undefined : attempt(entry, task, 'check', row);
    schedule(entry, LAB_SWARM_CHECK_MS, () => {
      if (reviewing !== undefined) end(entry, reviewing, 'answer', 'Accepted.');
      task.verified = true;
      finishTask(entry, task);
      pump(entry);
      commit(entry);
    });
  }

  function work(entry: LabRun, task: SwarmTaskV1, index: number): boolean {
    const meta = entry.meta.get(task.id);
    if (meta === undefined) return false;
    const level = meta.failures > 0 && entry.run.recipe.strong.length > 0 ? 'strong' : 'work';
    const row = pick(entry, level);
    if (row === undefined) return false;
    const current = attempt(entry, task, level, row);
    Object.assign(task, { status: 'running', attempts: task.attempts + 1, level, rowId: row.id, sessionId: current.sessionId });
    schedule(entry, LAB_SWARM_TASK_MS + (index % 5) * 300, () => {
      if (index % 11 === 10 && !meta.stumbled) {
        meta.stumbled = true;
        meta.failures += 1;
        end(entry, current, 'failed', 'The expected output was missing.');
        task.note = 'The expected output was missing.';
        task.status = meta.failures < entry.run.recipe.attempts ? 'queued' : 'failed';
      } else {
        end(entry, current, 'answer', `Done: ${task.title}`);
        review(entry, task);
      }
      pump(entry);
      commit(entry);
    });
    return true;
  }

  /** Starts queued tasks up to `concurrent`, or moves on to the summary. */
  function pump(entry: LabRun): void {
    const { run } = entry;
    if (run.status !== 'working') return;
    let busy = run.tasks.filter(inFlight).length;
    for (const [index, task] of run.tasks.entries()) {
      if (busy >= run.recipe.concurrent) break;
      if (task.status === 'queued' && work(entry, task, index)) busy += 1;
    }
    if (busy > 0) return;
    if (run.tasks.some((task) => task.status === 'queued')) {
      // A limited row has a timer that pumps again; otherwise nothing can ever run them.
      if (!run.rows.some((row) => row.limitedUntil !== undefined)) {
        run.status = 'paused';
        run.pauseReason = 'no-rows';
      }
      return;
    }
    summarize(entry);
  }

  function merged(run: SwarmRunV1): void {
    const files = run.tasks.filter((task) => task.status === 'done').length;
    if (run.recipe.access !== 'read' && files > 0) run.changes = { branch: `swarm/${run.id}`, files, applied: false };
  }

  function summarize(entry: LabRun): void {
    const { run } = entry;
    run.status = 'summing';
    if (run.recipe.lead) run.leadSessionId = state.ids.next('swarm-session');
    schedule(entry, LAB_SWARM_SUM_MS, () => {
      run.status = 'done';
      delete run.leadSessionId;
      const done = run.tasks.filter((task) => task.status === 'done');
      run.answer = `## ${run.title}\n\n${done.length} of ${run.tasks.length} tasks are done.\n\n${done.slice(0, 5).map((task) => `- ${task.title}`).join('\n')}`;
      merged(run);
      commit(entry);
    });
  }

  function addTasks(entry: LabRun, titles: readonly string[]): void {
    for (const title of titles) {
      const task: SwarmTaskV1 = { id: state.ids.next('swarm-task'), title, status: 'queued', attempts: 0, verified: false };
      entry.run.tasks.push(task);
      entry.meta.set(task.id, { brief: `${title}\n\n${entry.run.goal}`.trim(), attempts: [], failures: 0, stumbled: false });
    }
  }

  /** Planning when the lead still has to split the goal, otherwise the queue. */
  function begin(entry: LabRun): void {
    const { run } = entry;
    delete run.pauseReason;
    if (run.tasks.length > 0) {
      run.status = 'working';
      pump(entry);
      return;
    }
    run.status = 'planning';
    run.leadSessionId = state.ids.next('swarm-session');
    schedule(entry, LAB_SWARM_PLAN_MS, () => {
      delete run.leadSessionId;
      const total = Math.min(LAB_SWARM_LEAD_TASKS, run.recipe.maxTasks);
      addTasks(entry, Array.from({ length: total }, (_, index) => `Part ${index + 1}: ${run.title}`));
      run.status = 'working';
      pump(entry);
      commit(entry);
    });
  }

  /** Ends the running attempts and puts their tasks back in the queue. */
  function halt(entry: LabRun): void {
    cancelAll(entry);
    for (const task of entry.run.tasks) {
      if (!inFlight(task)) continue;
      for (const item of entry.meta.get(task.id)?.attempts ?? []) if (item.outcome === 'running') end(entry, item, 'stopped', undefined);
      task.status = 'queued';
    }
    delete entry.run.leadSessionId;
  }

  function summary(run: SwarmRunV1): SwarmRunSummaryV1 {
    const { id, workspaceId, title, status, createdAt, updatedAt, done, total } = run;
    return { id, workspaceId, title, status, createdAt, updatedAt, done, total };
  }

  function start(command: Extract<SwarmCommandV1, { type: 'start' }>): LabRun {
    verifiedProject(state, command.workspaceId, true);
    const recipe = structuredClone(command.recipe);
    const items = command.items?.map((item) => item.trim()).filter((item) => item !== '');
    const goal = command.goal.trim();
    if (problems(recipe).length > 0 || (!recipe.lead && !items?.length) || (!goal && !items?.length) || (items?.length ?? 0) > MAX_SWARM_TASKS) {
      throw failure('INVALID_ARGUMENT');
    }
    const at = clock.iso();
    const id = state.ids.next('swarm-run');
    const title = command.title?.trim() || (goal || items?.[0] || '').split('\n')[0]?.slice(0, 80) || id;
    const entry: LabRun = {
      run: { id, workspaceId: command.workspaceId, title, status: 'working', createdAt: at, updatedAt: at, done: 0, total: 0, revision: 0, goal, recipe, tasks: [], rows: [], running: 0 },
      meta: new Map(),
      items,
      credits: new Map(),
      cancels: new Set(),
      limitedOnce: false,
    };
    for (const level of ['work', 'strong', 'check'] as const) for (const row of recipe[level]) fact(entry, level, row.id);
    if (items?.length) addTasks(entry, items);
    runs.set(id, entry);
    begin(entry);
    commit(entry);
    return entry;
  }

  const view = (entry: LabRun): SwarmResultV1 => ({ type: 'run', run: structuredClone(entry.run) });
  const recipeList = (): SwarmResultV1 => ({ type: 'recipes', recipes: structuredClone([...recipes.values()]) });

  function dispatch(command: SwarmCommandV1): SwarmResultV1 {
    if (state.safeMode && !READS.has(command.type)) throw failure('SAFE_MODE');
    switch (command.type) {
      case 'recipes':
        return recipeList();
      case 'saveRecipe': {
        const name = command.name.trim();
        if (!name) throw failure('INVALID_ARGUMENT');
        if (command.id && !recipes.has(command.id)) throw failure('NOT_FOUND');
        const id = command.id || state.ids.next('swarm-recipe');
        recipes.set(id, { id, name, recipe: structuredClone(command.recipe), updatedAt: clock.iso() });
        return recipeList();
      }
      case 'deleteRecipe':
        if (!recipes.delete(command.id)) throw failure('NOT_FOUND');
        return recipeList();
      case 'check':
        verifiedProject(state, command.workspaceId, false);
        return { type: 'check', problems: problems(command.recipe) };
      case 'start':
        return view(start(command));
      case 'runs':
        return {
          type: 'runs',
          runs: [...runs.values()]
            .map((entry) => summary(entry.run))
            .filter((run) => !command.workspaceId || run.workspaceId === command.workspaceId)
            .reverse(),
        };
      case 'run':
        return view(runOf(command.runId));
      case 'task': {
        const entry = runOf(command.runId);
        const task = entry.run.tasks.find((item) => item.id === command.taskId);
        const meta = entry.meta.get(command.taskId);
        if (task === undefined || meta === undefined) throw failure('NOT_FOUND');
        return { type: 'task', detail: structuredClone({ task, brief: meta.brief, attempts: meta.attempts }) };
      }
      case 'pause': {
        const entry = runOf(command.runId);
        if (entry.run.status !== 'working' && entry.run.status !== 'planning') throw failure('CONFLICT');
        // Running tasks finish; planning has nothing to keep.
        if (entry.run.status === 'planning') halt(entry);
        entry.run.status = 'paused';
        entry.run.pauseReason = 'person';
        commit(entry);
        return view(entry);
      }
      case 'resume': {
        const entry = runOf(command.runId);
        if (entry.run.status !== 'paused' && entry.run.status !== 'stopped') throw failure('CONFLICT');
        begin(entry);
        commit(entry);
        return view(entry);
      }
      case 'stop': {
        const entry = runOf(command.runId);
        if (entry.run.status === 'done' || entry.run.status === 'stopped') throw failure('CONFLICT');
        halt(entry);
        entry.run.status = 'stopped';
        delete entry.run.pauseReason;
        merged(entry.run);
        commit(entry);
        return view(entry);
      }
      case 'retry': {
        const entry = runOf(command.runId);
        const { run } = entry;
        const tasks = run.tasks.filter((task) => (task.status === 'failed' || task.status === 'uncertain') && (!command.taskIds || command.taskIds.includes(task.id)));
        if (tasks.length === 0) throw failure('CONFLICT');
        for (const task of tasks) {
          task.status = 'queued';
          const meta = entry.meta.get(task.id);
          if (meta) meta.failures = 0;
        }
        delete run.answer;
        delete run.changes;
        if (run.status === 'summing') {
          cancelAll(entry);
          delete run.leadSessionId;
        }
        begin(entry);
        commit(entry);
        return view(entry);
      }
      case 'setConcurrent': {
        const entry = runOf(command.runId);
        if (!within(command.concurrent, MAX_SWARM_CONCURRENT)) throw failure('INVALID_ARGUMENT');
        entry.run.recipe.concurrent = command.concurrent;
        pump(entry);
        commit(entry);
        return view(entry);
      }
      case 'setRows': {
        const entry = runOf(command.runId);
        const { level, rows } = command;
        if (!validRows(rows) || (level === 'work' && !rows.some((row) => row.share > 0))) throw failure('INVALID_ARGUMENT');
        entry.run.recipe[level] = structuredClone(rows);
        entry.run.rows = entry.run.rows.filter((item) => item.level !== level || item.running > 0 || rows.some((row) => row.id === item.rowId));
        for (const row of rows) fact(entry, level, row.id);
        if (entry.run.status === 'paused' && entry.run.pauseReason === 'no-rows') begin(entry);
        else pump(entry);
        commit(entry);
        return view(entry);
      }
      case 'apply': {
        const entry = runOf(command.runId);
        const { changes } = entry.run;
        if (changes === undefined || changes.applied) throw failure('CONFLICT');
        changes.applied = true;
        commit(entry);
        return view(entry);
      }
      case 'deleteRun': {
        const entry = runOf(command.runId);
        cancelAll(entry);
        runs.delete(command.runId);
        commit(entry);
        return { type: 'ok' };
      }
      default: {
        const exhaustive: never = command;
        return exhaustive;
      }
    }
  }

  return {
    handlers: {
      swarm_command_v1: (args) => dispatch(decodeArgument<SwarmCommandV1>(args, 'command', commandSchema)),
    },
  };
}
