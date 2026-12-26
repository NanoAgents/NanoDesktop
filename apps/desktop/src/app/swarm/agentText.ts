import type { SwarmActivityV2, SwarmAgentV2, SwarmRunV2, SwarmSpeakerV2 } from '../../../../../contracts/swarm-v2';
import type { TimelineBlock } from '../../host-api/types';
import { activityLine, toolKind } from '../chat/transcript/toolKinds';
import { harnessMeta } from '../harnessMeta';
import { shellCommand } from './shellCommand';

type Translate = (key: string, values?: (string | number)[]) => string;

/** `Agent 3`, `Reviewer 1`, `Lead`, `You`. */
export function speakerName(speaker: Pick<SwarmSpeakerV2, 'role' | 'number'>, t: Translate): string {
  switch (speaker.role) {
    case 'lead': return t('Lead');
    case 'work': return t('Agent {0}', [speaker.number ?? 1]);
    case 'check': return t('Reviewer {0}', [speaker.number ?? 1]);
    case 'person': return t('You');
    case 'host': return t('Swarm');
    default: {
      const unknown: never = speaker.role;
      return unknown;
    }
  }
}

export const agentModel = (agent: Pick<SwarmAgentV2, 'harness' | 'modelName'>): string => agent.modelName ?? harnessMeta(agent.harness).label;

const fileName = (path: string): string => path.split(/[\\/]/).at(-1) || path;

/** What the agent does this second, in a few words. */
export function activityText(activity: SwarmActivityV2, t: Translate): string {
  if (activity.kind === 'thinking') return t('Thinking…');
  if (activity.kind === 'writing') return t('Writing…');
  const block: TimelineBlock = {
    id: '', kind: 'tool', label: activity.label ?? '', status: 'streaming',
    ...(activity.toolName ? { toolName: activity.toolName } : {}),
    ...(activity.title ? { title: activity.title } : {}),
  };
  const line = activityLine(block);
  switch (toolKind(block)) {
    case 'read': return activity.title ? t('Reads {0}', [fileName(line)]) : t('Reads files');
    case 'edit': return activity.title ? t('Edits {0}', [fileName(line)]) : t('Edits files');
    case 'search': return activity.title ? t('Looks for {0}', [line]) : t('Looks through files');
    case 'web': return t('Searches the web');
    case 'command': return shellCommand(line);
    default: return line;
  }
}

/** What a busy agent does now: its tool, else its task, else its part in the run. */
export function agentDoing(agent: SwarmAgentV2, activity: SwarmActivityV2 | undefined, run: Pick<SwarmRunV2, 'status' | 'tasks'>, t: Translate): string {
  if (!agent.busy) return '';
  const task = run.tasks.find((item) => item.id === agent.taskId)?.title;
  if (activity && (activity.kind === 'tool' || !task)) return activityText(activity, t);
  return task ?? t(run.status === 'planning' ? 'Splits the task' : run.status === 'summing' ? 'Writes the result' : 'Thinking…');
}
