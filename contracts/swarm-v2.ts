/**
 * Agent Swarm protocol v2 (`swarm_command_v2`, ADR-104, ADR-108, docs/AGENT_SWARM_PLAN_RU.md).
 *
 * A swarm is a list of rows, each one harness + model + share. Any harness and
 * model may be added, any number of times; one row is enough. The host owns the
 * queue, the shares, the retries and the merge; every attempt is one ordinary
 * native session. Reads work in safe mode; every change is refused there.
 *
 * v2 makes a run readable as a chat: agents keep a number while the run lives,
 * the feed tells what they handed over, the person writes to the run, and what
 * an agent does this second arrives on its own event.
 */
import type { HarnessKind, WorkspaceModel } from './workspace-v15';

export const SWARM_PROTOCOL = 2 as const;
export const SWARM_CHANGED_EVENT_V2 = 'piui://swarm-changed-v2' as const;
export const SWARM_ACTIVITY_EVENT_V2 = 'piui://swarm-activity-v2' as const;
/** `runId` of an agent's session: this prefix and the run's id. */
export const SWARM_RUN_PREFIX = 'swarm-' as const;
export const MAX_SWARM_CONCURRENT = 100;
export const MAX_SWARM_TASKS = 500;
export const MAX_SWARM_ATTEMPTS = 5;
/** Shares are whole percent points; only their ratio inside one level matters. */
export const MAX_SWARM_SHARE = 100;
/** Entries of one `feed` answer. */
export const MAX_SWARM_FEED = 100;

export type SwarmLevelV2 = 'lead' | 'work' | 'strong' | 'check';

export interface SwarmModelV2 {
  harness: HarnessKind;
  /** Absent: the harness's own default model. */
  model?: WorkspaceModel;
  thinkingLevel?: string;
  serviceTier?: 'fast';
}
export interface SwarmRowV2 extends SwarmModelV2 {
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
export type SwarmAccessV2 = 'read' | 'write' | 'full';

export interface SwarmRecipeV2 {
  /** Splits the goal and writes the result. Absent: the person gives the task list. */
  lead?: SwarmModelV2;
  /** At least one row with a share above zero. */
  work: SwarmRowV2[];
  /** Repeats of failed tasks; empty uses `work`. */
  strong: SwarmRowV2[];
  /** Reviews of finished tasks; empty means no review. */
  check: SwarmRowV2[];
  access: SwarmAccessV2;
  concurrent: number;
  /** The most tasks the lead may plan; a person's own list may hold `MAX_SWARM_TASKS`. */
  maxTasks: number;
  attempts: number;
  /** A limited row's work waits for it, or goes to the other rows of its level. */
  onLimit: 'wait' | 'others';
  /** Run in the merged copy after every task; a non-zero exit rejects the task. */
  checkCommand?: string;
}

export interface SwarmSavedRecipeV2 { id: string; name: string; recipe: SwarmRecipeV2; updatedAt: string }

export type SwarmProblemCodeV2 =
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
export interface SwarmProblemV2 { code: SwarmProblemCodeV2; level?: SwarmLevelV2; rowId?: string }

export type SwarmRunStatusV2 = 'planning' | 'working' | 'summing' | 'paused' | 'done' | 'failed' | 'stopped';
/** `branch`: a work tree stands on the result branch, so it cannot move. */
export type SwarmPauseReasonV2 = 'person' | 'restart' | 'no-rows' | 'launches' | 'branch';
export type SwarmTaskStatusV2 = 'queued' | 'running' | 'checking' | 'merging' | 'done' | 'failed' | 'uncertain';

export interface SwarmTaskV2 {
  id: string;
  title: string;
  status: SwarmTaskStatusV2;
  attempts: number;
  /** The row of the current or last work attempt, and its native session. */
  level?: SwarmLevelV2;
  rowId?: string;
  sessionId?: string;
  /** Passed a review or the check command. */
  verified: boolean;
  /** Why it failed or is repeated; untrusted agent text. */
  note?: string;
  files?: number;
}
export interface SwarmAttemptV2 {
  id: string;
  level: SwarmLevelV2;
  rowId?: string;
  harness: HarnessKind;
  modelName?: string;
  sessionId: string;
  outcome: 'running' | 'answer' | 'limited' | 'failed' | 'stopped';
  startedAt: string;
  endedAt?: string;
  text?: string;
}
export interface SwarmTaskDetailV2 { task: SwarmTaskV2; brief: string; attempts: SwarmAttemptV2[] }

/** Who an agent is to the person: `strong` attempts are made by `work` agents. */
export type SwarmRoleV2 = 'lead' | 'work' | 'check';

/** What an agent does this second. Never saved; the words are untrusted. */
export interface SwarmActivityV2 {
  kind: 'thinking' | 'writing' | 'tool';
  /** Of the native tool block, for `tool`. */
  toolName?: string;
  label?: string;
  /** One line: a command, a path, a query. */
  title?: string;
}

/**
 * A place in the run. An attempt takes a free number of its role that the same
 * harness and model held before, else a new one, so "agent 3" stays one figure
 * on screen while its attempts, each a session of its own, follow one another.
 * There may be more places than agents at once.
 */
export interface SwarmAgentV2 {
  role: SwarmRoleV2;
  /** From 1 inside the role; the lead is 1. */
  number: number;
  busy: boolean;
  /** Attempts of this place that ended with an answer. */
  done: number;
  /** The current or last attempt. */
  attemptId: string;
  level: SwarmLevelV2;
  rowId?: string;
  harness: HarnessKind;
  modelName?: string;
  sessionId: string;
  taskId?: string;
  outcome: SwarmAttemptV2['outcome'];
  startedAt: string;
  endedAt?: string;
  /** Only while busy. */
  activity?: SwarmActivityV2;
}

export interface SwarmSpeakerV2 {
  /** `host`: the application itself, e.g. a merge that failed. */
  role: SwarmRoleV2 | 'person' | 'host';
  number?: number;
  harness?: HarnessKind;
  modelName?: string;
}

/**
 * - `goal`: what the person asked for; `message`: what they or the lead wrote later.
 * - `plan`: new tasks (`count`, the first `titles`), from the lead or the person's own list.
 * - `report`: an agent finished a task; `note`: what it tells every agent after it.
 * - `accepted`, `returned`: the verdict on `about`'s task; `returned` also comes from the host.
 * - `failed`, `limited`: an attempt ended without an answer.
 * - `answer`: the lead's result.
 * - `status`: the run was paused, went on, ended or was put into the project.
 */
export type SwarmEntryKindV2 =
  | 'goal' | 'message' | 'plan' | 'report' | 'note' | 'accepted' | 'returned' | 'failed' | 'limited' | 'answer' | 'status';
export type SwarmEntryStatusV2 = 'paused' | 'resumed' | 'stopped' | 'done' | 'failed' | 'applied';

export interface SwarmEntryV2 {
  /** Position in the feed, from 1. Entries never change or disappear. */
  seq: number;
  at: string;
  kind: SwarmEntryKindV2;
  from: SwarmSpeakerV2;
  /** Whose work `accepted` and `returned` judge. */
  about?: SwarmSpeakerV2;
  taskId?: string;
  taskTitle?: string;
  /** Markdown, untrusted. */
  text?: string;
  /** `text` is only the beginning; `entry` answers all of it. */
  cut?: boolean;
  count?: number;
  titles?: string[];
  status?: SwarmEntryStatusV2;
  pauseReason?: SwarmPauseReasonV2;
}

/** What a row really did, beside its target share. */
export interface SwarmRowFactV2 {
  level: SwarmLevelV2;
  rowId: string;
  started: number;
  running: number;
  done: number;
  failed: number;
  blocked?: 'sign-in' | 'unavailable';
  /** Epoch milliseconds. */
  limitedUntil?: number;
}

export interface SwarmRunSummaryV2 {
  id: string;
  workspaceId: string;
  title: string;
  status: SwarmRunStatusV2;
  createdAt: string;
  updatedAt: string;
  done: number;
  total: number;
}
export interface SwarmChangesV2 { branch: string; files: number; applied: boolean }
export interface SwarmRunV2 extends SwarmRunSummaryV2 {
  revision: number;
  goal: string;
  recipe: SwarmRecipeV2;
  pauseReason?: SwarmPauseReasonV2;
  tasks: SwarmTaskV2[];
  rows: SwarmRowFactV2[];
  running: number;
  /** Every place taken so far: the lead, then `work`, then `check`, each by number. */
  agents: SwarmAgentV2[];
  /** The last entry of the feed. */
  lastSeq: number;
  /** The lead's result (Markdown, untrusted). */
  answer?: string;
  error?: SwarmErrorCodeV2;
  changes?: SwarmChangesV2;
}

export type SwarmCommandV2 =
  | { type: 'recipes' }
  | { type: 'saveRecipe'; id?: string; name: string; recipe: SwarmRecipeV2 }
  | { type: 'deleteRecipe'; id: string }
  | { type: 'check'; workspaceId: string; recipe: SwarmRecipeV2 }
  /** `items`: one task each; without them the lead splits the goal. */
  | { type: 'start'; workspaceId: string; recipe: SwarmRecipeV2; goal: string; items?: string[]; title?: string }
  | { type: 'runs'; workspaceId?: string }
  | { type: 'run'; runId: string }
  | { type: 'task'; runId: string; taskId: string }
  /**
   * The latest entries, oldest first; `before` pages back, `after` reads on.
   * `limit` is 1 to `MAX_SWARM_FEED`, 50 when absent.
   */
  | { type: 'feed'; runId: string; before?: number; after?: number; limit?: number }
  /** One entry with its whole text. */
  | { type: 'entry'; runId: string; seq: number }
  /**
   * The person writes to the run, at work or finished, and it goes on. The lead
   * answers and may add tasks; without a lead every line is a new task.
   */
  | { type: 'say'; runId: string; text: string }
  | { type: 'pause'; runId: string }
  | { type: 'resume'; runId: string }
  | { type: 'stop'; runId: string }
  | { type: 'retry'; runId: string; taskIds?: string[] }
  | { type: 'setConcurrent'; runId: string; concurrent: number }
  | { type: 'setRows'; runId: string; level: 'work' | 'strong' | 'check'; rows: SwarmRowV2[] }
  /** Puts the merged changes into the project folder. */
  | { type: 'apply'; runId: string }
  | { type: 'deleteRun'; runId: string };

export type SwarmResultV2 =
  | { type: 'recipes'; recipes: SwarmSavedRecipeV2[] }
  | { type: 'check'; problems: SwarmProblemV2[] }
  | { type: 'runs'; runs: SwarmRunSummaryV2[] }
  | { type: 'run'; run: SwarmRunV2 }
  | { type: 'task'; detail: SwarmTaskDetailV2 }
  /** `more`: older entries exist (or newer ones, after `after`). */
  | { type: 'feed'; entries: SwarmEntryV2[]; more: boolean }
  | { type: 'entry'; entry: SwarmEntryV2 }
  | { type: 'ok' };

export type SwarmErrorCodeV2 =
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

export interface SwarmChangedEventV2 { protocol: typeof SWARM_PROTOCOL; runId: string; workspaceId: string; revision: number }
/** Only agents whose activity changed since the last event of the run. */
export interface SwarmActivityEventV2 { protocol: typeof SWARM_PROTOCOL; runId: string; workspaceId: string; items: { attemptId: string; activity: SwarmActivityV2 }[] }
