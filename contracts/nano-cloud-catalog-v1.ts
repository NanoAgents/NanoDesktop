/**
 * Additive main-window commands for the signed-in cloud location only.
 * Agents and skills are profile-scoped. A new additional-agent chat uses
 * the same message and reader as an ordinary send. An existing session
 * always uses its server-selected agent, never a client override.
 */
import type { HostFenceV1 } from './work-location-v1';

export const NANO_CLOUD_CATALOG_COMMANDS_V1 = {
  agents: 'nano_cloud_agents_v1',
  skills: 'nano_cloud_skills_v1',
  tasks: 'nano_cloud_tasks_v1',
  schedules: 'nano_cloud_schedules_v1',
  send: 'nano_cloud_send_agent_v1',
  sendRich: 'nano_cloud_send_agent_rich_v1',
} as const;

/** API keys are non-negative System.Int32, with zero reserved for the primary agent. */
export function cloudAgentId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

export function cloudAgentTurn<T extends { readonly sessionId: string | null }>(agentId: number, turn: T) {
  if (!cloudAgentId(agentId) || agentId === 0 || turn.sessionId !== null) throw new TypeError('Invalid agent selection');
  return { agentId, turn };
}

export interface NanoCloudAgentV1 {
  readonly id: number;
  readonly name: string;
}

export interface NanoCloudSkillV1 {
  readonly name: string;
  readonly description: string | null;
  readonly category: string | null;
}

export interface NanoCloudTaskV1 {
  readonly id: number;
  readonly title: string;
  readonly state: string;
  readonly assignedAgentName: string | null;
  readonly createdAtUtc: string;
  readonly completedAtUtc: string | null;
}

export interface NanoCloudScheduleV1 {
  readonly id: string;
  readonly name: string;
  readonly scheduleKind: string;
  readonly intervalMinutes: number | null;
  readonly cronExpression: string | null;
  readonly runAt: string | null;
  readonly enabled: boolean;
  readonly state: string;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
}

export interface NanoCloudCatalogAnswerV1<T> {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  readonly items: readonly T[];
}
