/**
 * Agent Swarm protocol v1 (`swarm_command_v1`, ADR-104, docs/AGENT_SWARM_PLAN_RU.md).
 *
 * A swarm is a list of rows, each one harness + model + share. Any harness and
 * model may be added, any number of times; one row is enough. The host owns the
 * queue, the shares, the retries and the merge; every attempt is one ordinary
 * native session. Reads work in safe mode; every change is refused there.
 */
import type { HarnessKind, WorkspaceModel } from './workspace-v15';

export const SWARM_PROTOCOL = 1 as const;
export const SWARM_CHANGED_EVENT_V1 = 'piui://swarm-changed-v1' as const;
/** `runId` of an agent's session: this prefix and the run's id. */
export const SWARM_RUN_PREFIX = 'swarm-' as const;
export const MAX_SWARM_CONCURRENT = 100;
export const MAX_SWARM_TASKS = 500;
export const MAX_SWARM_ATTEMPTS = 5;
/** Shares are whole percent points; only their ratio inside one level matters. */
export const MAX_SWARM_SHARE = 100;

export type SwarmLevelV1 = 'lead' | 'work' | 'strong' | 'check';

export interface SwarmModelV1 {
  harness: HarnessKind;
  /** Absent: the harness's own default model. */
  model?: WorkspaceModel;
  thinkingLevel?: string;
  serviceTier?: 'fast';
}
export interface SwarmRowV1 extends SwarmModelV1 {
  /** Unique inside the recipe. */
  id: string;
  /** Part of the level's launches, 0 to 100. A row with 0 runs only while every other row of its level cannot. */
  share: number;
}

/**
 * - `read`: agents change nothing.
 * - `write`: every agent edits its own copy; the host merges.
 * - `full`: as `write`, and agents run commands without confirmation or a sandbox.
 */
export type SwarmAccessV1 = 'read' | 'write' | 'full';

export interface SwarmRecipeV1 {
  /** Splits the goal and writes the result. Absent: the person gives the task list. */
  lead?: SwarmModelV1;
  /** At least one row with a share above zero. */
  work: SwarmRowV1[];
  /** Repeats of failed tasks; empty uses `work`. */
  strong: SwarmRowV1[];
  /** Reviews of finished tasks; empty means no review. */
  check: SwarmRowV1[];
  access: SwarmAccessV1;
  concurrent: number;
  /** The most tasks the lead may plan; a person's own list may hold `MAX_SWARM_TASKS`. */
  maxTasks: number;
  attempts: number;
  /** A limited row's work waits for it, or goes to the other rows of its level. */
  onLimit: 'wait' | 'others';
  /** Run in the merged copy after every task; a non-zero exit rejects the task. */
  checkCommand?: string;
}

export interface SwarmSavedRecipeV1 { id: string; name: string; recipe: SwarmRecipeV1; updatedAt: string }

export type SwarmProblemCodeV1 =
  | 'no-rows'
  | 'no-share'
  | 'no-tasks'
  | 'harness-unavailable'
  /** The harness cannot be held to `read` or `write`. */
  | 'needs-full-access'
  | 'codex-sandbox-unverified'
  /** Git older than 2.38 cannot put the agents' copies together. */
  | 'git-outdated'
  | 'command-needs-write'
  | 'invalid';
export interface SwarmProblemV1 { code: SwarmProblemCodeV1; level?: SwarmLevelV1; rowId?: string }

export type SwarmRunStatusV1 = 'planning' | 'working' | 'summing' | 'paused' | 'done' | 'failed' | 'stopped';
/** `branch`: a work tree stands on the result branch, so it cannot move. */
export type SwarmPauseReasonV1 = 'person' | 'restart' | 'no-rows' | 'launches' | 'branch';
export type SwarmTaskStatusV1 = 'queued' | 'running' | 'checking' | 'merging' | 'done' | 'failed' | 'uncertain';

export interface SwarmTaskV1 {
  id: string;
  title: string;
  status: SwarmTaskStatusV1;
  attempts: number;
  /** The row of the current or last work attempt, and its native session. */
  level?: SwarmLevelV1;
  rowId?: string;
  sessionId?: string;
  /** Passed a review or the check command. */
  verified: boolean;
  /** Why it failed or is repeated; untrusted agent text. */
  note?: string;
  files?: number;
}
export interface SwarmAttemptV1 {
  id: string;
  level: SwarmLevelV1;
  rowId?: string;
  harness: HarnessKind;
  modelName?: string;
  sessionId: string;
  outcome: 'running' | 'answer' | 'limited' | 'failed' | 'stopped';
  startedAt: string;
  endedAt?: string;
  text?: string;
}
export interface SwarmTaskDetailV1 { task: SwarmTaskV1; brief: string; attempts: SwarmAttemptV1[] }

/** What a row really did, beside its target share. */
export interface SwarmRowFactV1 {
  level: SwarmLevelV1;
  rowId: string;
  started: number;
  running: number;
  done: number;
  failed: number;
  blocked?: 'sign-in' | 'unavailable';
  /** Epoch milliseconds. */
  limitedUntil?: number;
}

export interface SwarmRunSummaryV1 {
  id: string;
  workspaceId: string;
  title: string;
  status: SwarmRunStatusV1;
  createdAt: string;
  updatedAt: string;
  done: number;
  total: number;
}
export interface SwarmChangesV1 { branch: string; files: number; applied: boolean }
export interface SwarmRunV1 extends SwarmRunSummaryV1 {
  revision: number;
  goal: string;
  recipe: SwarmRecipeV1;
  pauseReason?: SwarmPauseReasonV1;
  tasks: SwarmTaskV1[];
  rows: SwarmRowFactV1[];
  running: number;
  /** The lead's session at work, when one is. */
  leadSessionId?: string;
  /** The lead's result (Markdown, untrusted). */
  answer?: string;
  error?: SwarmErrorCodeV1;
  changes?: SwarmChangesV1;
}

export type SwarmCommandV1 =
  | { type: 'recipes' }
  | { type: 'saveRecipe'; id?: string; name: string; recipe: SwarmRecipeV1 }
  | { type: 'deleteRecipe'; id: string }
  | { type: 'check'; workspaceId: string; recipe: SwarmRecipeV1 }
  /** `items`: one task each; without them the lead splits the goal. */
  | { type: 'start'; workspaceId: string; recipe: SwarmRecipeV1; goal: string; items?: string[]; title?: string }
  | { type: 'runs'; workspaceId?: string }
  | { type: 'run'; runId: string }
  | { type: 'task'; runId: string; taskId: string }
  | { type: 'pause'; runId: string }
  | { type: 'resume'; runId: string }
  | { type: 'stop'; runId: string }
  | { type: 'retry'; runId: string; taskIds?: string[] }
  | { type: 'setConcurrent'; runId: string; concurrent: number }
  | { type: 'setRows'; runId: string; level: 'work' | 'strong' | 'check'; rows: SwarmRowV1[] }
  /** Puts the merged changes into the project folder. */
  | { type: 'apply'; runId: string }
  | { type: 'deleteRun'; runId: string };

export type SwarmResultV1 =
  | { type: 'recipes'; recipes: SwarmSavedRecipeV1[] }
  | { type: 'check'; problems: SwarmProblemV1[] }
  | { type: 'runs'; runs: SwarmRunSummaryV1[] }
  | { type: 'run'; run: SwarmRunV1 }
  | { type: 'task'; detail: SwarmTaskDetailV1 }
  | { type: 'ok' };

export type SwarmErrorCodeV1 =
  | 'SAFE_MODE'
  | 'INVALID_ARGUMENT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'NOT_TRUSTED'
  | 'IO_ERROR'
  | 'GIT_FAILED'
  /** The project changed under the merged result; nothing was applied. */
  | 'APPLY_CONFLICT'
  | 'LEAD_FAILED'
  | 'SIGN_IN_REQUIRED';

export interface SwarmChangedEventV1 { protocol: typeof SWARM_PROTOCOL; runId: string; workspaceId: string; revision: number }
