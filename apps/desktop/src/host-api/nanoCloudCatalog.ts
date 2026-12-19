import {
  cloudAgentId, NANO_CLOUD_CATALOG_COMMANDS_V1 as commands,
  type NanoCloudAgentV1, type NanoCloudSkillV1, type NanoCloudTaskV1, type NanoCloudScheduleV1,
} from '../../../../contracts/nano-cloud-catalog-v1';
import {
  NANO_CLOUD_SCHEDULES_V2, type NanoCloudGraphScheduleV2, type NanoCloudSchedulesAnswerV2,
} from '../../../../contracts/nano-cloud-schedules-v2';
import {
  CATALOG_PAGE_GRANTS, NANO_CLOUD_OPEN_CATALOG_V1, NANO_CLOUD_SCHEDULES_V3,
  type CatalogDestinationV1, type NanoCloudCatalogRequestV1, type NanoCloudScheduleV3, type NanoCloudSchedulesAnswerV3,
} from '../../../../contracts/nano-cloud-schedules-v3';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { isCustodyStamp } from '../shared/location/workLocation';
import { NanoCloudOperationError, nanoCloudError } from './nanoCloudErrors';
import { acceptNanoCloudFence, cloudFields, cloudItems, nanoCloudFencedRequest } from './nanoCloudWire';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

const text = (value: unknown): value is string => typeof value === 'string' && !/\p{Cs}/u.test(value);
const optional = (value: unknown): value is string | null => value === null || text(value);

function agent(value: unknown): NanoCloudAgentV1 | undefined {
  const row = cloudFields(value, ['id', 'name']);
  if (!row || !cloudAgentId(row.id) || !text(row.name) || !row.name.trim()) return;
  return Object.freeze({ id: row.id, name: row.name });
}

function skill(value: unknown): NanoCloudSkillV1 | undefined {
  const row = cloudFields(value, ['name', 'description', 'category']);
  if (!row || !text(row.name) || !row.name.trim() || !optional(row.description) || !optional(row.category)) return;
  return Object.freeze({ name: row.name, description: row.description, category: row.category });
}

function task(value: unknown): NanoCloudTaskV1 | undefined {
  const row = cloudFields(value, ['id', 'title', 'state', 'assignedAgentName', 'createdAtUtc', 'completedAtUtc']);
  if (!row) return;
  const { id, title, state, assignedAgentName, createdAtUtc, completedAtUtc } = row;
  if (!cloudAgentId(id) || id === 0 || !text(title) || !text(state) || !optional(assignedAgentName)
    || !text(createdAtUtc) || !optional(completedAtUtc)) return;
  return Object.freeze({ id, title, state, assignedAgentName, createdAtUtc, completedAtUtc });
}

const scheduleFields = ['id', 'name', 'scheduleKind', 'intervalMinutes', 'cronExpression', 'runAt', 'enabled', 'state', 'nextRunAt', 'lastRunAt'];

function schedule(value: unknown): NanoCloudScheduleV1 | undefined {
  const row = cloudFields(value, scheduleFields);
  if (!row) return;
  const { id, name, scheduleKind, intervalMinutes, cronExpression, runAt, enabled, state, nextRunAt, lastRunAt } = row;
  if (!text(id) || !id || !text(name) || !text(scheduleKind)
    || !(intervalMinutes === null || (typeof intervalMinutes === 'number' && Number.isSafeInteger(intervalMinutes)))
    || !optional(cronExpression) || !optional(runAt) || typeof enabled !== 'boolean' || !text(state) || !optional(nextRunAt) || !optional(lastRunAt)) return;
  return Object.freeze({ id, name, scheduleKind, intervalMinutes, cronExpression, runAt, enabled, state, nextRunAt, lastRunAt });
}

function jobWithOutcome(value: unknown): NanoCloudScheduleV3 | undefined {
  const row = cloudFields(value, [...scheduleFields, 'lastRunFailed']);
  if (!row) return;
  const { lastRunFailed, ...rest } = row;
  const job = schedule(rest);
  if (!job || (lastRunFailed !== null && typeof lastRunFailed !== 'boolean')) return;
  return Object.freeze({ ...job, lastRunFailed });
}

const guid = (value: unknown): value is string => text(value) && value !== '00000000-0000-0000-0000-000000000000'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const positiveInt32 = (value: unknown): value is number => typeof value === 'number'
  && Number.isInteger(value) && value > 0 && value <= 2147483647;

function instant(value: unknown): value is string | null {
  if (value === null) return true;
  if (!text(value) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19);
}

function graphSchedule(value: unknown): NanoCloudGraphScheduleV2 | undefined {
  const row = cloudFields(value, ['source', 'id', 'draftId', 'draftRevision', 'name', 'enabled', 'state',
    'scheduleKind', 'intervalMinutes', 'runAt', 'nextRunAt', 'lastRunAt', 'timeZone']);
  if (!row) return;
  const { source, id, draftId, draftRevision, name, enabled, state, scheduleKind, intervalMinutes,
    runAt, nextRunAt, lastRunAt, timeZone } = row;
  if (source !== 'graph' || !guid(id) || !guid(draftId) || !positiveInt32(draftRevision)
    || !text(name) || typeof enabled !== 'boolean' || !text(state) || !state.trim() || !optional(timeZone)
    || !instant(runAt) || !instant(nextRunAt) || !instant(lastRunAt)
    || !((scheduleKind === 'once' && intervalMinutes === null) || (scheduleKind === 'interval' && positiveInt32(intervalMinutes)))) return;
  return Object.freeze({ source, id, draftId, draftRevision, name, enabled, state, scheduleKind, intervalMinutes,
    runAt, nextRunAt, lastRunAt, timeZone });
}

type ListCommand = 'agents' | 'skills' | 'tasks' | 'schedules';

export function cloudCatalogClient(current: () => RequestFenceV1 | undefined, invoke: HostInvoke = hostInvoke) {
  async function request<T>(command: ListCommand | 'schedulesV2' | 'schedulesV3', decode: (value: unknown) => T | undefined, selection?: number) {
    const issued = current();
    if (hostRemote || !issued || issued.accountGeneration === null || !isCustodyStamp(issued.custodyStamp)) {
      throw new NanoCloudOperationError('stale-fence');
    }
    if (command === 'skills' && !cloudAgentId(selection)) throw new NanoCloudOperationError('invalid');
    const { fence } = nanoCloudFencedRequest(issued);
    let response: unknown;
    try {
      const name = command === 'schedulesV3' ? NANO_CLOUD_SCHEDULES_V3
        : command === 'schedulesV2' ? NANO_CLOUD_SCHEDULES_V2 : commands[command];
      response = await invoke<unknown>(name, { request: selection === undefined ? { fence } : { fence, agentId: selection } });
    } catch (error) {
      throw nanoCloudError(error);
    }
    const protocol = command === 'schedulesV3' ? 3 : command === 'schedulesV2' ? 2 : 1;
    const result = cloudFields(response, protocol > 1 ? ['protocol', 'fence', 'items', 'graphSchedules'] : ['protocol', 'fence', 'items']);
    if (result?.protocol !== protocol) throw new NanoCloudOperationError('invalid-answer');
    if (!acceptNanoCloudFence(current(), issued, result.fence)) throw new NanoCloudOperationError('stale-fence');
    const items = cloudItems(result.items, decode);
    if (!items) throw new NanoCloudOperationError('invalid-answer');
    return { items, graphs: result.graphSchedules };
  }

  async function read<T>(command: ListCommand, decode: (value: unknown) => T | undefined, selection?: number) {
    return (await request(command, decode, selection)).items;
  }

  async function combined<T>(command: 'schedulesV2' | 'schedulesV3', decode: (value: unknown) => T | undefined) {
    const { items, graphs } = await request(command, decode);
    const rows = cloudItems(graphs, graphSchedule);
    // An absent or malformed graph list cannot erase verified ordinary jobs.
    const graphSchedules = rows && new Set(rows.map((row) => row.id)).size === rows.length ? rows : null;
    return Object.freeze({ items, graphSchedules });
  }

  return {
    async agents() {
      const items = await read('agents', agent);
      if (items[0]?.id !== 0 || new Set(items.map((item) => item.id)).size !== items.length)
        throw new NanoCloudOperationError('invalid-answer');
      return items;
    },
    skills: (id: number) => read('skills', skill, id),
    tasks: () => read('tasks', task),
    schedules: () => read('schedules', schedule),
    schedulesV2: (): Promise<Pick<NanoCloudSchedulesAnswerV2, 'items' | 'graphSchedules'>> => combined('schedulesV2', schedule),
    schedulesV3: (): Promise<Pick<NanoCloudSchedulesAnswerV3, 'items' | 'graphSchedules'>> => combined('schedulesV3', jobWithOutcome),
    async open(destination: CatalogDestinationV1): Promise<void> {
      const issued = current();
      if (hostRemote || !issued || issued.accountGeneration === null || !isCustodyStamp(issued.custodyStamp)) {
        throw new NanoCloudOperationError('stale-fence');
      }
      if (typeof destination !== 'string' || !Object.hasOwn(CATALOG_PAGE_GRANTS, destination)) throw new NanoCloudOperationError('invalid');
      const request: NanoCloudCatalogRequestV1 = { ...nanoCloudFencedRequest(issued), destination };
      let raw: unknown;
      try {
        raw = await invoke<unknown>(NANO_CLOUD_OPEN_CATALOG_V1, { request });
      } catch (error) {
        throw nanoCloudError(error);
      }
      const answer = cloudFields(raw, ['protocol', 'fence']);
      if (answer?.protocol !== 1) throw new NanoCloudOperationError('invalid-answer');
      if (!acceptNanoCloudFence(current(), issued, answer.fence)) throw new NanoCloudOperationError('stale-fence');
    },
  };
}

export type CloudCatalogClient = ReturnType<typeof cloudCatalogClient>;
