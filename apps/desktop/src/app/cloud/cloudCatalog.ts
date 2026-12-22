import type { NanoCloudAgentV1, NanoCloudScheduleV1 } from '../../../../../contracts/nano-cloud-catalog-v1';
import type { NanoCloudGraphScheduleV2 } from '../../../../../contracts/nano-cloud-schedules-v2';
import type { WorkLineV1 } from '../../../../../contracts/work-line-v1';
import type { CloudCatalog } from './cloudConversations.svelte';
import { NanoCloudOperationError } from '../../host-api/nanoCloudErrors';

export type CatalogPage = 'agents' | 'skills' | 'tasks' | 'schedules';
/** The lists the message field's Add menu offers for the agent of its draft; agents have a control of their own. */
export type CatalogList = Exclude<CatalogPage, 'agents'>;
export function catalogLists(catalog: CloudCatalog | undefined, agentId: number | undefined): readonly CatalogList[] {
  if (catalog === undefined) return [];
  return [
    ...(catalog.skills && agentId !== undefined && (agentId === 0 || catalog.agents) ? ['skills' as const] : []),
    ...(catalog.tasks ? ['tasks' as const] : []),
    ...(catalog.schedules || catalog.schedulesV2 ? ['schedules' as const] : []),
  ];
}

export interface CatalogRow {
  readonly title: string;
  readonly detail: string;
  readonly agent?: NanoCloudAgentV1;
  readonly skill?: string;
  readonly sourceLabel?: string;
  readonly graph?: NanoCloudGraphScheduleV2;
  readonly line?: WorkLineV1;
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

function interval(minutes: number | null, t: Translate): string {
  return minutes === 1 ? t('Every minute') : t('Every {0} min', [minutes]);
}

function display(line: WorkLineV1): Pick<CatalogRow, 'title' | 'detail' | 'line'> {
  return { title: line.title, detail: [line.state, line.detail, line.previous].filter(Boolean).join(' · '), line };
}

function schedule(job: NanoCloudScheduleV1, format: Intl.DateTimeFormat, t: Translate, failed?: boolean | null): CatalogRow {
  const scheduled = job.state.toLowerCase() === 'scheduled';
  const at = job.enabled ? job.nextRunAt ?? (scheduled ? job.runAt : null) : null;
  // The runtime emits DateTimeOffset, the graph service emits UTC. A legacy
  // date without an offset cannot safely be labelled with the local zone.
  const local = (value: string | null) => {
    const time = value && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
    return Number.isFinite(time) ? format.format(time) : '';
  };
  const next = local(at);
  const last = local(job.lastRunAt);
  const cadence = job.scheduleKind === 'interval' && job.intervalMinutes ? interval(job.intervalMinutes, t)
    : job.scheduleKind === 'cron' ? job.cronExpression : '';
  const status = !job.enabled && scheduled ? 'Paused' : state(job.state);
  return {
    sourceLabel: t('Cloud job'),
    ...display({
      contractVersion: 1, kind: 'schedule', title: job.name || t('Scheduled task'), state: t(status),
      detail: [cadence, next && t('Next run · {0}', [next]), last && t('Last run · {0}', [last])].filter(Boolean).join(' · ') || null,
      previous: failed === true ? t('Last run failed') : failed === false ? t('Last run succeeded') : null,
    }),
  };
}

function graphRows(jobs: readonly NanoCloudGraphScheduleV2[] | null, format: Intl.DateTimeFormat, t: Translate): CatalogRow[] {
  if (!jobs) return [{ title: t('Cloud graph schedules are unavailable.'), detail: t('Check status in the web app') }];
  return jobs.map((job) => {
    const phase = job.state.toLowerCase();
    const status = !job.enabled && phase === 'scheduled' ? 'Paused' : state(phase);
    const next = job.enabled && (phase === 'scheduled' || phase === 'running')
      ? job.nextRunAt ?? (job.scheduleKind === 'once' && phase === 'scheduled' ? job.runAt : null)
      : null;
    const cadence = job.scheduleKind === 'interval' ? interval(job.intervalMinutes, t) : t('One-time run');
    return {
      sourceLabel: t('Cloud graph · Revision {0}', [job.draftRevision]),
      graph: job,
      ...display({
        contractVersion: 1, kind: 'schedule', title: job.name || t('Scheduled task'), state: t(status), previous: null,
        detail: [cadence, next && t('Next run · {0}', [format.format(new Date(next))]),
          job.lastRunAt && t('Last run · {0}', [format.format(new Date(job.lastRunAt))])].filter(Boolean).join(' · '),
      }),
    };
  });
}

export async function catalogRows(catalog: CloudCatalog, kind: CatalogPage, agentId: number | undefined, language: string, t: Translate): Promise<readonly CatalogRow[]> {
  if (kind === 'agents' && catalog.agents) {
    return (await catalog.agents()).map((agent) => ({ title: agent.name, detail: agent.id === 0 ? t('Main agent') : '', agent }));
  }
  if (kind === 'skills' && catalog.skills && agentId !== undefined && (!agentId || catalog.agents)) {
    return (await catalog.skills(agentId)).map((skill) => ({
      skill: skill.name,
      ...display({ contractVersion: 1, kind: 'skill', title: skill.name, state: null, previous: null,
        detail: [skill.category, skill.description].filter(Boolean).join(' · ') || null }),
    }));
  }
  if (kind === 'tasks' && catalog.tasks) {
    return (await catalog.tasks()).map((task) => display({
      contractVersion: 1, kind: 'task', title: task.title, state: t(state(task.state)), previous: null,
      detail: [task.assignedAgentName, date(task.completedAtUtc ?? task.createdAtUtc, language)].filter(Boolean).join(' · ') || null,
    }));
  }
  if (kind === 'schedules') {
    const format = new Intl.DateTimeFormat(language, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
    });
    if (catalog.schedulesV3) {
      const { items, graphSchedules } = await catalog.schedulesV3();
      const jobs = items.map((job) => schedule(job, format, t, job.lastRunFailed));
      return catalog.schedulesV2 ? [...jobs, ...graphRows(graphSchedules, format, t)] : jobs;
    }
    if (catalog.schedulesV2) {
      const { items, graphSchedules } = await catalog.schedulesV2();
      return [...items.map((job) => schedule(job, format, t)), ...graphRows(graphSchedules, format, t)];
    }
    if (catalog.schedules) return (await catalog.schedules()).map((job) => schedule(job, format, t));
  }
  throw new NanoCloudOperationError('feature-unavailable');
}
