/** Persist a recovery cursor before submitting. It never contains the title,
 * draft, decision id, table, attachment name, credentials, or a write payload. */
import type { LocationKeyV1 } from '../../../../../contracts/work-location-v1';
import { CASE_ACTIONS, type CasePost, type CaseAction } from '../../../../../contracts/nano-cloud-cases-v2';
import { locationStorage, locationStorageKey } from '../location/locationKeys';
import { cloudFields, cloudItems } from '../../host-api/nanoCloudWire';
import { caseProjection } from '../../host-api/nanoCloudCases';

export type CaseJournalAction = CasePost['action'] | 'work-create' | 'work-append';

/** Work commands recovered through `businesswork@1` (see validWorkReceipt). */
export type WorkPending =
  | { readonly requestId: string; readonly action: 'work-create' }
  | { readonly requestId: string; readonly action: 'work-append'; readonly id: string; readonly version: number };

/** `create`, `work-create` and `work-append` each own a member with a single
 * literal, so an `===` test removes that member in the false branch too. One
 * member typed `'create' | 'work-create'` was never removed there, which broke
 * `entry.id` and both receipt validators. */
export type PendingCase =
  | { readonly requestId: string; readonly action: 'create' }
  | { readonly requestId: string; readonly action: CaseAction; readonly id: string; readonly version: number }
  | WorkPending;

export type JournalReservation = CasePost | WorkPending;

const { count, guid } = caseProjection;

function pending(raw: unknown): PendingCase | undefined {
  const created = cloudFields(raw, ['requestId', 'action']);
  if ((created?.action === 'create' || created?.action === 'work-create') && guid(created.requestId)) {
    return { requestId: created.requestId, action: created.action };
  }
  const f = cloudFields(raw, ['requestId', 'action', 'id', 'version']);
  if (!f || !guid(f.requestId) || !guid(f.id) || !count(f.version) || !f.version) return;
  if (f.action === 'work-append') return { requestId: f.requestId, action: 'work-append', id: f.id, version: f.version };
  const action = CASE_ACTIONS.find((item) => item === f.action);
  if (action) return { requestId: f.requestId, action, id: f.id, version: f.version };
}

export function blockedByPending(
  list: readonly PendingCase[],
  action: CaseJournalAction,
  id?: string,
  ignoreRequestId?: string,
): boolean {
  return list.some((entry) => {
    if (ignoreRequestId && entry.requestId === ignoreRequestId) return false;
    if (entry.action === 'create' || entry.action === 'work-create') return action === entry.action;
    if (entry.id !== id) return false;
    return entry.action === action || (['approve', 'reject'].includes(entry.action) && ['approve', 'reject'].includes(action));
  });
}

/** Separate keys for every workspace/profile. Explicit sign-out uses the
 * application's existing verified cloud storage cleanup. */
export function caseJournal(owner: LocationKeyV1) {
  const key = locationStorageKey(owner, 'cloud.caseCommands');
  const read = (): readonly PendingCase[] | undefined => {
    try {
      const storage = locationStorage();
      if (!storage) return;
      const entries = cloudItems(JSON.parse(storage.getItem(key) ?? '[]') as unknown, pending);
      return entries && new Set(entries.map((entry) => entry.requestId)).size === entries.length ? entries : undefined;
    } catch { return; }
  };

  function write(list: readonly PendingCase[]) {
    try {
      const storage = locationStorage();
      if (!storage) return;
      if (list.length) storage.setItem(key, JSON.stringify(list));
      else storage.removeItem(key);
      const saved = read();
      if (JSON.stringify(saved) === JSON.stringify(list)) return saved;
    } catch { return; }
  }

  return {
    read,
    reserve(command: JournalReservation) {
      const list = read();
      const { action, requestId } = command;
      const targetId = command.action === 'create' || command.action === 'work-create' ? undefined : command.id;
      if (!list || list.some((item) => item.requestId === requestId)
        || blockedByPending(list, action, targetId)) return;
      const entry: PendingCase = command.action === 'create' || command.action === 'work-create'
        ? { requestId, action: command.action }
        : { requestId, action: command.action, id: command.id, version: command.version };
      return write([...list, entry]);
    },
    clear(requestId: string) {
      const list = read();
      if (list) return write(list.filter((item) => item.requestId !== requestId));
    },
  };
}
