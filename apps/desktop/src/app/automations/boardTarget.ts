import type { ScheduleBoardTarget } from '../../host-api/orchestrationClient';
import type { TeammateStatusV1, TeammateV1 } from '../../host-api/teammatesClient';

/** A teammate the automation may link to, with the live revision to save. */
export interface BoardTargetOption {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly revision: number;
}

export type BoardTargetProblem = '' | 'choose' | 'saved-changed' | 'saved-unavailable';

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
 * The board target with the live teammate revision. An untouched saved target
 * whose teammate revision changed stays unresolved until the person selects
 * the live option again, so editing never silently retargets it.
 */
export function boardTargetFor(
  selectedId: string,
  options: readonly BoardTargetOption[],
  explicit = false,
  saved: ScheduleBoardTarget | undefined = undefined,
): ScheduleBoardTarget | undefined {
  if (selectedId === '') return undefined;
  const option = options.find((item) => item.id === selectedId);
  if (option === undefined) return undefined;
  if (!explicit && saved?.teammateId === selectedId && saved.teammateRevision !== option.revision) return undefined;
  return { teammateId: option.id, teammateRevision: option.revision };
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
