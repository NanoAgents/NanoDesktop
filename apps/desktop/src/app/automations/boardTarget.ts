import type { ScheduleBoardTarget, ScheduleBoardWorker } from '../../host-api/orchestrationClient';
import type { TeammateStatusV1, TeammateV1 } from '../../host-api/teammatesClient';
import {
  DEFAULT_BOARD_MAX_CHILDREN, DEFAULT_BOARD_REWORK, MAX_BOARD_MAX_CHILDREN, MAX_BOARD_WORKERS, MIN_BOARD_MAX_CHILDREN,
} from '../../../../../contracts/orchestration-host-v7';

/** A teammate the automation may link to, with the live revision to save. */
export interface BoardTargetOption {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly revision: number;
}

export type BoardTargetProblem = '' | 'choose' | 'saved-changed' | 'saved-unavailable';

/** Extra opt-in fields of a board target, saved only when chosen. */
export interface BoardTargetExtras {
  readonly workers?: readonly ScheduleBoardWorker[];
  readonly maxChildren?: number;
  readonly maxRework?: number;
}

export type BoardWorkerIssueKind = 'choose' | 'saved-changed' | 'saved-unavailable' | 'self' | 'limit';

export interface BoardWorkerIssue {
  readonly teammateId: string;
  readonly kind: BoardWorkerIssueKind;
}

export interface BoardWorkerSelection {
  /** Live worker entries; stale or unavailable saved workers are never updated silently. */
  readonly workers: readonly ScheduleBoardWorker[];
  readonly issues: readonly BoardWorkerIssue[];
  readonly staleIds: readonly string[];
}

/** Host assignability: a teammate with a resolvable card input has no refusal. */
export function teammateAssignable(status: TeammateStatusV1 | undefined): boolean {
  return status !== undefined && status.notAssignableReason === undefined;
}

/**
 * Enabled, assignable teammates of the selected launch command that may read,
 * create and assign board cards (the scheduled director's minimum authority).
 * Their `revision` is the live one from the teammate list, never a saved copy.
 */
export function eligibleBoardTeammates(
  teammates: readonly TeammateV1[],
  statuses: readonly TeammateStatusV1[],
  launchCommandId: string,
): BoardTargetOption[] {
  if (launchCommandId === '') return [];
  const statusById = new Map(statuses.map((status) => [status.teammateId, status]));
  return teammates
    .filter((teammate) => teammate.enabled
      && teammate.launchCommandId === launchCommandId
      && teammate.board.read && teammate.board.create && teammate.board.assign
      && teammateAssignable(statusById.get(teammate.id)))
    .map((teammate) => ({
      id: teammate.id,
      handle: teammate.handle,
      name: teammate.name,
      revision: teammate.revision,
    }))
    .sort((left, right) => left.handle.localeCompare(right.handle) || left.id.localeCompare(right.id));
}

/**
 * Enabled, assignable workers from any pipeline (including simple workers)
 * that may receive direct child cards, excluding the director itself. Workers
 * do not need the director's launch command or board rights. The allowlist is
 * empty unless the person explicitly selects teammates.
 */
export function eligibleBoardWorkers(
  teammates: readonly TeammateV1[],
  statuses: readonly TeammateStatusV1[],
  directorId: string,
): BoardTargetOption[];
export function eligibleBoardWorkers(
  teammates: readonly TeammateV1[],
  statuses: readonly TeammateStatusV1[],
  launchCommandId: string,
  directorId: string,
): BoardTargetOption[];
export function eligibleBoardWorkers(
  teammates: readonly TeammateV1[],
  statuses: readonly TeammateStatusV1[],
  third: string,
  fourth: string | undefined = undefined,
): BoardTargetOption[] {
  const directorId = fourth ?? third;
  const statusById = new Map(statuses.map((status) => [status.teammateId, status]));
  return teammates
    .filter((teammate) => teammate.id !== directorId
      && teammate.enabled
      && teammateAssignable(statusById.get(teammate.id)))
    .map((teammate) => ({
      id: teammate.id,
      handle: teammate.handle,
      name: teammate.name,
      revision: teammate.revision,
    }))
    .sort((left, right) => left.handle.localeCompare(right.handle) || left.id.localeCompare(right.id));
}

/**
 * The board target with the live teammate revision. An untouched saved target
 * whose teammate revision changed stays unresolved until the person selects
 * the live option again, so editing never silently retargets it.
 */
export function boardTargetFor(
  selectedId: string,
  options: readonly BoardTargetOption[],
  explicit = false,
  saved: ScheduleBoardTarget | undefined = undefined,
  extra: BoardTargetExtras = {},
): ScheduleBoardTarget | undefined {
  if (selectedId === '') return undefined;
  const option = options.find((item) => item.id === selectedId);
  if (option === undefined) return undefined;
  if (!explicit && saved?.teammateId === selectedId && saved.teammateRevision !== option.revision) return undefined;
  const workers = (extra.workers ?? []).map((worker) => ({
    teammateId: worker.teammateId,
    teammateRevision: worker.teammateRevision,
  }));
  const maxChildren = extra.maxChildren !== undefined && extra.maxChildren !== DEFAULT_BOARD_MAX_CHILDREN
    ? extra.maxChildren
    : undefined;
  return {
    teammateId: option.id,
    teammateRevision: option.revision,
    ...(workers.length > 0 ? { workers } : {}),
    ...(maxChildren !== undefined ? { maxChildren } : {}),
    ...(extra.maxRework !== undefined && extra.maxRework !== DEFAULT_BOARD_REWORK ? { maxRework: extra.maxRework } : {}),
  };
}

/**
 * Resolve the explicitly selected worker allowlist to live revisions. Saved
 * workers whose live revision changed or that are no longer eligible stay
 * flagged until the person re-selects or removes them; absent saved workers
 * mean an empty allowlist, never an implicit opt-in.
 */
export function boardWorkerSelection(
  selectedIds: readonly string[],
  options: readonly BoardTargetOption[],
  savedWorkers: readonly ScheduleBoardWorker[] = [],
  explicitIds: readonly string[] = [],
  directorId = '',
): BoardWorkerSelection {
  const workers: ScheduleBoardWorker[] = [];
  const issues: BoardWorkerIssue[] = [];
  const staleIds: string[] = [];
  const seen = new Set<string>();
  for (const id of selectedIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (id === directorId) {
      issues.push({ teammateId: id, kind: 'self' });
      continue;
    }
    const option = options.find((item) => item.id === id);
    const saved = savedWorkers.find((item) => item.teammateId === id);
    const explicit = explicitIds.includes(id);
    if (option === undefined) {
      const kind: BoardWorkerIssueKind = !explicit && saved !== undefined ? 'saved-unavailable' : 'choose';
      issues.push({ teammateId: id, kind });
      if (kind === 'saved-unavailable') staleIds.push(id);
      continue;
    }
    if (!explicit && saved !== undefined && saved.teammateRevision !== option.revision) {
      issues.push({ teammateId: id, kind: 'saved-changed' });
      staleIds.push(id);
      continue;
    }
    workers.push({ teammateId: option.id, teammateRevision: option.revision });
  }
  if (seen.size > MAX_BOARD_WORKERS) issues.push({ teammateId: '', kind: 'limit' });
  return { workers, issues, staleIds };
}

/** A saved target's optional child limit, or undefined when the field is absent or out of range. */
export function boardMaxChildrenValue(raw: string | number | null | undefined): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const value = typeof raw === 'number' ? raw : raw.trim() === '' ? Number.NaN : Number(raw);
  return Number.isInteger(value) && value >= MIN_BOARD_MAX_CHILDREN && value <= MAX_BOARD_MAX_CHILDREN
    ? value
    : undefined;
}

export function boardMaxChildrenProblem(raw: string | number | null | undefined): '' | 'range' {
  return boardMaxChildrenValue(raw) === undefined ? 'range' : '';
}

/** A human-readable saved target: `@handle` when the teammate still exists, otherwise its id. */
export function boardTargetLabel(teammateId: string, teammates: readonly TeammateV1[]): string {
  const teammate = teammates.find((item) => item.id === teammateId);
  return teammate === undefined ? teammateId : `@${teammate.handle}`;
}

/** Why a selection cannot be saved, without silently changing it. */
export function boardTargetProblem(
  selectedId: string,
  options: readonly BoardTargetOption[],
  saved: ScheduleBoardTarget | undefined,
  explicit = false,
): BoardTargetProblem {
  if (selectedId === '') return '';
  const option = options.find((item) => item.id === selectedId);
  if (option === undefined) {
    return !explicit && saved?.teammateId === selectedId ? 'saved-unavailable' : 'choose';
  }
  if (!explicit && saved?.teammateId === selectedId && option.revision !== saved.teammateRevision) return 'saved-changed';
  return '';
}

/**
 * A launch-command change drops a target that no longer matches and never
 * picks another teammate in its place.
 */
export function boardTargetAfterLaunchChange(
  nextLaunchCommandId: string,
  selectedId: string,
  teammates: readonly TeammateV1[],
  statuses: readonly TeammateStatusV1[],
): string {
  if (selectedId === '') return '';
  const options = eligibleBoardTeammates(teammates, statuses, nextLaunchCommandId);
  return options.some((option) => option.id === selectedId) ? selectedId : '';
}
