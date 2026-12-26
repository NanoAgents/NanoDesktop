import {
  MAX_SWARM_ATTEMPTS,
  MAX_SWARM_CONCURRENT,
  MAX_SWARM_FEED,
  MAX_SWARM_SHARE,
  MAX_SWARM_TASKS,
  SWARM_ACTIVITY_EVENT_V2,
  SWARM_CHANGED_EVENT_V2,
  SWARM_PROTOCOL,
  SWARM_RUN_PREFIX,
  type SwarmActivityEventV2,
  type SwarmActivityV2,
  type SwarmAgentV2,
  type SwarmAttemptV2,
  type SwarmChangedEventV2,
  type SwarmCommandV2,
  type SwarmEntryV2,
  type SwarmErrorCodeV2,
  type SwarmLevelV2,
  type SwarmModelV2,
  type SwarmProblemV2,
  type SwarmRecipeV2,
  type SwarmResultV2,
  type SwarmRoleV2,
  type SwarmRowFactV2,
  type SwarmRowV2,
  type SwarmRunSummaryV2,
  type SwarmRunV2,
  type SwarmSavedRecipeV2,
  type SwarmSpeakerV2,
  type SwarmTaskV2,
} from '../../../../../contracts/swarm-v2';
import { liveLabel } from './catalogFake';
import type { LabEventBus } from './labBus';
import type { DesktopTimelineBlock } from './labContracts';
import type { LabHandlers } from './labHandlers';
import { arrayOf, decodeArgument, enumOf, object, option, string, tagged, u32 } from './labSchema';
import { harnessIdentitySchema, workspaceModelSchema } from './labSchemas';
import { newQueue, verifiedProject, type LabSessionRecord } from './labState';
import { labNanoLaunchReady } from './nanoAccountFake';
import type { LabSessions } from './sessionRuntime';

/**
 * UI Lab fake of `swarm_command_v2` (ADR-104): recipes and runs live in memory
 * and a run plays itself on the lab clock. No agent runs.
 */
export interface LabSwarmSpeed {
  plan: number;
  task(index: number): number;
  check: number;
  sum: number;
  say: number;
  limit: number;
}
/** The default, which the browser specs wait out on the real clock. */
export const LAB_SWARM_FAST: LabSwarmSpeed = { plan: 2_000, task: (index) => 1_500 + (index % 5) * 300, check: 600, sum: 1_500, say: 1_500, limit: 5_000 };
/** `?swarm=slow`: long enough to watch. */
export const LAB_SWARM_SLOW: LabSwarmSpeed = { plan: 4_000, task: (index) => 6_000 + ((index % 5) - 2) * 800, check: 2_500, sum: 3_000, say: 1_500, limit: 12_000 };
export const LAB_SWARM_STEP_MS = 700;
export const LAB_SWARM_ACTIVITY_MS = 500;
export const LAB_SWARM_LEAD_TASKS = 24;
const FEED_TEXT = 2_000;
const PLAN_TITLES = 5;
const ROLES: readonly SwarmRoleV2[] = ['lead', 'work', 'check'];

export function swarmSlowFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('swarm') === 'slow';
}

/** What the scripted agents are asked and what they write: `[file, English, Russian]`. */
const JOBS: readonly (readonly [string, string, string])[] = [
  ['api/users.ts', 'Check error handling in', 'Проверить обработку ошибок в'],
  ['api/auth.ts', 'Verify token expiry in', 'Проверить срок жизни токенов в'],
  ['api/upload.ts', 'Limit the body size in', 'Ограничить размер тела запроса в'],
  ['api/search.ts', 'Escape the query in', 'Экранировать запрос в'],
  ['db/pool.ts', 'Close idle connections in', 'Закрывать простаивающие соединения в'],
  ['db/migrations.ts', 'Cover rollback in', 'Покрыть тестом откат в'],
  ['lib/cache.ts', 'Fix eviction order in', 'Исправить порядок вытеснения в'],
  ['lib/retry.ts', 'Add jitter to', 'Добавить разброс пауз в'],
  ['lib/dates.ts', 'Test time zones in', 'Проверить часовые пояса в'],
  ['lib/money.ts', 'Test rounding in', 'Проверить округление в'],
  ['lib/logger.ts', 'Remove secrets from logs in', 'Убрать секреты из логов в'],
  ['ui/Table.svelte', 'Add keyboard navigation to', 'Добавить управление с клавиатуры в'],
  ['ui/Dialog.svelte', 'Return focus after closing', 'Возвращать фокус после закрытия'],
  ['ui/Form.svelte', 'Show field errors in', 'Показывать ошибки полей в'],
  ['ui/Toast.svelte', 'Announce messages in', 'Озвучивать сообщения в'],
  ['ui/Chart.svelte', 'Handle empty data in', 'Обработать пустые данные в'],
  ['jobs/email.ts', 'Make delivery idempotent in', 'Исключить повторную отправку в'],
  ['jobs/cleanup.ts', 'Batch deletions in', 'Удалять пачками в'],
  ['jobs/report.ts', 'Stream large exports in', 'Отдавать большие выгрузки потоком в'],
  ['config/env.ts', 'Validate settings in', 'Проверять настройки при запуске в'],
  ['server/router.ts', 'Remove dead routes from', 'Убрать мёртвые маршруты из'],
  ['server/limits.ts', 'Add rate limits to', 'Добавить ограничение частоты в'],
  ['scripts/build.ts', 'Speed up incremental builds in', 'Ускорить повторную сборку в'],
  ['tests/fixtures.ts', 'Deduplicate fixtures in', 'Убрать дубли фикстур в'],
  ['api/billing.ts', 'Reject negative amounts in', 'Отклонять отрицательные суммы в'],
  ['api/export.ts', 'Check access rights in', 'Проверить права доступа в'],
  ['lib/ids.ts', 'Replace predictable ids in', 'Заменить угадываемые идентификаторы в'],
  ['ui/Menu.svelte', 'Close on Escape in', 'Закрывать по Escape в'],
  ['jobs/sync.ts', 'Resume interrupted sync in', 'Продолжать прерванную синхронизацию в'],
  ['server/health.ts', 'Report dependency state in', 'Показывать состояние зависимостей в'],
];

function labTasks(count: number, russian: boolean, offset = 0): { title: string; brief: string }[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) => {
    const at = offset + index;
    const [file, en, ru] = JOBS[at % JOBS.length] ?? ['src', 'Check', 'Проверить'];
    const round = Math.floor(at / JOBS.length);
    const title = `${russian ? ru : en} ${file}${round > 0 ? ` (${round + 1})` : ''}`;
    const brief = russian
      ? `${title}\n\nИзмени только \`src/${file}\` и его тесты. В ответе: что было не так и чем это проверено.`
      : `${title}\n\nChange only \`src/${file}\` and its tests. Answer with what was wrong and how you checked it.`;
    return { title, brief };
  });
}

/** One line, a list, a list with code, or a report long enough to be cut in the feed. */
function reportText(title: string, index: number, russian: boolean): string {
  const head = russian ? `Готово: ${title}.` : `Done: ${title}.`;
  const list = russian
    ? '- пустой ввод теперь отклоняется\n- ошибка доходит до вызывающего кода\n- добавлен тест на отказ'
    : '- empty input is now rejected\n- the error reaches the caller\n- added a test for the failure';
  const code = "```ts\nif (!input) throw new AppError('INVALID_ARGUMENT');\n```";
  switch (index % 4) {
    case 0:
      return head;
    case 1:
      return `${head}\n\n${list}`;
    case 2:
      return `${head}\n\n${list}\n\n${code}`;
    default: {
      const cases = Array.from({ length: 36 }, (_, at) => russian
        ? `${at + 1}. Случай ${at + 1}: вход проверен, поведение совпадает с ожидаемым.`
        : `${at + 1}. Case ${at + 1}: the input is checked and the behaviour matches what is expected.`).join('\n');
      return `## ${head}\n\n${list}\n\n${code}\n\n### ${russian ? 'Проверенные случаи' : 'Checked cases'}\n\n${cases}`;
    }
  }
}

const NOTES: readonly (readonly [string, string])[] = [
  ['Errors are wrapped in `AppError`; do not throw bare strings.', 'Ошибки оборачиваются в `AppError`, голые строки не бросать.'],
  ['Tests need `TZ=UTC`, otherwise the date checks fail.', 'Тестам нужен `TZ=UTC`, иначе проверки дат падают.'],
  ['Shared fixtures live in `tests/fixtures.ts`; reuse them.', 'Общие фикстуры лежат в `tests/fixtures.ts`, используйте их.'],
];

function noteText(index: number, russian: boolean): string {
  return NOTES[Math.floor(index / 6) % NOTES.length]?.[russian ? 1 : 0] ?? '';
}

function reviewText(back: boolean, russian: boolean): string {
  if (back) return russian ? 'Нет теста на отказ: сценарий с пустым вводом не проверен.' : 'No test for the failure: empty input is not covered.';
  return russian ? 'Принято.' : 'Accepted.';
}

function sayTexts(add: boolean, russian: boolean): string {
  if (add) return russian ? 'Добавил задачи в план.' : 'I added the tasks to the plan.';
  return russian ? 'Принято, учту в итоге.' : 'Noted, the result will take it into account.';
}

function answerText(title: string, done: readonly string[], total: number, russian: boolean): string {
  const count = russian ? `Готово задач: ${done.length} из ${total}.` : `${done.length} of ${total} tasks are done.`;
  return `## ${title}\n\n${count}\n\n${done.slice(0, 5).map((item) => `- ${item}`).join('\n')}`;
}

interface ToolStep { toolName: string; label: string; title: string; output: string }

function toolSteps(role: SwarmRoleV2, access: SwarmRecipeV2['access'], seed: number): ToolStep {
  const [file] = JOBS[seed % JOBS.length] ?? ['index.ts'];
  const read: ToolStep = { toolName: 'read', label: 'Read', title: `src/${file}`, output: `${40 + (seed % 200)} lines` };
  const bash: ToolStep = { toolName: 'bash', label: 'Command', title: seed % 2 ? 'pnpm test' : `pnpm exec vitest run src/${file}`, output: `${3 + (seed % 20)} passed` };
  const edit: ToolStep = { toolName: 'edit', label: 'Edit', title: `src/${file}`, output: `+${1 + (seed % 30)} -${seed % 9}` };
  const grep: ToolStep = { toolName: 'grep', label: 'Search', title: ['AppError', 'TODO', 'throw new', 'await fetch'][seed % 4] ?? 'TODO', output: `${1 + (seed % 12)} matches` };
  const all = role === 'lead' ? [read, grep] : role === 'check' || access === 'read' ? [read, bash, grep] : [read, bash, edit, grep];
  return all[seed % all.length] ?? read;
}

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
  feed: { runId: string, before: option(u32), after: option(u32), limit: option(u32) },
  entry: { runId: string, seq: u32 },
  say: { runId: string, text: string },
  pause: { runId: string },
  resume: { runId: string },
  stop: { runId: string },
  retry: { runId: string, taskIds: option(arrayOf(string)) },
  setConcurrent: { runId: string, concurrent: u32 },
  setRows: { runId: string, level: enumOf(['work', 'strong', 'check']), rows: arrayOf(rowSchema) },
  apply: { runId: string },
  deleteRun: { runId: string },
});

const READS: ReadonlySet<SwarmCommandV2['type']> = new Set(['recipes', 'check', 'runs', 'run', 'task', 'feed', 'entry']);

interface TaskMeta {
  brief: string;
  attempts: SwarmAttemptV2[];
  /** Failed work attempts since the start or the person's last retry. */
  failures: number;
  /** The scripted single failure already happened. */
  stumbled: boolean;
  /** The scripted single rejection by a reviewer already happened. */
  returned: boolean;
}

/** An attempt that is still running. */
interface Turn {
  attempt: SwarmAttemptV2;
  agent: SwarmAgentV2;
  seed: number;
  startedMs: number;
  step: number;
}

interface LeadJob {
  prompt: string;
  ms: number;
  start?(): void;
  finish(turn: Turn): void;
}

interface LabRun {
  run: SwarmRunV2;
  meta: Map<string, TaskMeta>;
  russian: boolean;
  feed: SwarmEntryV2[];
  turns: Map<string, Turn>;
  leadTurn: Turn | undefined;
  leadQueue: LeadJob[];
  /** Tasks covered by the lead's last result. */
  answered: number | undefined;
  ticking: boolean;
  /** Smooth weighted round robin credit per `level:rowId`. */
  credits: Map<string, number>;
  cancels: Set<() => void>;
  limitedOnce: boolean;
}

function failure(code: SwarmErrorCodeV2): { code: SwarmErrorCodeV2; message: string; recoverable: boolean } {
  return { code, message: code, recoverable: true };
}

function validRows(rows: readonly SwarmRowV2[]): boolean {
  return rows.every((row) => row.id !== '' && row.share <= MAX_SWARM_SHARE) && new Set(rows.map((row) => row.id)).size === rows.length;
}

const within = (value: number, max: number): boolean => value >= 1 && value <= max;

export function createLabSwarm(
  runtime: LabSessions,
  bus: LabEventBus,
  slow: boolean = typeof window !== 'undefined' && swarmSlowFromSearch(window.location?.search ?? ''),
): { handlers: LabHandlers } {
  const speed = slow ? LAB_SWARM_SLOW : LAB_SWARM_FAST;
  const { state, clock } = runtime;
  const recipes = new Map<string, SwarmSavedRecipeV2>();
  const runs = new Map<string, LabRun>();

  const available = (harness: SwarmModelV2['harness']): boolean => {
    if (state.harnesses.find((summary) => summary.kind === harness)?.status !== 'available') return false;
    if (harness !== 'nano') return true;
    const status = state.nanoAccount?.status();
    return status !== undefined && labNanoLaunchReady(status);
  };

  function problems(recipe: SwarmRecipeV2): SwarmProblemV2[] {
    const found: SwarmProblemV2[] = [];
    if (recipe.work.length === 0) found.push({ code: 'no-rows', level: 'work' });
    else if (recipe.work.every((row) => row.share === 0)) found.push({ code: 'no-share', level: 'work' });
    const model = (item: SwarmModelV2, level: SwarmLevelV2, rowId: string | undefined): void => {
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

  const inFlight = (task: SwarmTaskV2): boolean => task.status === 'running' || task.status === 'checking';

  function commit(entry: LabRun): void {
    const { run } = entry;
    run.revision += 1;
    run.updatedAt = clock.iso();
    run.total = run.tasks.length;
    run.done = run.tasks.filter((task) => task.status === 'done').length;
    run.running = run.tasks.filter(inFlight).length;
    const event: SwarmChangedEventV2 = { protocol: SWARM_PROTOCOL, runId: run.id, workspaceId: run.workspaceId, revision: run.revision };
    bus.emit(SWARM_CHANGED_EVENT_V2, event);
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
    entry.ticking = false;
    for (const row of entry.run.rows) delete row.limitedUntil;
  }

  function fact(entry: LabRun, level: SwarmLevelV2, rowId: string): SwarmRowFactV2 {
    let found = entry.run.rows.find((row) => row.level === level && row.rowId === rowId);
    if (found === undefined) {
      found = { level, rowId, started: 0, running: 0, done: 0, failed: 0 };
      entry.run.rows.push(found);
    }
    return found;
  }

  /** `undefined`: nothing of this level can start now. */
  function pick(entry: LabRun, level: 'work' | 'strong' | 'check'): SwarmRowV2 | undefined {
    const { recipe } = entry.run;
    const limited = (row: SwarmRowV2): boolean => fact(entry, level, row.id).limitedUntil !== undefined;
    const usable = recipe[level].filter((row) => available(row.harness) && (recipe.onLimit === 'wait' || !limited(row)));
    const shared = usable.filter((row) => row.share > 0);
    const candidates = shared.length > 0 ? shared : usable;
    const weight = (row: SwarmRowV2): number => (shared.length > 0 ? row.share : 1);
    const next = candidates.map((row) => ({ row, credit: (entry.credits.get(`${level}:${row.id}`) ?? 0) + weight(row) }));
    let best = next[0];
    for (const item of next) if (best !== undefined && item.credit > best.credit) best = item;
    if (best === undefined || limited(best.row)) return undefined;
    best.credit -= candidates.reduce((sum, row) => sum + weight(row), 0);
    for (const item of next) entry.credits.set(`${level}:${item.row.id}`, item.credit);
    return best.row;
  }

  function note(entry: LabRun, item: Omit<SwarmEntryV2, 'seq' | 'at'>): void {
    const seq = entry.feed.length + 1;
    entry.feed.push({ seq, at: clock.iso(), ...item });
    entry.run.lastSeq = seq;
  }

  const HOST: SwarmSpeakerV2 = { role: 'host' };
  const PERSON: SwarmSpeakerV2 = { role: 'person' };

  function status(entry: LabRun, value: NonNullable<SwarmEntryV2['status']>): void {
    const { pauseReason } = entry.run;
    note(entry, { kind: 'status', from: HOST, status: value, ...(value === 'paused' && pauseReason ? { pauseReason } : {}) });
  }

  function speaker({ role, number, harness, modelName }: SwarmAgentV2): SwarmSpeakerV2 {
    return { role, number, harness, ...(modelName ? { modelName } : {}) };
  }

  const about = (task: SwarmTaskV2): { taskId: string; taskTitle: string } => ({ taskId: task.id, taskTitle: task.title });

  function sessionBlock(record: LabSessionRecord, block: DesktopTimelineBlock): void {
    const stored = { ...block, createdAt: clock.iso() };
    record.blocks.push(stored);
    // Only a chat somebody opened gets events; the others stay out of the catalog.
    if (record.shown && record.live) runtime.publish(record, { type: 'block', block: stored });
  }

  /** A free place of the role that the same model held before, else a new one. */
  function place(run: SwarmRunV2, role: SwarmRoleV2, model: SwarmModelV2): { number: number; done: number } {
    for (let number = 1; ; number += 1) {
      const found = run.agents.find((agent) => agent.role === role && agent.number === number);
      if (found === undefined) return { number, done: 0 };
      if (!found.busy && (role === 'lead' || (found.harness === model.harness && found.modelName === model.model?.name))) return { number, done: found.done };
    }
  }

  function spawn(entry: LabRun, level: SwarmLevelV2, model: SwarmModelV2, rowId: string | undefined, task: SwarmTaskV2 | undefined, prompt: string): Turn {
    const { run } = entry;
    const created: SwarmAttemptV2 = {
      id: state.ids.next('swarm-attempt'),
      level,
      ...(rowId === undefined ? {} : { rowId }),
      harness: model.harness,
      ...(model.model ? { modelName: model.model.name } : {}),
      sessionId: state.ids.next('swarm-session'),
      outcome: 'running',
      startedAt: clock.iso(),
    };
    const role: SwarmRoleV2 = level === 'lead' ? 'lead' : level === 'check' ? 'check' : 'work';
    const { number, done } = place(run, role, model);
    const agent: SwarmAgentV2 = {
      role, number, busy: true, done, attemptId: created.id, level,
      ...(rowId === undefined ? {} : { rowId }),
      harness: created.harness,
      ...(created.modelName ? { modelName: created.modelName } : {}),
      sessionId: created.sessionId,
      ...(task ? { taskId: task.id } : {}),
      outcome: 'running',
      startedAt: created.startedAt,
      activity: { kind: 'thinking' },
    };
    run.agents = [...run.agents.filter((item) => item.role !== role || item.number !== number), agent]
      .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.number - b.number);
    const { sessionId } = created;
    const record: LabSessionRecord = {
      id: sessionId, workspaceId: run.workspaceId, harness: model.harness, title: task?.title ?? run.title,
      ...(model.model ? { model: model.model } : {}), runId: `${SWARM_RUN_PREFIX}${run.id}`,
      updatedAt: clock.iso(), permissionMode: 'read-only', revision: 1,
      blocks: [{ id: `${sessionId}-task`, kind: 'user', label: 'You', status: 'complete', text: prompt }],
      usage: [], composer: newQueue(), turnSerial: 0,
    };
    state.sessions.set(sessionId, record);
    runtime.open(record, 'running');
    const turn: Turn = { attempt: created, agent, seed: number * 7 + (task ? run.tasks.indexOf(task) : 0), startedMs: clock.now(), step: 0 };
    entry.turns.set(created.id, turn);
    tick(entry);
    return turn;
  }

  /** What every busy agent does now; one event for those that moved on. */
  function tick(entry: LabRun): void {
    if (entry.ticking || entry.turns.size === 0) return;
    entry.ticking = true;
    schedule(entry, LAB_SWARM_ACTIVITY_MS, () => {
      entry.ticking = false;
      const items: SwarmActivityEventV2['items'] = [];
      for (const turn of entry.turns.values()) {
        const step = Math.floor((clock.now() - turn.startedMs) / LAB_SWARM_STEP_MS);
        if (step === turn.step) continue;
        turn.step = step;
        const phase = step % 5;
        let activity: SwarmActivityV2 = { kind: phase === 0 ? 'thinking' : 'writing' };
        if (phase > 0 && phase < 4) {
          const tool = toolSteps(turn.agent.role, entry.run.recipe.access, turn.seed + step);
          activity = { kind: 'tool', toolName: tool.toolName, label: tool.label, title: tool.title };
          const record = state.sessions.get(turn.attempt.sessionId);
          if (record) {
            sessionBlock(record, {
              id: `${record.id}-tool-${step}`, kind: 'tool', label: liveLabel(record.harness, 'tool'), title: tool.title,
              toolName: tool.toolName, text: tool.output, collapsible: true, status: 'complete',
            });
          }
        }
        if (JSON.stringify(activity) === JSON.stringify(turn.agent.activity)) continue;
        turn.agent.activity = activity;
        items.push({ attemptId: turn.attempt.id, activity });
      }
      if (items.length > 0) {
        const event: SwarmActivityEventV2 = { protocol: SWARM_PROTOCOL, runId: entry.run.id, workspaceId: entry.run.workspaceId, items };
        bus.emit(SWARM_ACTIVITY_EVENT_V2, event);
      }
      tick(entry);
    });
  }

  function attempt(entry: LabRun, task: SwarmTaskV2, level: 'work' | 'strong' | 'check', row: SwarmRowV2): Turn {
    const record = fact(entry, level, row.id);
    record.started += 1;
    record.running += 1;
    const turn = spawn(entry, level, row, row.id, task, entry.meta.get(task.id)?.brief ?? task.title);
    entry.meta.get(task.id)?.attempts.push(turn.attempt);
    return turn;
  }

  /** `written` is what the agent's own chat holds: the JSON the swarm reads, as with a real agent. */
  function end(entry: LabRun, turn: Turn, outcome: SwarmAttemptV2['outcome'], text: string | undefined, written = text): void {
    const { attempt: item, agent } = turn;
    entry.turns.delete(item.id);
    item.outcome = outcome;
    item.endedAt = clock.iso();
    Object.assign(agent, { busy: false, outcome, endedAt: item.endedAt, done: agent.done + (outcome === 'answer' ? 1 : 0) });
    delete agent.activity;
    const session = state.sessions.get(item.sessionId);
    if (text !== undefined) {
      item.text = text;
      if (session) sessionBlock(session, { id: `${item.sessionId}-answer`, kind: 'assistant', label: liveLabel(item.harness, 'assistant'), status: 'complete', text: written });
    }
    if (session?.live) {
      session.live.status = 'idle';
      session.updatedAt = item.endedAt;
      if (session.shown) runtime.publishSession(session);
      session.live = undefined;
    }
    if (item.rowId === undefined) return;
    const record = fact(entry, item.level, item.rowId);
    record.running = Math.max(0, record.running - 1);
    if (outcome === 'answer') record.done += 1;
    if (outcome === 'failed') record.failed += 1;
  }

  function lead(entry: LabRun): void {
    const model = entry.run.recipe.lead;
    if (!model || entry.leadTurn) return;
    const job = entry.leadQueue.shift();
    if (!job) return;
    job.start?.();
    const turn = spawn(entry, 'lead', model, undefined, undefined, job.prompt);
    entry.leadTurn = turn;
    schedule(entry, job.ms, () => {
      entry.leadTurn = undefined;
      job.finish(turn);
      lead(entry);
      commit(entry);
    });
  }

  function finishTask(entry: LabRun, task: SwarmTaskV2): void {
    task.status = 'done';
    delete task.note;
    if (entry.run.recipe.access !== 'read') task.files = 1;
  }

  /** A rejected or failed piece of work: queued again while attempts remain. */
  function reject(entry: LabRun, task: SwarmTaskV2, reason: string): void {
    const meta = entry.meta.get(task.id);
    if (!meta) return;
    meta.failures += 1;
    task.note = reason;
    task.status = meta.failures < entry.run.recipe.attempts ? 'queued' : 'failed';
  }

  function review(entry: LabRun, task: SwarmTaskV2, index: number, author: SwarmSpeakerV2): void {
    const { recipe } = entry.run;
    if (recipe.check.length === 0 && !recipe.checkCommand) {
      finishTask(entry, task);
      return;
    }
    task.status = 'checking';
    const row = pick(entry, 'check');
    const reviewing = row === undefined ? undefined : attempt(entry, task, 'check', row);
    schedule(entry, speed.check, () => {
      const meta = entry.meta.get(task.id);
      const back = reviewing !== undefined && meta !== undefined && !meta.returned && index % 9 === 4;
      const verdict = reviewText(back, entry.russian);
      if (reviewing !== undefined) {
        end(entry, reviewing, 'answer', verdict, JSON.stringify(back ? { pass: false, reason: verdict } : { pass: true }));
        note(entry, { kind: back ? 'returned' : 'accepted', from: speaker(reviewing.agent), about: author, ...about(task), ...(back ? { text: verdict } : {}) });
      }
      if (back) {
        meta.returned = true;
        reject(entry, task, verdict);
      } else {
        task.verified = true;
        finishTask(entry, task);
      }
      pump(entry);
      commit(entry);
    });
  }

  /** Halfway through, one work row hits its limit: that attempt ends and the row rests. */
  function limits(entry: LabRun, level: string, rowId: string): boolean {
    const { tasks } = entry.run;
    if (entry.limitedOnce || level !== 'work' || tasks.length < 8 || tasks.filter((task) => task.status === 'done').length < Math.ceil(tasks.length / 2)) return false;
    entry.limitedOnce = true;
    fact(entry, 'work', rowId).limitedUntil = clock.now() + speed.limit;
    schedule(entry, speed.limit, () => {
      delete fact(entry, 'work', rowId).limitedUntil;
      pump(entry);
      commit(entry);
    });
    return true;
  }

  function work(entry: LabRun, task: SwarmTaskV2, index: number): boolean {
    const meta = entry.meta.get(task.id);
    if (meta === undefined) return false;
    const level = meta.failures > 0 && entry.run.recipe.strong.length > 0 ? 'strong' : 'work';
    const row = pick(entry, level);
    if (row === undefined) return false;
    const current = attempt(entry, task, level, row);
    Object.assign(task, { status: 'running', attempts: task.attempts + 1, level, rowId: row.id, sessionId: current.attempt.sessionId });
    schedule(entry, speed.task(index), () => {
      const from = speaker(current.agent);
      if (limits(entry, level, row.id)) {
        end(entry, current, 'limited', undefined);
        task.status = 'queued';
        note(entry, { kind: 'limited', from, ...about(task) });
      } else if (index % 11 === 10 && !meta.stumbled) {
        meta.stumbled = true;
        const reason = entry.russian ? 'Ожидаемый результат не получен.' : 'The expected output was missing.';
        end(entry, current, 'failed', reason);
        reject(entry, task, reason);
        note(entry, { kind: 'failed', from, ...about(task), text: reason });
      } else {
        const text = reportText(task.title, index, entry.russian);
        end(entry, current, 'answer', text);
        note(entry, { kind: 'report', from, ...about(task), text });
        if (index % 6 === 2) note(entry, { kind: 'note', from, ...about(task), text: noteText(index, entry.russian) });
        review(entry, task, index, from);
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
        status(entry, 'paused');
      }
      return;
    }
    // The lead may still add tasks.
    if (entry.leadTurn || entry.leadQueue.length > 0) return;
    if (entry.answered === run.tasks.length || !run.recipe.lead) finish(entry);
    else summarize(entry);
  }

  function merged(run: SwarmRunV2): void {
    const files = run.tasks.filter((task) => task.status === 'done').length;
    if (run.recipe.access !== 'read' && files > 0) run.changes = { branch: `swarm/${run.id}`, files, applied: run.changes?.applied === true && run.changes.files === files };
  }

  function finish(entry: LabRun): void {
    entry.run.status = 'done';
    merged(entry.run);
    status(entry, 'done');
  }

  function summarize(entry: LabRun): void {
    const { run } = entry;
    run.status = 'summing';
    entry.leadQueue.push({
      prompt: run.goal || run.title,
      ms: speed.sum,
      finish: (turn) => {
        const done = run.tasks.filter((task) => task.status === 'done').map((task) => task.title);
        run.answer = answerText(run.title, done, run.tasks.length, entry.russian);
        entry.answered = run.tasks.length;
        end(entry, turn, 'answer', run.answer);
        note(entry, { kind: 'answer', from: speaker(turn.agent), text: run.answer });
        finish(entry);
      },
    });
    lead(entry);
  }

  function addTasks(entry: LabRun, tasks: readonly { title: string; brief: string }[], from: SwarmSpeakerV2): void {
    if (tasks.length === 0) return;
    for (const { title, brief } of tasks) {
      const task: SwarmTaskV2 = { id: state.ids.next('swarm-task'), title, status: 'queued', attempts: 0, verified: false };
      entry.run.tasks.push(task);
      entry.meta.set(task.id, { brief, attempts: [], failures: 0, stumbled: false, returned: false });
    }
    note(entry, { kind: 'plan', from, count: tasks.length, titles: tasks.slice(0, PLAN_TITLES).map((task) => task.title) });
  }

  const own = (entry: LabRun, lines: readonly string[]): { title: string; brief: string }[] =>
    lines.map((line) => ({ title: line, brief: `${line}\n\n${entry.run.goal}`.trim() }));

  /** Planning when the lead still has to split the goal, otherwise the queue. */
  function begin(entry: LabRun): void {
    const { run } = entry;
    delete run.pauseReason;
    if (run.tasks.length > 0) {
      run.status = 'working';
      pump(entry);
      lead(entry);
      return;
    }
    run.status = 'planning';
    entry.leadQueue.push({
      prompt: run.goal,
      ms: speed.plan,
      finish: (turn) => {
        const tasks = labTasks(Math.min(LAB_SWARM_LEAD_TASKS, run.recipe.maxTasks), entry.russian);
        end(entry, turn, 'answer', tasks.map((task) => `- ${task.title}`).join('\n'), JSON.stringify({ tasks }));
        addTasks(entry, tasks, speaker(turn.agent));
        run.status = 'working';
        pump(entry);
      },
    });
    lead(entry);
  }

  /** The person writes; the lead answers, or without one every line is a task. */
  function say(entry: LabRun, text: string): void {
    const { run } = entry;
    const message = text.trim();
    const lines = message.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (!message || (!run.recipe.lead && run.tasks.length + lines.length > MAX_SWARM_TASKS)) throw failure('INVALID_ARGUMENT');
    note(entry, { kind: 'message', from: PERSON, text: message });
    const goOn = (): void => {
      if (run.status !== 'done') return;
      run.status = 'working';
      status(entry, 'resumed');
    };
    const stopped = run.status === 'paused' || run.status === 'stopped';
    if (run.recipe.lead) {
      entry.leadQueue.push({
        prompt: message,
        ms: speed.say,
        start: goOn,
        finish: (turn) => {
          const add = /добав|add/i.test(message);
          const reply = sayTexts(add, entry.russian);
          const tasks = add ? labTasks(Math.min(3, MAX_SWARM_TASKS - run.tasks.length), entry.russian, run.tasks.length) : [];
          end(entry, turn, 'answer', reply, JSON.stringify({ reply, tasks }));
          note(entry, { kind: 'message', from: speaker(turn.agent), text: reply });
          if (add) addTasks(entry, tasks, speaker(turn.agent));
          pump(entry);
        },
      });
    } else {
      addTasks(entry, own(entry, lines), PERSON);
      goOn();
    }
    if (stopped) {
      status(entry, 'resumed');
      begin(entry);
    } else {
      lead(entry);
      pump(entry);
    }
  }

  /** Ends the running attempts and puts their tasks back in the queue. */
  function halt(entry: LabRun): void {
    cancelAll(entry);
    for (const turn of [...entry.turns.values()]) end(entry, turn, 'stopped', undefined);
    for (const task of entry.run.tasks) if (inFlight(task)) task.status = 'queued';
    entry.leadTurn = undefined;
    entry.leadQueue = [];
  }

  function summary(run: SwarmRunV2): SwarmRunSummaryV2 {
    const { id, workspaceId, title, status, createdAt, updatedAt, done, total } = run;
    return { id, workspaceId, title, status, createdAt, updatedAt, done, total };
  }

  function start(command: Extract<SwarmCommandV2, { type: 'start' }>): LabRun {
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
      run: { id, workspaceId: command.workspaceId, title, status: 'working', createdAt: at, updatedAt: at, done: 0, total: 0, revision: 0, goal, recipe, tasks: [], rows: [], running: 0, agents: [], lastSeq: 0 },
      meta: new Map(),
      russian: /[а-яё]/i.test([goal, ...(items ?? [])].join(' ')),
      feed: [],
      turns: new Map(),
      leadTurn: undefined,
      leadQueue: [],
      answered: undefined,
      ticking: false,
      credits: new Map(),
      cancels: new Set(),
      limitedOnce: false,
    };
    for (const level of ['work', 'strong', 'check'] as const) for (const row of recipe[level]) fact(entry, level, row.id);
    note(entry, { kind: 'goal', from: PERSON, text: goal || title });
    if (items?.length) addTasks(entry, own(entry, items), PERSON);
    runs.set(id, entry);
    begin(entry);
    commit(entry);
    return entry;
  }

  function shortened(item: SwarmEntryV2): SwarmEntryV2 {
    const copy = structuredClone(item);
    const characters = [...(copy.text ?? '')];
    return characters.length > FEED_TEXT ? { ...copy, text: characters.slice(0, FEED_TEXT).join(''), cut: true } : copy;
  }

  const view = (entry: LabRun): SwarmResultV2 => ({ type: 'run', run: structuredClone(entry.run) });
  const recipeList = (): SwarmResultV2 => ({ type: 'recipes', recipes: structuredClone([...recipes.values()]) });

  function dispatch(command: SwarmCommandV2): SwarmResultV2 {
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
      case 'feed': {
        const { feed } = runOf(command.runId);
        const { before, after, limit = 50 } = command;
        if (!within(limit, MAX_SWARM_FEED)) throw failure('INVALID_ARGUMENT');
        const found = feed.filter((item) => (before === undefined || item.seq < before) && (after === undefined || item.seq > after));
        const entries = after === undefined ? found.slice(-limit) : found.slice(0, limit);
        return { type: 'feed', entries: entries.map(shortened), more: found.length > limit };
      }
      case 'entry': {
        const found = runOf(command.runId).feed.find((item) => item.seq === command.seq);
        if (found === undefined) throw failure('NOT_FOUND');
        return { type: 'entry', entry: structuredClone(found) };
      }
      case 'say': {
        const entry = runOf(command.runId);
        say(entry, command.text);
        commit(entry);
        return view(entry);
      }
      case 'pause': {
        const entry = runOf(command.runId);
        if (entry.run.status !== 'working' && entry.run.status !== 'planning') throw failure('CONFLICT');
        // Running tasks finish; planning has nothing to keep.
        if (entry.run.status === 'planning') halt(entry);
        entry.run.status = 'paused';
        entry.run.pauseReason = 'person';
        status(entry, 'paused');
        commit(entry);
        return view(entry);
      }
      case 'resume': {
        const entry = runOf(command.runId);
        if (entry.run.status !== 'paused' && entry.run.status !== 'stopped') throw failure('CONFLICT');
        status(entry, 'resumed');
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
        status(entry, 'stopped');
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
        entry.answered = undefined;
        if (run.status === 'summing') halt(entry);
        status(entry, 'resumed');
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
        status(entry, 'applied');
        commit(entry);
        return view(entry);
      }
      case 'deleteRun': {
        const entry = runOf(command.runId);
        halt(entry);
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
      swarm_command_v2: (args) => dispatch(decodeArgument<SwarmCommandV2>(args, 'command', commandSchema)),
    },
  };
}
