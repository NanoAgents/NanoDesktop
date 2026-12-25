import type { TailReasonV1, TailStateV1 } from '../../../../../contracts/chat-tail-v1';
import type { SessionStatus } from '../../../../../contracts/workspace-v15';

/** Why a chat is waiting to be seen. A decision outranks a failure, which outranks a finished turn. */
export type AttentionKind = 'finished' | 'decision' | 'failed';

const WORKING: readonly SessionStatus[] = ['starting', 'running'];

const RANK: Record<AttentionKind, number> = { finished: 0, failed: 1, decision: 2 };

/** The stronger of two reasons. */
export function strongerKind(a: AttentionKind, b: AttentionKind): AttentionKind {
  return RANK[b] > RANK[a] ? b : a;
}

/** The part of a session the rules look at. */
export interface RuleSession {
  readonly id: string;
  readonly status: SessionStatus;
  /** Set for a pipeline member: it is not an ordinary chat. */
  readonly runId?: string | undefined;
}

/** The part of a pending approval the rules look at. */
export interface RuleApproval {
  readonly id: string;
  readonly sessionId: string;
}

/**
 * What the next steps of a chat (ADR-109) say: `quiet` while they work, then one reason.
 * A pause is the person's own act and says nothing.
 */
export type TailPhase = 'quiet' | AttentionKind;

/** The part of a chat's next steps the rules look at. */
export interface RuleTail {
  readonly sessionId: string;
  readonly state: TailStateV1;
  readonly reason?: TailReasonV1 | undefined;
}

const TAIL_ASKS: readonly (TailReasonV1 | undefined)[] = ['question', 'nothing-changed', 'remarks-left', 'deploy'];

function tailPhase(tail: RuleTail): TailPhase | undefined {
  switch (tail.state) {
    case 'armed':
    case 'running': return 'quiet';
    case 'done': return 'finished';
    case 'needs-you': return TAIL_ASKS.includes(tail.reason) ? 'decision' : 'failed';
    default: return undefined;
  }
}

/** One observation of the workspace. */
export interface AttentionSnapshot {
  readonly statuses: ReadonlyMap<string, SessionStatus>;
  /** Approval id -> the chat that asks. */
  readonly approvals: ReadonlyMap<string, string>;
  readonly tails?: ReadonlyMap<string, TailPhase>;
  /** Chats whose approvals this observation knows. Absent: every chat counts as known. */
  readonly known?: ReadonlySet<string>;
}

export function snapshotOf(
  sessions: readonly RuleSession[],
  approvals: readonly RuleApproval[],
  known: readonly string[] | undefined = undefined,
  tails: readonly RuleTail[] = [],
  previous: AttentionSnapshot | undefined = undefined,
): AttentionSnapshot {
  const statuses = new Map(sessions.map((session) => [session.id, session.status]));
  const phases = new Map<string, TailPhase>();
  for (const tail of tails) {
    const phase = tailPhase(tail);
    // The last turn may end after the steps did: both are one event, and it waits for the later one.
    const ending = previous?.tails?.get(tail.sessionId) === 'quiet' && WORKING.includes(statuses.get(tail.sessionId) ?? 'idle');
    if (phase) phases.set(tail.sessionId, ending ? 'quiet' : phase);
  }
  return {
    statuses,
    ...(phases.size ? { tails: phases } : {}),
    approvals: new Map(approvals.map((approval) => [approval.id, approval.sessionId])),
    ...(known === undefined ? {} : { known: new Set(known) }),
  };
}

export interface AttentionContext {
  /** The sessions of the current observation. */
  readonly sessions: readonly RuleSession[];
  /** Chats on screen right now. */
  readonly visible: ReadonlySet<string>;
  /** The window is in front and focused. */
  readonly focused: boolean;
  /** Chats that are already waiting to be seen, with their reason. */
  readonly unseen: ReadonlyMap<string, AttentionKind>;
  /** A Fusion sidekick chat: the lead's chat is the one that speaks. */
  readonly isSidekick: (sessionId: string) => boolean;
  /** A chat an agent started (linked chats): its report goes to the parent chat, so it never raises "finished". */
  readonly isAgentChild?: (sessionId: string) => boolean;
  /** A chat that reviews another one: the reviewed chat speaks for it. */
  readonly isReviewer?: (sessionId: string) => boolean;
}

export interface AttentionRaise {
  readonly sessionId: string;
  readonly kind: AttentionKind;
}

export interface AttentionVerdict {
  /** Chats that became unseen in this observation (the strongest reason per chat). */
  readonly raised: readonly AttentionRaise[];
  /** Waiting chats that no longer are. */
  readonly cleared: readonly string[];
}


function endsTurn(before: SessionStatus | undefined, now: SessionStatus): boolean {
  return (before === 'running' || before === 'stopping') && now === 'idle';
}

/**
 * Compares two observations and says which chats need a person and which no
 * longer do. Pure: the caller keeps the previous observation and the waiting set.
 *
 * - A turn ended: `running` or `stopping` became `idle`. It failed: the status became `failed`.
 *   It asks: an approval id appeared that the previous observation did not have, in a chat whose
 *   approvals that observation already knew. A chat loaded at start-up brings its old requests with it.
 * - Pipeline members and Fusion sidekick chats never count. A chat an agent started (`isAgentChild`) never
 *   raises "finished" (its report goes to the parent chat) but still asks and fails.
 * - While a chat's next steps work, its turns end in silence; the steps raise once: done, a question or a failure.
 * - A chat that is on screen in a focused window raises nothing.
 * - A waiting chat is cleared when it is on screen in a focused window, when it vanished or closed, when a
 *   finished or failed chat works again, and when a chat that asked has no approval left.
 * - Without a previous observation (the first one after start-up) nothing is raised.
 */
export function evaluateAttention(previous: AttentionSnapshot | undefined, current: AttentionSnapshot, context: AttentionContext): AttentionVerdict {
  const byId = new Map(context.sessions.map((session) => [session.id, session]));
  const asking = new Set(current.approvals.values());
  const watching = (id: string): boolean => context.focused && context.visible.has(id);

  const cleared: string[] = [];
  for (const [id, kind] of context.unseen) {
    const session = byId.get(id);
    const gone = session === undefined || session.status === 'closed';
    const working = session !== undefined && WORKING.includes(session.status);
    const answered = kind === 'decision' && !asking.has(id) && current.tails?.get(id) !== 'decision';
    if (gone || watching(id) || answered || (kind !== 'decision' && working)) cleared.push(id);
  }

  const raised = new Map<string, AttentionKind>();
  const raise = (id: string, kind: AttentionKind): void => {
    const session = byId.get(id);
    // A pipeline speaks for its members (runWatch); only their permission requests are their own.
    if (session === undefined || (session.runId !== undefined && kind !== 'decision') || watching(id)) return;
    // A Fusion sidekick's normal finish is the lead's business; its approval requests and
    // failures need the person, and the raised chat is where that request is (ADR-076).
    if (kind === 'finished' && (context.isSidekick(id) || context.isAgentChild?.(id) === true)) return;
    if (kind !== 'decision' && context.isReviewer?.(id) === true) return;
    const known = raised.get(id);
    raised.set(id, known === undefined ? kind : strongerKind(known, kind));
  };

  if (previous !== undefined) {
    for (const session of context.sessions) {
      const before = previous.statuses.get(session.id);
      const phase = current.tails?.get(session.id);
      const wasQuiet = previous.tails?.get(session.id) === 'quiet';
      if (phase === 'quiet') continue;
      if (phase && wasQuiet) {
        raise(session.id, phase);
        continue;
      }
      // The steps left without a word after an answer that changed nothing: the answer is the news.
      if (endsTurn(before, session.status) || (wasQuiet && session.status === 'idle')) raise(session.id, 'finished');
      else if (session.status === 'failed' && before !== undefined && before !== 'failed') raise(session.id, 'failed');
    }
    for (const [approvalId, sessionId] of current.approvals) {
      if (previous.approvals.has(approvalId)) continue;
      // The chat's approvals were not loaded before: this request is as old as that load, not news.
      if (previous.known !== undefined && !previous.known.has(sessionId)) continue;
      raise(sessionId, 'decision');
    }
  }

  return { raised: [...raised].map(([sessionId, kind]) => ({ sessionId, kind })), cleared };
}
