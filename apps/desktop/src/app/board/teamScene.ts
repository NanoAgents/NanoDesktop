import type { BoardV1, CardV1 } from '../../host-api/boardClient';
import type { TeammateV1 } from '../../host-api/teammatesClient';
import { shapesFor } from '../swarm/modelLooks';
import type { FigureMood, Point } from '../swarm/stage';
import { childrenOf, isCycleRoot, isDelivered, isReviewing, liveRunOf, waitingForPerson } from './situation';

/** Who stands on the stage of a board and what they do. */
export interface TeamFigure {
  teammate: TeammateV1;
  shape: string;
  mood: FigureMood;
  /** The card they work on now. */
  card: CardV1 | undefined;
  /** More cards that wait for them. */
  queued: number;
  delivered: number;
}
export interface TeamScene {
  /** The director's card of the cycle on the stage. */
  root: CardV1 | undefined;
  lead: TeamFigure | undefined;
  reviewing: boolean;
  workers: TeamFigure[];
  done: number;
  total: number;
  waiting: CardV1[];
  live: boolean;
}

const DAY_MS = 86_400_000;

/** One shape per teammate, never twice while shapes last. */
export function teamShapes(team: readonly TeammateV1[]): Map<string, string> {
  const shapes = new Map<string, string>();
  const taken = new Set<string>();
  for (const teammate of [...team].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))) {
    const fit = shapesFor('', teammate.handle);
    const shape = fit.find((item) => !taken.has(item)) ?? fit[0] ?? 'circle';
    taken.add(shape);
    shapes.set(teammate.id, shape);
  }
  return shapes;
}

/** The cycle in motion, else the newest open one. */
function currentRoot(board: BoardV1): CardV1 | undefined {
  const roots = board.cards.filter((card) => isCycleRoot(card) && card.status !== 'done' && card.status !== 'cancelled');
  const moving = (root: CardV1): number => (liveRunOf(root) || childrenOf(board, root).some((card) => card.claim) ? 1 : 0);
  return roots.sort((left, right) => moving(right) - moving(left) || right.number - left.number)[0];
}

export function teamScene(board: BoardV1, team: readonly TeammateV1[], now: number): TeamScene {
  const root = currentRoot(board);
  const shapes = teamShapes(team);
  const recent = (card: CardV1): boolean => card.closedAt === undefined || now - Date.parse(card.closedAt) < DAY_MS;
  const scope = (root ? childrenOf(board, root) : board.cards.filter((card) => card.assignee !== undefined && recent(card)))
    .filter((card) => card.status !== 'cancelled' && card.status !== 'backlog');
  const queuedIds = new Set([...board.pendingStarts, ...(board.queuedStarts ?? [])].map((item) => item.cardId));
  const figure = (teammate: TeammateV1): TeamFigure => {
    const own = board.cards.filter((card) => card.assignee === teammate.id && card.status !== 'done' && card.status !== 'cancelled');
    const card = own.find((item) => liveRunOf(item) !== undefined);
    const queued = own.filter((item) => item !== card && (item.status === 'todo' || queuedIds.has(item.id))).length;
    const delivered = scope.filter((item) => item.assignee === teammate.id && isDelivered(item)).length;
    return {
      teammate,
      shape: shapes.get(teammate.id) ?? 'circle',
      mood: card ? 'busy' : !teammate.enabled ? 'asleep' : delivered && !queued ? 'happy' : 'idle',
      card,
      queued,
      delivered,
    };
  };
  const leadMate = root ? team.find((item) => item.id === root.assignee) : undefined;
  const workers = team.filter((item) => item !== leadMate).map(figure);
  return {
    root,
    lead: leadMate ? figure(leadMate) : undefined,
    reviewing: root !== undefined && isReviewing(root),
    workers,
    done: scope.filter(isDelivered).length,
    total: scope.length,
    waiting: waitingForPerson(board),
    live: board.cards.some((card) => liveRunOf(card) !== undefined),
  };
}

/** Work that went from one place to another. `source`: who hands out; `result`: the finished pile; else a teammate. */
export interface TeamFlight { from: string; to: string; of: string | undefined; bad: boolean }

export function teamFlights(before: BoardV1, after: BoardV1): TeamFlight[] {
  const old = new Map(before.cards.map((card) => [card.id, card]));
  const flights: TeamFlight[] = [];
  for (const card of after.cards) {
    const known = new Set(old.get(card.id)?.activity.map((item) => item.id));
    const fresh = card.activity.filter((item) => !known.has(item.id)).map((item) => item.change);
    if (!fresh.length) continue;
    const root = after.cards.find((item) => item.id === card.parentId && isCycleRoot(item));
    const returned = root !== undefined && (root.reviewRound ?? 0) > (old.get(root.id)?.reviewRound ?? 0);
    if (isCycleRoot(card)) {
      if (fresh.some((change) => change.type === 'moved' && change.to === 'inReview')) flights.push({ from: 'source', to: 'result', of: card.assignee, bad: false });
      continue;
    }
    if (card.assignee === undefined) continue;
    const handed = fresh.some((change) => change.type === 'assigned' || change.type === 'queued') || !old.has(card.id) || (fresh.some((change) => change.type === 'runStarted') && !old.get(card.id)?.assignee);
    if (handed) flights.push({ from: 'source', to: card.assignee, of: root?.assignee, bad: returned });
    if (fresh.some((change) => change.type === 'runFinished' && change.outcome === 'succeeded')) flights.push({ from: card.assignee, to: root ? 'source' : 'result', of: card.assignee, bad: false });
    else if (fresh.some((change) => change.type === 'moved' && change.to === 'done') && !root) flights.push({ from: card.assignee, to: 'result', of: card.assignee, bad: false });
  }
  return flights;
}

/** A place on the strip: those at work stand large with a caption beside them, the rest small and silent. */
export interface Seat extends Point { figure: TeamFigure; size: number; lead: boolean; caption: number }
export interface Strip { seats: Seat[]; hidden: number }
export const STRIP_LIVE = 56;
export const STRIP_QUIET = 36;
const SMALL = 24;
const SMALL_STEP = 32;
const LARGE = 36;

export function stripOf(scene: Pick<TeamScene, 'lead' | 'workers' | 'live'>, room: number): Strip {
  const all = [...(scene.lead ? [scene.lead] : []), ...scene.workers];
  const busy = all.filter((item) => item.card);
  const calm = all.filter((item) => !item.card);
  // The captions of those at work come first; the others share what is left.
  const slot = busy.length ? Math.max(LARGE + 12, Math.min(230, (room - Math.min(calm.length, 6) * SMALL_STEP) / busy.length)) : 0;
  const caption = slot - LARGE - 22 >= 64 ? slot - LARGE - 22 : 0;
  const y = (scene.live ? STRIP_LIVE : STRIP_QUIET) / 2;
  const fit = Math.max(0, Math.floor((room - busy.length * slot) / SMALL_STEP));
  const place = (figure: TeamFigure, x: number, size: number, width: number): Seat => ({ figure, x, y: figure === scene.lead ? y + 4 : y, size, lead: figure === scene.lead, caption: width });
  return {
    seats: [
      ...busy.map((figure, index) => place(figure, index * slot + LARGE / 2 + 4, LARGE, caption)),
      ...calm.slice(0, fit).map((figure, index) => place(figure, busy.length * slot + index * SMALL_STEP + SMALL_STEP / 2, SMALL, 0)),
    ],
    hidden: Math.max(0, calm.length - fit),
  };
}
