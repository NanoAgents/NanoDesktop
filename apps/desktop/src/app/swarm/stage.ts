import type { SwarmAgentV2, SwarmModelV2, SwarmRecipeV2, SwarmRoleV2, SwarmRowV2, SwarmRunV2, SwarmTaskV2 } from '../../../../../contracts/swarm-v2';
import { castOf, type Cast } from './bots';

/**
 * - `busy`: works now; `idle`: has nothing to do; `asleep`: cannot or may not work
 *   (a limit, a pause, before the start); `happy`: the run is done.
 */
export type FigureMood = 'busy' | 'idle' | 'asleep' | 'happy';

export interface StageFigure {
  /** `lead`, `work-3`, `check-1`: the same figure from one view to the next. */
  id: string;
  role: SwarmRoleV2;
  number: number;
  mood: FigureMood;
  harness: string;
  /** Of its model. */
  shape: string;
  /** Absent: a place nobody took yet, painted as the shares promise. */
  agent?: SwarmAgentV2;
}

export interface StageModel {
  /** Absent: the person gives the tasks. */
  lead?: StageFigure;
  work: StageFigure[];
  check: StageFigure[];
  /** Absent before the start. */
  result?: { done: number; failed: number; total: number; queued: number; checking: number };
}

/** Figures shown in one group; the rest of a bigger one would be dust. */
export const MAX_FIGURES = 100;
type Look = Pick<StageFigure, 'harness' | 'shape'>;

/** Looks of `count` places as the shares would deal them. */
function dealt(rows: readonly SwarmRowV2[], count: number, cast: Cast): Look[] {
  return spread(rows.map((row) => row.share), count).map((index) => look(rows[index], cast));
}

const look = (row: SwarmModelV2 | undefined, cast: Cast): Look => ({ harness: row?.harness ?? '', shape: cast(row?.harness ?? '', row?.model?.name) });

export const figureId = (role: SwarmRoleV2, number: number): string => (role === 'lead' ? 'lead' : `${role}-${number}`);

const inWork = (task: SwarmTaskV2): boolean => task.status === 'running' || task.status === 'checking' || task.status === 'merging';

export function stageOf(run: SwarmRunV2, now: number): StageModel {
  const live = run.status === 'planning' || run.status === 'working' || run.status === 'summing';
  const limited = new Set(run.rows.filter((row) => row.blocked !== undefined || (row.limitedUntil ?? 0) > now).map((row) => `${row.level}:${row.rowId}`));
  const rest: FigureMood = run.status === 'done' ? 'happy' : live ? 'idle' : 'asleep';
  const mood = (agent: SwarmAgentV2 | undefined): FigureMood =>
    agent?.busy ? 'busy' : agent && live && limited.has(`${agent.level}:${agent.rowId}`) ? 'asleep' : rest;
  const cast = castOf(run.recipe);
  const group = (role: 'work' | 'check', places: number): StageFigure[] => {
    const taken = new Map(run.agents.filter((agent) => agent.role === role).map((agent) => [agent.number, agent]));
    const figures = dealt(run.recipe[role], Math.max(places, ...taken.keys()), cast).map((expected, index): StageFigure => {
      const agent = taken.get(index + 1);
      const worn = agent ? { harness: agent.harness, shape: cast(agent.harness, agent.modelName) } : expected;
      return { id: figureId(role, index + 1), role, number: index + 1, mood: mood(agent), ...worn, ...(agent ? { agent } : {}) };
    });
    return figures.length > MAX_FIGURES ? figures.filter((figure) => figure.mood === 'busy').slice(0, MAX_FIGURES) : figures;
  };
  const lead = run.agents.find((agent) => agent.role === 'lead');
  const count = (test: (task: SwarmTaskV2) => boolean): number => run.tasks.filter(test).length;
  const open = run.tasks.length ? count((task) => task.status === 'queued' || inWork(task)) : run.recipe.concurrent;
  return {
    ...(run.recipe.lead ? { lead: { id: 'lead', role: 'lead' as const, number: 1, mood: mood(lead), ...look(run.recipe.lead, cast), ...(lead ? { agent: lead } : {}) } } : {}),
    // Never more seats than work, so a run of three tasks is not a crowd of sleepers.
    work: group('work', Math.max(1, Math.min(run.recipe.concurrent, live || open ? open : 0))),
    check: run.recipe.check.length ? group('check', 1) : [],
    result: {
      done: count((task) => task.status === 'done'),
      failed: count((task) => task.status === 'failed' || task.status === 'uncertain'),
      total: run.tasks.length,
      queued: count((task) => task.status === 'queued'),
      checking: count((task) => task.status === 'checking' || task.status === 'merging'),
    },
  };
}

/** The swarm a recipe would make, before it runs. */
export function stageOfRecipe(recipe: SwarmRecipeV2): StageModel {
  const places = Math.min(MAX_FIGURES, recipe.concurrent);
  const cast = castOf(recipe);
  const group = (role: 'work' | 'check', count: number): StageFigure[] =>
    dealt(recipe[role], count, cast).map((worn, index) => ({ id: figureId(role, index + 1), role, number: index + 1, mood: 'idle', ...worn }));
  return {
    ...(recipe.lead ? { lead: { id: 'lead', role: 'lead' as const, number: 1, mood: 'idle' as const, ...look(recipe.lead, cast) } } : {}),
    work: group('work', places),
    check: recipe.check.length ? group('check', Math.max(1, Math.round(places / 6))) : [],
  };
}

/** `count` places dealt to rows by their shares, neighbours differing. */
export function spread(shares: readonly number[], count: number): number[] {
  const total = shares.reduce((sum, share) => sum + share, 0);
  if (total <= 0) return Array.from({ length: count }, () => 0);
  const credit = shares.map(() => 0);
  return Array.from({ length: count }, () => {
    let best = 0;
    shares.forEach((share, index) => {
      credit[index] = (credit[index] ?? 0) + share;
      if ((credit[index] ?? 0) > (credit[best] ?? 0)) best = index;
    });
    credit[best] = (credit[best] ?? 0) - total;
    return best;
  });
}

export interface Point { x: number; y: number }
export interface Packing { size: number; points: Point[] }

const MAX_SIZE = 50;
const MIN_SIZE = 9;
const ROOT3 = Math.sqrt(3);

/** Cells of a honeycomb of pitch 1, nearest first in an ellipse `stretch` times as wide as it is high. */
function cells(count: number, stretch: number): Point[] {
  const reach = Math.ceil(Math.sqrt(count * stretch)) + 2;
  const found: (Point & { rank: number })[] = [];
  for (let row = -reach; row <= reach; row += 1) {
    for (let column = -reach; column <= reach; column += 1) {
      const x = column + (row % 2 === 0 ? 0 : 0.5);
      const y = (row * ROOT3) / 2;
      found.push({ x, y, rank: (x / stretch) ** 2 + y ** 2 + (Math.atan2(y, x) + Math.PI) * 1e-4 });
    }
  }
  return found.sort((a, b) => a.rank - b.rank).slice(0, count);
}

/** Places `count` figures into a box, as large as they fit; points are the centres, from the box centre. */
export function pack(count: number, width: number, height: number): Packing {
  if (count <= 0 || width <= 0 || height <= 0) return { size: 0, points: [] };
  const places = cells(count, Math.min(2.4, Math.max(0.6, width / height)));
  const xs = places.map((place) => place.x);
  const ys = places.map((place) => place.y);
  const middle: Point = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  const [wide, high] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  // The pitch is 1.24 of a figure.
  const size = Math.max(MIN_SIZE, Math.min(MAX_SIZE, width / (wide * 1.24 + 1.2), height / (high * 1.24 + 1.2)));
  const pitch = size * 1.24;
  return {
    size,
    points: places.map((place, index) => ({
      x: (place.x - middle.x) * pitch + sway(index) * size,
      y: (place.y - middle.y) * pitch + sway(index + 7) * size,
    })),
  };
}

/** A fixed small offset, so the comb looks alive. */
function sway(index: number): number {
  return Math.sin(index * 12.9898) * 0.09;
}

/** What went from one place to another between two views of a run. */
export interface Flight {
  from: string;
  to: string;
  /** Whose it is; absent for a task handed out by the person. */
  harness?: string;
  /** Sent back. */
  bad?: boolean;
}

/** `source` and `result` are the two ends of the stage; everything else is a figure. */
export function flightsBetween(before: SwarmRunV2, after: SwarmRunV2): Flight[] {
  const flights: Flight[] = [];
  const known = new Map(before.agents.map((agent) => [`${agent.role}-${agent.number}`, agent]));
  const statusOf = new Map(after.tasks.map((task) => [task.id, task.status]));
  const checked = after.recipe.check.length > 0;
  const author = (taskId: string | undefined): SwarmAgentV2 | undefined =>
    taskId === undefined ? undefined : after.agents.filter((agent) => agent.role === 'work' && agent.taskId === taskId).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  for (const agent of after.agents) {
    if (agent.role === 'lead') continue;
    const id = figureId(agent.role, agent.number);
    const old = known.get(`${agent.role}-${agent.number}`);
    const fresh = old?.attemptId !== agent.attemptId;
    if (agent.role === 'work') {
      if (fresh) flights.push({ from: 'source', to: id, ...(after.recipe.lead ? { harness: after.recipe.lead.harness } : {}) });
      if (!checked && !agent.busy && agent.outcome === 'answer' && (fresh || old?.busy)) flights.push({ from: id, to: 'result', harness: agent.harness });
      continue;
    }
    const worker = author(agent.taskId);
    if (fresh) flights.push({ from: worker ? figureId('work', worker.number) : 'work', to: id, ...(worker ? { harness: worker.harness } : {}) });
    if (!agent.busy && (fresh || old?.busy)) {
      const status = agent.taskId === undefined ? undefined : statusOf.get(agent.taskId);
      const passed = status === 'done' || status === 'merging';
      flights.push({ from: id, to: passed ? 'result' : 'work', harness: worker?.harness ?? agent.harness, ...(passed ? {} : { bad: true }) });
    }
  }
  return flights;
}
