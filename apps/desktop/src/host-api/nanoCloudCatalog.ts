import {
  cloudAgentId, NANO_CLOUD_CATALOG_COMMANDS_V1 as commands,
  type NanoCloudAgentV1, type NanoCloudSkillV1, type NanoCloudTaskV1, type NanoCloudScheduleV1,
} from '../../../../contracts/nano-cloud-catalog-v1';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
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

function schedule(value: unknown): NanoCloudScheduleV1 | undefined {
  const row = cloudFields(value, ['id', 'name', 'scheduleKind', 'intervalMinutes', 'cronExpression', 'runAt', 'enabled', 'state', 'nextRunAt', 'lastRunAt']);
  if (!row) return;
  const { id, name, scheduleKind, intervalMinutes, cronExpression, runAt, enabled, state, nextRunAt, lastRunAt } = row;
  if (!text(id) || !id || !text(name) || !text(scheduleKind)
    || !(intervalMinutes === null || (typeof intervalMinutes === 'number' && Number.isSafeInteger(intervalMinutes)))
    || !optional(cronExpression) || !optional(runAt) || typeof enabled !== 'boolean' || !text(state) || !optional(nextRunAt) || !optional(lastRunAt)) return;
  return Object.freeze({ id, name, scheduleKind, intervalMinutes, cronExpression, runAt, enabled, state, nextRunAt, lastRunAt });
}

export function cloudCatalogClient(current: () => RequestFenceV1 | undefined, invoke: HostInvoke = hostInvoke) {
  async function read<T>(command: 'agents' | 'skills' | 'tasks' | 'schedules', decode: (value: unknown) => T | undefined, selection?: number) {
    const issued = current();
    if (hostRemote || !issued || issued.accountGeneration === null) throw new NanoCloudOperationError('stale-fence');
    if (command === 'skills' && !cloudAgentId(selection)) throw new NanoCloudOperationError('invalid');
    const { fence } = nanoCloudFencedRequest(issued);
    let response: unknown;
    try {
      response = await invoke<unknown>(commands[command], { request: selection === undefined ? { fence } : { fence, agentId: selection } });
    } catch (error) {
      throw nanoCloudError(error);
    }
    const result = cloudFields(response, ['protocol', 'fence', 'items']);
    if (result?.protocol !== 1) throw new NanoCloudOperationError('invalid-answer');
    if (!acceptNanoCloudFence(current(), issued, result.fence)) throw new NanoCloudOperationError('stale-fence');
    const items = cloudItems(result.items, decode);
    if (!items) throw new NanoCloudOperationError('invalid-answer');
    return items;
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
  };
}

export type CloudCatalogClient = ReturnType<typeof cloudCatalogClient>;
