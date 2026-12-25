import type { HarnessKind } from './workspace-v15';

/**
 * What the application does by itself after an agent's answer in an ordinary chat (ADR-109):
 * run a check command, ask read-only reviewers, return their remarks to the same chat, finish.
 * Host state only: turns, history and inference stay with the native harness.
 */
export interface TailReviewerV1 {
  harness: HarnessKind;
  model?: { provider: string; id: string; name?: string };
  thinkingLevel?: string;
}
export type TailStepV1 =
  /** The person's own command, run in the chat's folder. Its exit code is the verdict. */
  | { kind: 'check'; command: string }
  /** 1 to 4 read-only chats. Their remarks are advice: the author may reject them with a reason. */
  | { kind: 'review'; reviewers: TailReviewerV1[] }
  /** The author finishes the work itself, with the chat's own permissions. */
  | { kind: 'commit' }
  | { kind: 'pr' }
  /** Always waits for `approve` before `text` is sent to the author. */
  | { kind: 'deploy'; text: string };

/** Order is fixed: check, review, commit, pr, deploy; each kind at most once. */
export type TailStepsV1 = TailStepV1[];

export type TailStateV1 =
  /** The author still works on the person's own message. */
  | 'armed'
  | 'running'
  /** The person wrote to the chat or pressed pause. `resume` goes on. */
  | 'paused'
  /** A person must decide: see `reason`. `resume`, `approve` or `stop`. */
  | 'needs-you'
  | 'done'
  | 'stopped';

export type TailActivityV1 = 'author' | 'checking' | 'reviewing' | 'fixing' | 'finishing' | 'limit';

export type TailReasonV1 =
  /** The author's answer ends with a question. */
  | 'question'
  | 'nothing-changed'
  | 'author-failed'
  | 'author-stopped'
  /** The commit or the pull request is not there after the agent's answer. */
  | 'not-done'
  /** The command still fails after two rounds of fixes. */
  | 'check-failed'
  /** The command could not be started or did not end in time. */
  | 'check-unavailable'
  /** Remarks remain after two rounds. `resume` accepts the work as it is. */
  | 'remarks-left'
  | 'review-failed'
  /** `approve` sends the deploy step. */
  | 'deploy'
  /** The application closed during the author's turn. */
  | 'restarted'
  | 'unavailable';

export type TailReviewStateV1 = 'waiting' | 'running' | 'approved' | 'remarks' | 'failed';
export interface TailReviewV1 {
  reviewer: TailReviewerV1;
  /** The reviewer's own chat, once it exists. */
  sessionId?: string;
  state: TailReviewStateV1;
  /** The reviewer's last answer, cut to 4000 characters. */
  text?: string;
}

export interface TailV1 {
  sessionId: string;
  revision: number;
  state: TailStateV1;
  steps: TailStepsV1;
  /** Index into `steps`; equals `steps.length` when done. */
  step: number;
  /** 1 or 2: the current check or review round. */
  round: number;
  activity?: TailActivityV1;
  reason?: TailReasonV1;
  reviews: TailReviewV1[];
  check?: { ok: boolean; output?: string };
  /** Files changed since the tail was armed. Absent outside git. */
  changedFiles?: number;
  /** A pull request address found in the author's last answer. */
  url?: string;
  /** RFC 3339; present while `activity` is `limit`. */
  resumesAt?: string;
  startedAt: string;
  endedAt?: string;
}

export interface TailProjectV1 {
  workspaceId: string;
  /** Commands found in the project's own manifests, the last used one first. Never run by themselves. */
  checks: string[];
  /** Steps put under every new message of this project. */
  always?: TailStepsV1;
  /** Steps used three times or more; ask once "Always in this project?". */
  offer?: TailStepsV1;
  /** The steps used last. */
  last?: TailStepsV1;
}

export type TailCommandV1 =
  | { op: 'get'; sessionId: string }
  | { op: 'list' }
  /** `after-turn`: send it right before the person's message. `now`: the last answer is ready, start at once. */
  | { op: 'start'; sessionId: string; steps: TailStepsV1; when: 'after-turn' | 'now' }
  | { op: 'pause'; sessionId: string }
  | { op: 'resume'; sessionId: string }
  | { op: 'approve'; sessionId: string }
  | { op: 'stop'; sessionId: string }
  /** Removes a finished or stopped tail from the chat. */
  | { op: 'dismiss'; sessionId: string }
  | { op: 'project'; workspaceId: string }
  /** Omit `steps` to clear it. */
  | { op: 'always'; workspaceId: string; steps?: TailStepsV1 }
  /** Never offer these steps again in this project. */
  | { op: 'mute'; workspaceId: string; steps: TailStepsV1 };

export type TailResultV1 =
  | { type: 'tail'; sessionId: string; tail?: TailV1 }
  | { type: 'tails'; tails: TailV1[] }
  | { type: 'project'; project: TailProjectV1 };

export type TailErrorCodeV1 =
  | 'invalid'
  | 'unknown-session'
  /** Not an ordinary chat: a pipeline member, a reviewer, a Fusion sidekick. */
  | 'not-allowed'
  /** A review needs a git repository with a commit. */
  | 'no-git'
  /** This agent cannot be limited to reading. */
  | 'reviewer-unsupported'
  /** The chat's permissions refuse every command, so its agent cannot commit, open a PR or deploy. */
  | 'commands-refused'
  | 'busy'
  | 'read-only'
  | 'io'
  | 'unavailable';
export interface TailErrorV1 { code: TailErrorCodeV1; message: string }

/** `tail` is absent after `dismiss`. */
export interface TailChangedV1 { sessionId: string; tail?: TailV1 }
export const CHAT_TAIL_EVENT_V1 = 'piui://chat-tail-v1';
/** Agents that can be limited to reading, so they can review. */
export const TAIL_REVIEW_HARNESSES_V1 = ['claude-code', 'codex', 'pi', 'nano'] as const;
/** Every message the application writes to the author starts with this line. */
export const TAIL_MESSAGE_PREFIX_V1 = 'Next step from Nano Desktop:';
/**
 * The author reads the person's words too ("then review and PR") and would do those steps itself. The
 * interface ends the message it sends after `start` with a blank line and one such line, the kinds
 * separated by commas and closed by `]`, and does not show it in the chat:
 * `[Nano Desktop does these steps after your answer, do not do them yourself: review, commit, pr]`
 */
export const TAIL_NOTE_PREFIX_V1 = '[Nano Desktop does these steps after your answer, do not do them yourself:';
export const TAIL_MAX_REVIEWERS_V1 = 4;

export interface ChatTailHostCommandsV1 {
  chat_tail_command_v1(command: TailCommandV1): Promise<TailResultV1>;
}
