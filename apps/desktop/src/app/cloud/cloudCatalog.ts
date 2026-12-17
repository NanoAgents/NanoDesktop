import type { NanoCloudAgentV1, NanoCloudScheduleV1 } from '../../../../../contracts/nano-cloud-catalog-v1';
import type { CloudCatalog } from './cloudConversations.svelte';
import { NanoCloudOperationError } from '../../host-api/nanoCloudErrors';

export type CatalogPage = 'agents' | 'skills' | 'tasks' | 'schedules';
export interface CatalogRow {
  readonly title: string;
  readonly detail: string;
  readonly agent?: NanoCloudAgentV1;
  readonly skill?: string;
}

type Translate = (key: string, args?: readonly unknown[]) => string;

/** Same slash notation as the web composer. Never replace existing user text or send here. */
export function insertSkill(name: string, draft: string): string {
  const prefix = '/' + name.trim().split(/\s+/u).join('-') + ' ';
  return draft.startsWith(prefix) ? draft : prefix + draft;
}

function state(value: string): string {
  switch (value.toLowerCase()) {
    case 'queued': return 'Queued';
    case 'running': return 'Running';
    case 'waitingchildren': return 'Waiting for the team';
    case 'done':
    case 'completed': return 'Completed';
    case 'failed':
    case 'error': return 'Failed';
    case 'stopped': return 'Stopped';
    case 'blocked': return 'Blocked';
    case 'paused': return 'Paused';
    case 'scheduled': return 'Scheduled';
    default: return 'Check status in the web app';
  }
}

function date(iso: string | null, language: string): string {
  if (!iso) return '';
  const value = new Date(iso);
  return Number.isFinite(value.getTime()) ? value.toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

function schedule(job: NanoCloudScheduleV1, language: string, t: Translate): CatalogRow {
  const scheduled = job.state.toLowerCase() === 'scheduled';
  const next = job.enabled ? date(job.nextRunAt ?? (scheduled ? job.runAt : null), language) : '';
  const cadence = job.scheduleKind === 'interval' && job.intervalMinutes ? t('Every {0} min', [job.intervalMinutes])
    : job.scheduleKind === 'cron' ? job.cronExpression : '';
  const status = !job.enabled && scheduled ? 'Paused' : state(job.state);
  return {
    title: job.name || t('Scheduled task'),
    detail: [t(status), cadence, next && t('Next run · {0}', [next])].filter(Boolean).join(' · '),
  };
}

export async function catalogRows(catalog: CloudCatalog, kind: CatalogPage, agentId: number | undefined, language: string, t: Translate): Promise<readonly CatalogRow[]> {
  if (kind === 'agents' && catalog.agents) {
    return (await catalog.agents()).map((agent) => ({ title: agent.name, detail: agent.id === 0 ? t('Main agent') : '', agent }));
  }
  if (kind === 'skills' && catalog.skills && agentId !== undefined && (!agentId || catalog.agents)) {
    return (await catalog.skills(agentId)).map((skill) => ({
      title: skill.name, detail: [skill.category, skill.description].filter(Boolean).join(' · '), skill: skill.name,
    }));
  }
  if (kind === 'tasks' && catalog.tasks) {
    return (await catalog.tasks()).map((task) => ({
      title: task.title, detail: [t(state(task.state)), task.assignedAgentName, date(task.completedAtUtc ?? task.createdAtUtc, language)].filter(Boolean).join(' · '),
    }));
  }
  if (kind === 'schedules' && catalog.schedules) {
    return (await catalog.schedules()).map((job) => schedule(job, language, t));
  }
  throw new NanoCloudOperationError('feature-unavailable');
}
