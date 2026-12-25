import {
  CHAT_TAIL_EVENT_V1,
  TAIL_MAX_REVIEWERS_V1,
  TAIL_MESSAGE_PREFIX_V1,
  TAIL_REVIEW_HARNESSES_V1,
  type TailActivityV1,
  type TailCommandV1,
  type TailErrorCodeV1,
  type TailProjectV1,
  type TailReasonV1,
  type TailResultV1,
  type TailReviewV1,
  type TailStepV1,
  type TailV1,
} from '../../../../../contracts/chat-tail-v1';
import type { LabEventBus } from './labBus';
import type { LabHandlers } from './labHandlers';
import { arrayOf, decodeArgument, enumOf, object, option, string, tagged } from './labSchema';
import { harnessIdentitySchema } from './labSchemas';
import { newQueue, queuePending, type LabSessionRecord } from './labState';
import type { LabSessions, TurnOutcome } from './sessionRuntime';
import { taskTurn } from './turnScripts';

const model = object({ provider: string, id: string, name: option(string) });
const reviewer = object({ harness: harnessIdentitySchema, model: option(model), thinkingLevel: option(string) });
const steps = arrayOf(tagged('kind', { check: { command: string }, review: { reviewers: arrayOf(reviewer) }, commit: {}, pr: {}, deploy: { text: string } }));
const session = { sessionId: string };
const commandSchema = tagged('op', {
  get: session, list: {}, start: { ...session, steps, when: enumOf(['after-turn', 'now']) }, pause: session, resume: session, approve: session,
  stop: session, dismiss: session, project: { workspaceId: string }, always: { workspaceId: string, steps: option(steps) }, mute: { workspaceId: string, steps },
});
const MESSAGES: Readonly<Record<TailErrorCodeV1, string>> = {
  invalid: 'These steps are not valid.',
  'unknown-session': 'This chat was not found.',
  'not-allowed': 'This chat cannot have next steps.',
  'no-git': 'A review needs a git repository with at least one commit.',
  'reviewer-unsupported': 'This agent cannot be limited to reading.',
  'commands-refused': 'The permissions of this chat refuse the commands these steps need.',
  busy: 'This chat already has steps in progress.',
  'read-only': 'Next steps are unavailable in safe mode.',
  io: 'The steps could not be saved. Nothing was changed.',
  unavailable: 'The step could not be started.',
};
const fail = (code: TailErrorCodeV1): never => { throw { code, message: MESSAGES[code] }; };
const ORDER: readonly TailStepV1['kind'][] = ['check', 'review', 'commit', 'pr', 'deploy'];
const OFFER_AFTER = 3;
const FAILED_OUTPUT = ' FAIL  src/export.test.ts > keeps the header\n  expected "Name;Total" to be "Name;Total;Date"\n\n Test Files  1 failed | 41 passed (42)';
const REMARKS = '1. `src/export.ts:42`: an empty selection writes a file with only the header. The task asks to keep the button off in this case.\n2. `src/export.ts:57`: a name with a quote breaks the row.';

interface Run { tail: TailV1; epoch: number; cancel?: (() => void) | undefined; checkFixes: number; approved: boolean; author?: TailActivityV1 | undefined }
interface Project { used: { steps: TailStepV1[]; count: number }[]; muted: string[]; always?: TailStepV1[] }

/**
 * Next steps of a chat, played in memory like the host's engine. The person's message picks the story:
 * `/tail-question` ends the answer with a question, `/tail-check` keeps the check red, `/tail-remarks` keeps a remark open.
 */
export function createLabTail(runtime: LabSessions, bus: LabEventBus, adopt: (parentId: string, childId: string) => void) {
  const runs = new Map<string, Run>();
  const projects = new Map<string, Project>();
  const { clock, state } = runtime;

  const same = (value: unknown): string => JSON.stringify(value);
  const projectOf = (id: string): Project => {
    let value = projects.get(id);
    if (!value) { value = { used: [], muted: [] }; projects.set(id, value); }
    return value;
  };
  const projectView = (workspaceId: string): TailProjectV1 => {
    const value = projectOf(workspaceId);
    const [last] = value.used;
    const used = value.used.flatMap((item) => item.steps.flatMap((step) => (step.kind === 'check' ? [step.command] : [])));
    return {
      workspaceId,
      checks: [...new Set([...used, 'pnpm test', 'pnpm check'])],
      ...(value.always ? { always: value.always } : {}),
      ...(last && !value.always && last.count >= OFFER_AFTER && !value.muted.includes(same(last.steps)) ? { offer: last.steps } : {}),
      ...(last ? { last: last.steps } : {}),
    };
  };

  function update(run: Run, change: Partial<TailV1>): void {
    const next = { ...run.tail, ...change, revision: run.tail.revision + 1 };
    for (const key of Object.keys(next) as (keyof TailV1)[]) if (next[key] === undefined) delete next[key];
    run.tail = next;
    bus.emit(CHAT_TAIL_EVENT_V1, { sessionId: next.sessionId, tail: next });
  }
  const setReview = (run: Run, index: number, change: Partial<TailReviewV1>): void =>
    update(run, { reviews: run.tail.reviews.map((item, at) => (at === index ? { ...item, ...change } : item)) });

  /** Ends whatever the tail was doing; late callbacks see another epoch. */
  function halt(run: Run): void {
    run.epoch += 1;
    run.cancel?.();
    run.cancel = undefined;
    if (run.tail.activity === 'author' || run.tail.activity === 'fixing' || run.tail.activity === 'finishing') run.author = run.tail.activity;
  }
  function later(run: Run, ms: number, next: () => void): void {
    const { epoch } = run;
    run.cancel = clock.after(ms, () => { if (run.epoch === epoch) next(); });
  }
  function ask(run: Run, reason: TailReasonV1): void {
    halt(run);
    // The person's own Stop waits for the person; it asks nothing.
    update(run, { state: reason === 'author-stopped' ? 'paused' : 'needs-you', reason, activity: undefined });
  }

  const taskOf = (record: LabSessionRecord): string =>
    record.blocks.filter((block) => block.kind === 'user' && !block.text?.startsWith(TAIL_MESSAGE_PREFIX_V1)).at(-1)?.text ?? '';

  function tell(run: Run, activity: TailActivityV1, body: string, answer: string, next: () => void): void {
    const record = runtime.record(run.tail.sessionId);
    if (!record?.live) { ask(run, 'unavailable'); return; }
    const { epoch } = run;
    update(run, { activity });
    runtime.startTurn(record, taskTurn(runtime.nextContext(record), `${TAIL_MESSAGE_PREFIX_V1}\n\n${body}`, answer), {
      onEnd: (outcome: TurnOutcome) => {
        if (run.epoch !== epoch) return;
        if (outcome === 'succeeded') later(run, 300, next);
        else ask(run, outcome === 'interrupted' ? 'author-stopped' : 'author-failed');
      },
    });
  }

  function advance(run: Run): void {
    const { step, steps, round } = run.tail;
    // A passed check goes back to the same review round.
    update(run, { step: step + 1, round: steps[step]?.kind === 'check' ? round : 1, activity: undefined });
    play(run);
  }

  function play(run: Run): void {
    const { tail } = run;
    const step = tail.steps[tail.step];
    if (!step) {
      update(run, { state: 'done', activity: undefined, endedAt: clock.iso() });
      return;
    }
    const record = runtime.record(tail.sessionId);
    if (!record) return;
    const task = taskOf(record);
    switch (step.kind) {
      case 'check':
        update(run, { activity: 'checking' });
        later(run, 1_800, () => {
          if (!task.includes('/tail-check')) {
            update(run, { check: { ok: true, output: ' Test Files  42 passed (42)' } });
            advance(run);
            return;
          }
          update(run, { check: { ok: false, output: FAILED_OUTPUT } });
          if (run.checkFixes >= 2) { ask(run, 'check-failed'); return; }
          run.checkFixes += 1;
          tell(run, 'fixing', `The check failed: \`${step.command}\`. Find the cause and fix it; do not weaken or remove the check.\n\nThe end of its output:\n<output>\n${FAILED_OUTPUT}\n</output>`,
            'The header lost its last column. I put it back.', () => play(run));
        });
        return;
      case 'review':
        review(run, record, task);
        return;
      case 'commit':
        tell(run, 'finishing', 'Commit the work of this task. Do not push. Answer with the commit id.', 'Committed as `4f1c2ab`.', () => advance(run));
        return;
      case 'pr':
        tell(run, 'finishing', 'Open a pull request with the work of this task. Do not merge. Answer with the full address of the pull request.',
          'Opened https://github.com/nano/lab/pull/128', () => {
            update(run, { url: 'https://github.com/nano/lab/pull/128' });
            advance(run);
          });
        return;
      case 'deploy':
        if (!run.approved) { ask(run, 'deploy'); return; }
        tell(run, 'finishing', step.text, 'Deployed. The health check answers.', () => advance(run));
    }
  }

  function review(run: Run, record: LabSessionRecord, task: string): void {
    update(run, { activity: 'reviewing' });
    const open = run.tail.reviews.flatMap((item, index) => (item.state === 'approved' ? [] : [index]));
    let left = open.length;
    const cancels: (() => void)[] = [];
    const { epoch } = run;
    run.cancel = () => cancels.forEach((cancel) => cancel());
    for (const [order, index] of open.entries()) {
      const { reviewer: who, sessionId } = run.tail.reviews[index]!;
      const id = sessionId ?? state.ids.next('tail-review');
      if (!sessionId) {
        state.sessions.set(id, {
          id, workspaceId: record.workspaceId, harness: who.harness, title: `Review ${index + 1}: ${record.title}`.slice(0, 80),
          ...(who.model ? { model: { id: who.model.id, name: who.model.name ?? who.model.id, ...(who.model.provider ? { provider: who.model.provider } : {}) } } : {}),
          updatedAt: clock.iso(), permissionMode: 'read-only', revision: 0, usage: [], composer: newQueue(), turnSerial: 0,
          blocks: [{ id: `${id}-task`, kind: 'user', label: 'You', status: 'complete', text: 'Review the change another agent has just made in this project. Change no files.' }],
        });
        adopt(record.id, id);
      }
      setReview(run, index, { state: 'running', sessionId: id });
      cancels.push(clock.after(2_600 + order * 1_200, () => {
        if (run.epoch !== epoch) return;
        const remarks = index === 0 && (run.tail.round === 1 || task.includes('/tail-remarks'));
        const text = remarks ? REMARKS : 'The remarks are settled: the button stays off without a selection, quotes are escaped.';
        runtime.record(id)?.blocks.push({ id: `${id}-answer-${run.tail.round}`, kind: 'assistant', label: 'Agent', status: 'complete', text });
        setReview(run, index, { state: remarks ? 'remarks' : 'approved', text });
        left -= 1;
        if (left > 0) return;
        run.cancel = undefined;
        if (run.tail.reviews.every((item) => item.state === 'approved')) { advance(run); return; }
        if (run.tail.round >= 2) { ask(run, 'remarks-left'); return; }
        update(run, { round: run.tail.round + 1, step: 0 });
        tell(run, 'fixing', `Reviewers read your change. Check each remark yourself: fix it if it is right, reject it with a reason if it is not.\n\n<review n="1">\n${REMARKS}\n</review>`,
          '1. Fixed: the button stays off without a selection.\n2. Fixed: quotes are doubled.', () => play(run));
      }));
    }
  }

  runtime.onIdle((record) => {
    const run = runs.get(record.id);
    if (!run || run.tail.state !== 'armed') return;
    // A queued message starts its own turn right after this one.
    later(run, 400, () => {
      if (record.live?.status !== 'idle' || queuePending(record.composer)) return;
      const phase = record.live.turnV1?.phase;
      if (phase === 'stopped') ask(run, 'author-stopped');
      else if (phase === 'failed') ask(run, 'author-failed');
      else if (taskOf(record).includes('/tail-question')) ask(run, 'question');
      else {
        update(run, { state: 'running', activity: undefined, changedFiles: 3 });
        play(run);
      }
    });
  });

  const validSteps = (value: readonly TailStepV1[]): boolean => {
    const ranks = value.map((step) => ORDER.indexOf(step.kind));
    return value.length > 0 && ranks.every((rank, index) => index === 0 || rank > ranks[index - 1]!)
      && value.every((step) => (step.kind === 'check' ? step.command.trim() !== '' && !/[\r\n]/u.test(step.command)
        : step.kind === 'review' ? step.reviewers.length > 0 && step.reviewers.length <= TAIL_MAX_REVIEWERS_V1
          : step.kind === 'deploy' ? step.text.trim() !== '' : true));
  };

  function start(command: Extract<TailCommandV1, { op: 'start' }>, record: LabSessionRecord): Run {
    if (!validSteps(command.steps)) fail('invalid');
    if (record.runId !== undefined || state.isFusionSidekick?.(record.id) || [...runs.values()].some((run) => run.tail.reviews.some((item) => item.sessionId === record.id))) fail('not-allowed');
    const previous = runs.get(record.id);
    if (previous && (previous.tail.state === 'armed' || previous.tail.state === 'running')) fail('busy');
    const reviewers = command.steps.flatMap((step) => (step.kind === 'review' ? step.reviewers : []));
    if (reviewers.some((item) => !(TAIL_REVIEW_HARNESSES_V1 as readonly string[]).includes(item.harness))) fail('reviewer-unsupported');
    // The folder for chats without a project has no git.
    if (reviewers.length && state.projects.find((item) => item.id === record.workspaceId)?.personal) fail('no-git');
    if (command.when === 'now' && record.live?.status !== 'idle') fail('busy');
    const used = projectOf(record.workspaceId).used;
    const known = used.findIndex((item) => same(item.steps) === same(command.steps));
    const [item] = known >= 0 ? used.splice(known, 1) : [{ steps: command.steps, count: 0 }];
    used.unshift({ steps: command.steps, count: item!.count + 1 });
    const run: Run = {
      epoch: (previous?.epoch ?? 0) + 1, checkFixes: 0, approved: false,
      tail: {
        sessionId: record.id, revision: (previous?.tail.revision ?? 0) + 1, state: command.when === 'now' ? 'running' : 'armed', steps: command.steps,
        step: 0, round: 1, ...(command.when === 'after-turn' ? { activity: 'author' as const } : { changedFiles: 3 }),
        reviews: reviewers.map((who) => ({ reviewer: who, state: 'waiting' })), startedAt: clock.iso(),
      },
    };
    runs.set(record.id, run);
    update(run, {});
    if (command.when === 'now') later(run, 300, () => play(run));
    return run;
  }

  function resume(run: Run, record: LabSessionRecord, approve: boolean): void {
    const { state: at, reason, step } = run.tail;
    if (at !== 'paused' && at !== 'needs-you' || approve !== (reason === 'deploy')) fail('invalid');
    if (reason === 'check-failed') run.checkFixes = 0;
    if (reason === 'deploy') run.approved = true;
    if (record.live?.status === 'running') {
      update(run, { state: 'armed', reason: undefined, activity: 'author' });
      return;
    }
    update(run, { state: 'running', reason: undefined, changedFiles: 3, ...(reason === 'remarks-left' ? { step: step + 1, round: 1 } : {}) });
    play(run);
  }

  const handlers: LabHandlers = {
    chat_tail_command_v1: (args): TailResultV1 => {
      const command = decodeArgument<TailCommandV1>(args, 'command', commandSchema);
      if (command.op === 'list') return { type: 'tails', tails: [...runs.values()].map((run) => run.tail) };
      if ('workspaceId' in command) {
        const value = projectOf(command.workspaceId);
        if (command.op !== 'project' && state.safeMode) fail('read-only');
        if (command.op === 'always') {
          if (command.steps && !validSteps(command.steps)) fail('invalid');
          if (command.steps) value.always = command.steps;
          else delete value.always;
        }
        if (command.op === 'mute') value.muted.push(same(command.steps));
        return { type: 'project', project: projectView(command.workspaceId) };
      }
      const record = runtime.record(command.sessionId) ?? fail('unknown-session');
      const result = (): TailResultV1 => {
        const tail = runs.get(record.id)?.tail;
        return { type: 'tail', sessionId: record.id, ...(tail ? { tail } : {}) };
      };
      if (command.op === 'get') return result();
      if (state.safeMode) fail('read-only');
      if (command.op === 'start') { start(command, record); return result(); }
      const run = runs.get(record.id);
      if (command.op === 'dismiss') {
        if (run && run.tail.state !== 'done' && run.tail.state !== 'stopped') fail('busy');
        if (runs.delete(record.id)) bus.emit(CHAT_TAIL_EVENT_V1, { sessionId: record.id });
        return result();
      }
      if (!run) return fail('unknown-session');
      if (command.op === 'resume' || command.op === 'approve') resume(run, record, command.op === 'approve');
      else if (command.op === 'pause') {
        if (run.tail.state === 'armed' || run.tail.state === 'running') { halt(run); update(run, { state: 'paused', activity: undefined }); }
      } else if (run.tail.state !== 'done' && run.tail.state !== 'stopped') {
        halt(run);
        update(run, { state: 'stopped', activity: undefined, reason: undefined, endedAt: clock.iso() });
      }
      return result();
    },
  };

  /** The person wrote to the chat: a tail at work waits, a waiting question is answered. */
  const personMessage = (sessionId: string): void => {
    const run = runs.get(sessionId);
    if (run?.tail.state === 'running') { halt(run); update(run, { state: 'paused', activity: undefined }); }
    else if (run?.tail.state === 'needs-you' && ['question', 'nothing-changed', 'author-failed', 'restarted'].includes(run.tail.reason ?? '')) {
      update(run, { state: 'armed', reason: undefined, activity: 'author' });
    }
  };
  const sessionDeleted = (sessionId: string): void => {
    const run = runs.get(sessionId);
    if (run) halt(run);
    if (runs.delete(sessionId)) bus.emit(CHAT_TAIL_EVENT_V1, { sessionId });
  };
  return { handlers, personMessage, sessionDeleted };
}
