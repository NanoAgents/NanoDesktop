// Synthetic desktop conversations facade (contracts/nano-cloud-v1.ts, ADR-084).
// Test markers drive the reply without a real model, account or database.
// Zero dependencies. Never logs tokens, message text or bodies.

import crypto from 'node:crypto';
import fs from 'node:fs';

const CLOUD_FIXTURE = JSON.parse(
  fs.readFileSync(new URL('../../contracts/fixtures/unified-shell/nano-cloud-conversations-v1.json', import.meta.url), 'utf8'),
);

/** `HermesChatTurnHub.MaxActiveTurnsPerProfile`. */
const MAX_ACTIVE_TURNS_PER_PROFILE = 3;
/** `HermesRuntimeProxyService.MaxSessionHistoryPageSize`, also the default page size. */
const HISTORY_PAGE_MAX = 500;
/** `NormalizeClientMessageId`: anything else is dropped and deduplicates nothing. */
const CLIENT_MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Longest `[hold:<ms>]` a synthetic turn honours. */
const HOLD_MAX_MS = 60_000;
const MODE_IDS = ['auto', 'free', 'fast', 'smart'];
/** `NANO_CLOUD_PROFILE_HEADER`: the profile the host admitted the request for, on every route but `context`. */
export const CLOUD_PROFILE_HEADER = 'x-nano-cloud-profile';
/** `NANO_CLOUD_PROFILE_ID`: `prf_` and a positive `int` without sign or leading zero. */
const isProfileId = (value) => /^prf_[1-9][0-9]{0,9}$/.test(value) && Number(value.slice(4)) <= 2_147_483_647;

/**
 * JSON as `WriteCustomerSseEventAsync` writes it with System.Text.Json's
 * default encoder: non-ASCII and HTML-sensitive characters are `\uXXXX`.
 */
export function netJson(value) {
  return JSON.stringify(value).replace(/[^\x20-\x7e]|[<>&'+`]/g, (c) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
}

/** One `CustomerChatStreamEvent` with every member written, as the server serializes it. */
function streamEvent(type, fields = {}) {
  return { type, text: null, answerText: null, sessionId: null, turnId: null, step: null, approval: null, document: null, attachments: [], ...fields };
}

/** The markers a synthetic turn follows. */
export function parseMarkers(message) {
  const hold = /\[hold:(\d{1,5})\]/.exec(message);
  return {
    hold: hold ? Math.min(Number(hold[1]), HOLD_MAX_MS) : 0,
    approval: message.includes('[approval]'),
    steps: message.includes('[steps]'),
    error: message.includes('[error]'),
    unknown: message.includes('[unknown]'),
    revoke: message.includes('[revoke]'),
  };
}

const stripMarkers = (message) => message.replace(/\[(?:hold:\d{1,5}|approval|steps|error|unknown|revoke)\]/g, ' ');

/** `BuildClientMessageKey` without project and attachments (the facade has neither). */
function clientMessageKey(clientMessageId, sessionId, model, message) {
  if (clientMessageId === null) return null;
  const hash = crypto.createHash('sha256');
  for (const part of [sessionId ?? '', model ?? '', message]) {
    const bytes = Buffer.from(part, 'utf8');
    const length = Buffer.alloc(4);
    length.writeInt32LE(bytes.length);
    hash.update(length);
    hash.update(bytes);
  }
  return `${clientMessageId}:${hash.digest('hex').toUpperCase()}`;
}

/** One synthetic `HermesChatTurn`: an append-only journal from `seq` 1. */
class Turn {
  constructor(owner, sessionId, clientKey, iso) {
    this.id = crypto.randomBytes(16).toString('hex');
    this.owner = owner;
    this.sessionId = sessionId;
    this.clientKey = clientKey;
    this.startedAtUtc = iso();
    this.completedAtUtc = null;
    this.outcome = null;
    this.journal = [];
    this.listeners = new Set();
    this.pendingApproval = null;
    this.wakers = new Set();
    this.iso = iso;
  }

  get completed() {
    return this.outcome !== null;
  }

  append(name, payload) {
    this.journal.push({ seq: this.journal.length + 1, name, payload });
    for (const listener of [...this.listeners]) listener();
  }

  complete(outcome) {
    if (this.completed) return;
    this.outcome = outcome;
    this.completedAtUtc = this.iso();
    for (const listener of [...this.listeners]) listener();
    for (const wake of [...this.wakers]) wake();
  }

  /** Resolves after `ms` or as soon as the turn completes (a stop). */
  pause(ms) {
    if (this.completed || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wakers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakers.add(done);
    });
  }

  /** The user's approval decision, or `null` when the turn completed first. */
  decision(requestId) {
    return new Promise((resolve) => {
      const done = (choice) => {
        this.wakers.delete(stop);
        this.pendingApproval = null;
        resolve(choice);
      };
      const stop = () => done(null);
      this.pendingApproval = { requestId, resolve: done };
      this.wakers.add(stop);
    });
  }

  state() {
    return {
      turnId: this.id,
      sessionId: this.sessionId,
      startedAtUtc: this.startedAtUtc,
      completedAtUtc: this.completedAtUtc,
      outcome: this.outcome,
      costCredits: null,
      costShared: false,
    };
  }
}

/**
 * The facade. `deps` are the development server's own helpers; `handle`
 * answers `/api/desktop/v1/workspaces/{workspaceId}/cloud/...` and returns
 * `false` for any other path so the server answers its usual 404.
 */
export function createCloudFacade({ fixture, apiError, sendJson, readBody, baseEntitlements, modeRow, iso, options, revokeFamily }) {
  const profiles = new Map([
    ['ws_synthetic01', 101],
    ['ws_synthetic02', 102],
  ]);
  /** `${workspaceId}:${profile}` -> Map(sessionId -> { summary, messages }) */
  const sessions = new Map();
  /** turnId -> Turn (running and retained). */
  const turns = new Map();
  /** `${owner}\n${clientKey}` -> sessionId of an answered message whose journal expired. */
  const answered = new Map();
  let openStreams = 0;
  /** token family id -> the cuts of its open turn event streams. */
  const familyStreams = new Map();
  let nextMessageId = 1000;

  const ownerKey = (workspaceId, profile) => `${workspaceId}:${profile}`;
  const profileId = (profile) => `prf_${profile}`;

  function sessionsOf(owner) {
    let map = sessions.get(owner);
    if (!map) {
      map = new Map();
      sessions.set(owner, map);
    }
    return map;
  }

  // The fixture's conversation and history belong to the first workspace's profile.
  {
    const records = CLOUD_FIXTURE.serverRecords;
    const summary = structuredClone(records.conversations.wire[0]);
    sessionsOf(ownerKey('ws_synthetic01', 101)).set(summary.id, { summary, messages: structuredClone(records.history.wire.messages) });
  }

  /**
   * Capability, entitlement and profile, then (every route but `context`) the
   * profile fence: a missing or non-canonical header is `400 invalid_request`,
   * another profile `409 profile_changed`. All before any read or effect.
   */
  function ownerFor(req, workspace, fenced) {
    if (!baseEntitlements(workspace.id).features.cloud) throw apiError('feature_not_in_plan', 'Nano Cloud is not in your plan.');
    const profile = profiles.get(workspace.id) ?? null;
    if (profile === null) throw apiError('profile_unavailable', 'No active profile in this workspace.', { status: 400 });
    if (fenced) {
      const named = req.headers[CLOUD_PROFILE_HEADER];
      if (typeof named !== 'string' || !isProfileId(named)) throw apiError('invalid_request', 'Name the profile in X-Nano-Cloud-Profile.');
      if (named !== profileId(profile)) throw apiError('profile_changed', 'The workspace profile changed.', { status: 409 });
    }
    return { workspaceId: workspace.id, profile, key: ownerKey(workspace.id, profile) };
  }

  const ownedTurn = (owner, turnId) => {
    const turn = turns.get(turnId);
    if (!turn || turn.owner !== owner.key) throw apiError('turn_not_found', 'The turn is unknown.', { status: 404 });
    return turn;
  };

  function sendCloudJson(res, status, body) {
    const text = netJson(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' });
    res.end(text);
  }

  /**
   * `PumpChatTurnAsync`: the unnumbered turn frame, the journal after `after`, keepalives while silent. The stream
   * belongs to the token family that opened it: revoking that family ends it cleanly without a terminal frame, as
   * `NanoDesktopCloudStreamGuard` ends the response, and the turn goes on.
   */
  function pump(res, turn, after, family) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    openStreams += 1;
    let seq = after;
    let open = true;
    let keepalive = null;
    const schedule = () => {
      clearTimeout(keepalive);
      keepalive = setTimeout(() => {
        if (!open) return;
        res.write(': keepalive\n\n');
        schedule();
      }, options.cloudKeepaliveMs);
    };
    const close = () => {
      if (!open) return;
      open = false;
      openStreams -= 1;
      clearTimeout(keepalive);
      turn.listeners.delete(write);
      familyStreams.get(family)?.delete(cut);
    };
    const cut = () => {
      if (!open) return;
      close();
      res.end();
    };
    function write() {
      if (!open) return;
      let wrote = false;
      for (const entry of turn.journal.slice(seq)) {
        res.write(`id: ${entry.seq}\nevent: ${entry.name}\ndata: ${netJson(entry.payload)}\n\n`);
        seq = entry.seq;
        wrote = true;
      }
      if (turn.completed) {
        close();
        res.end();
      } else if (wrote) {
        schedule();
      }
    }
    // A reader leaving does not touch the turn.
    res.on('close', close);
    turn.listeners.add(write);
    if (!familyStreams.has(family)) familyStreams.set(family, new Set());
    familyStreams.get(family).add(cut);
    res.write(`event: message\ndata: ${netJson(streamEvent('turn', { sessionId: turn.sessionId, turnId: turn.id }))}\n\n`);
    schedule();
    write();
  }

  function addMessage(session, role, content, extra = {}) {
    const timestampUtc = iso();
    session.messages.push({
      id: nextMessageId++,
      sessionId: session.summary.id,
      role,
      content,
      reasoning: null,
      timestampUtc,
      tokenCount: Math.max(1, Math.ceil(content.length / 4)),
      finishReason: null,
      toolName: null,
      toolSteps: [],
      attachments: [],
      ...extra,
    });
    session.summary.messageCount = session.messages.length;
    session.summary.lastActiveAtUtc = timestampUtc;
  }

  /** The synthetic runtime of one turn. Every await is followed by a completion check: a stop ends it. */
  async function run(turn, session, { message, model }) {
    const markers = parseMarkers(message);
    const echo = stripMarkers(message).replace(/\s+/g, ' ').trim().slice(0, 80);
    const reply = `Synthetic cloud reply (${model ?? 'auto'}): ${echo}`.trimEnd();
    const words = reply.match(/\S+\s*/g) ?? [reply];
    const sessionId = session.summary.id;
    const emit = (type, fields = {}) => turn.append('message', streamEvent(type, { sessionId, ...fields }));
    const steps = [];

    // The runtime names the conversation with its first event.
    turn.sessionId = sessionId;
    emit('text', { text: words[0] });
    await turn.pause(markers.hold);
    if (turn.completed) return;
    // The device that sent the message is revoked midway: its streams end without the outcome, the turn goes on.
    if (markers.revoke) revokeFamily(turn.family);
    if (markers.steps) {
      const step = { id: `call_${crypto.randomBytes(6).toString('hex')}`, tool: 'web_search', label: 'synthetic', emoji: null };
      emit('step', { text: 'Using tool: web_search', step: { ...step, status: 'running' } });
      emit('step', { text: 'Using tool: web_search', step: { ...step, status: 'completed' } });
      steps.push({ id: step.id, name: step.tool, label: step.label, result: 'synthetic', failed: false });
    }
    if (markers.approval) {
      const approval = {
        requestId: `req_${crypto.randomBytes(8).toString('hex')}`,
        kind: 'command',
        command: 'echo synthetic',
        description: 'Synthetic approval request.',
        timeoutSeconds: null,
        expiresAtUtc: null,
        outcome: null,
      };
      emit('approval', { approval });
      const choice = await turn.decision(approval.requestId);
      if (turn.completed) return;
      emit('approval', { approval: { ...approval, outcome: choice === 'once' ? 'approved' : 'denied' } });
    }
    if (markers.unknown) {
      // A message type and an event name this contract version does not know.
      emit('synthetic-future', { text: 'synthetic' });
      turn.append('synthetic-future', {});
    }
    if (markers.error) {
      emit('error', { text: 'Synthetic failure.' });
      turn.complete('error');
      return;
    }
    for (const word of words.slice(1)) {
      await turn.pause(options.streamDelayMs);
      if (turn.completed) return;
      emit('text', { text: word });
    }
    emit('final', { text: reply, answerText: null, attachments: [] });
    turn.append('complete', {});
    turn.complete('completed');
    addMessage(session, 'assistant', reply, { finishReason: 'stop', toolSteps: steps });
    session.summary.preview = reply.slice(0, 80);
  }

  function stop(turn) {
    if (turn.completed) return;
    turn.append('message', streamEvent('stopped', { text: 'Reply stopped.', sessionId: turn.sessionId }));
    turn.append('complete', {});
    turn.complete('stopped');
  }

  async function handleSend(req, res, owner, workspace, family) {
    const entitlements = baseEntitlements(workspace.id);
    let body;
    try {
      body = JSON.parse((await readBody(req, entitlements.limits.maxRequestBytes)).toString('utf8'));
    } catch (error) {
      if (error && error.__nano) throw error;
      throw apiError('invalid_request', 'The body is not valid JSON.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw apiError('invalid_request', 'Expected a JSON object.');
    const { message } = body;
    if (typeof message !== 'string' || message.trim() === '') throw apiError('invalid_request', 'message must not be blank.');
    const model = body.model ?? null;
    if (model !== null && !MODE_IDS.includes(model)) throw apiError('invalid_request', 'model must be a Nano mode or null.');
    if (model !== null) {
      const row = modeRow(entitlements, model);
      if (!row || !row.available) {
        if (row?.lockedReason === 'credits') throw apiError('credits_exhausted', 'No credits left.');
        throw apiError('mode_not_in_plan', 'This mode is not in your plan.');
      }
    }
    const rawSession = body.sessionId ?? null;
    if (rawSession !== null && typeof rawSession !== 'string') throw apiError('invalid_request', 'sessionId must be a string or null.');
    const sessionId = rawSession === null || rawSession.trim() === '' ? null : rawSession.trim();
    const owned = sessionsOf(owner.key);
    if (sessionId !== null && !owned.has(sessionId)) throw apiError('session_not_found', 'The conversation is unknown.', { status: 404 });
    const rawClientId = typeof body.clientMessageId === 'string' ? body.clientMessageId.trim() : '';
    const clientKey = clientMessageKey(CLIENT_MESSAGE_ID.test(rawClientId) ? rawClientId : null, sessionId, model, message);

    if (clientKey !== null) {
      // A send the hub still keeps streams that turn again from `seq` 1.
      const existing = [...turns.values()].find((turn) => turn.owner === owner.key && turn.clientKey === clientKey);
      if (existing) return pump(res, existing, 0, family);
      const answeredSession = answered.get(`${owner.key}\n${clientKey}`);
      if (answeredSession !== undefined) {
        throw apiError('message_answered', 'This message was answered.', { status: 409, sessionId: answeredSession });
      }
    }
    const active = [...turns.values()].filter((turn) => turn.owner === owner.key && !turn.completed);
    if (sessionId !== null && active.some((turn) => turn.sessionId === sessionId)) {
      throw apiError('turn_busy', 'The agent is still answering in this conversation.', { status: 409 });
    }
    if (active.length >= MAX_ACTIVE_TURNS_PER_PROFILE) throw apiError('turn_busy', 'The agent is busy.', { status: 409 });

    let session = sessionId === null ? null : owned.get(sessionId);
    if (!session) {
      const id = `sess_${crypto.randomBytes(8).toString('hex')}`;
      const startedAtUtc = iso();
      session = {
        summary: {
          groupChatId: null,
          agentId: 0,
          parentSessionId: null,
          id,
          source: null,
          title: stripMarkers(message).replace(/\s+/g, ' ').trim().slice(0, 40) || null,
          preview: null,
          model,
          messageCount: 0,
          startedAtUtc,
          lastActiveAtUtc: startedAtUtc,
          endedAtUtc: null,
          endReason: null,
          canDelete: true,
          pinned: false,
        },
        messages: [],
      };
      owned.set(id, session);
    }
    addMessage(session, 'user', message);
    // A new conversation has no session id until the runtime names it.
    const turn = new Turn(owner.key, sessionId, clientKey, iso);
    turn.family = family;
    turns.set(turn.id, turn);
    // The turn frame goes out before the runtime runs, as `turn.Started` precedes the first event.
    pump(res, turn, 0, family);
    run(turn, session, { message, model }).catch(() => {
      if (!turn.completed) {
        turn.append('message', streamEvent('error', { text: 'Synthetic failure.', sessionId: turn.sessionId }));
        turn.complete('error');
      }
    });
  }

  async function handleApproval(req, res, owner, turnId) {
    let body;
    try {
      body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
    } catch (error) {
      if (error && error.__nano) throw error;
      throw apiError('invalid_request', 'The body is not valid JSON.');
    }
    const requestId = typeof body?.requestId === 'string' ? body.requestId : '';
    if (!['once', 'deny'].includes(body?.choice) || requestId.trim() === '') throw apiError('invalid_request', 'Choose once or deny.');
    const turn = ownedTurn(owner, turnId);
    if (turn.completed || !turn.sessionId) throw apiError('turn_not_running', 'The turn has finished.', { status: 409 });
    if (!turn.pendingApproval || turn.pendingApproval.requestId !== requestId) {
      throw apiError('approval_not_pending', 'The approval request is closed.', { status: 409 });
    }
    turn.pendingApproval.resolve(body.choice);
    return sendCloudJson(res, 200, turn.state());
  }

  function handleHistory(res, owner, sessionId, url) {
    const session = sessionsOf(owner.key).get(sessionId);
    if (!session) throw apiError('session_not_found', 'The conversation is unknown.', { status: 404 });
    const integer = (name) => {
      const raw = url.searchParams.get(name);
      if (raw === null) return null;
      if (!/^-?\d{1,10}$/.test(raw)) throw apiError('invalid_request', `${name} must be an integer.`);
      return Number(raw);
    };
    const offset = integer('offset');
    const limit = Math.min(Math.max(integer('limit') ?? HISTORY_PAGE_MAX, 1), HISTORY_PAGE_MAX);
    const total = session.messages.length;
    const start = offset === null ? Math.max(0, total - limit) : Math.max(0, offset);
    return sendCloudJson(res, 200, { sessionId, messages: session.messages.slice(start, start + limit), offset: start, hasOlder: start > 0 });
  }

  /**
   * Answers one facade route for the authenticated `auth` (its token family
   * owns the streams it opens), or returns `false` (not a facade path, or the
   * capability is off and the routes do not exist).
   */
  async function handle(req, res, url, sub, workspace, auth) {
    if (!sub.startsWith('cloud/') || sub === 'cloud/launch' || !options.cloudConversations) return false;
    const method = req.method ?? 'GET';
    let parts;
    try {
      parts = sub.split('/').slice(1).map((part) => decodeURIComponent(part));
    } catch {
      throw apiError('invalid_request', 'Malformed path.');
    }
    const route = (shape, wanted) => method === wanted && parts.length === shape.length && shape.every((part, index) => part === '*' || part === parts[index]);
    const isRoute = [
      ['context'],
      ['sessions'],
      ['sessions', '*', 'messages'],
      ['chat', 'stream'],
      ['chat', 'turns'],
      ['chat', 'turns', '*', 'events'],
      ['chat', 'turns', '*', 'stop'],
      ['chat', 'turns', '*', 'approval'],
    ].some((shape) => parts.length === shape.length && shape.every((part, index) => part === '*' || part === parts[index]));
    if (!isRoute) return false;
    const owner = ownerFor(req, workspace, !(parts.length === 1 && parts[0] === 'context'));

    if (route(['context'], 'GET')) {
      return sendCloudJson(res, 200, {
        accountId: fixture.me.user.id,
        workspaceId: workspace.id,
        profileId: profileId(owner.profile),
        families: [{ id: 'conversations', version: 1 }],
      });
    }
    if (route(['sessions'], 'GET')) {
      const list = [...sessionsOf(owner.key).values()].map((session) => session.summary);
      list.sort((a, b) => String(b.lastActiveAtUtc).localeCompare(String(a.lastActiveAtUtc)));
      return sendCloudJson(res, 200, list);
    }
    if (route(['sessions', '*', 'messages'], 'GET')) return handleHistory(res, owner, parts[1], url);
    if (route(['chat', 'stream'], 'POST')) return handleSend(req, res, owner, workspace, auth.family.id);
    if (route(['chat', 'turns'], 'GET')) {
      const owned = [...turns.values()].filter((turn) => turn.owner === owner.key);
      const running = owned.filter((turn) => !turn.completed);
      const finished = owned.filter((turn) => turn.completed);
      return sendCloudJson(res, 200, [...running, ...finished].map((turn) => turn.state()));
    }
    if (route(['chat', 'turns', '*', 'events'], 'GET')) {
      const raw = url.searchParams.get('after') ?? '0';
      if (!/^\d{1,15}$/.test(raw)) throw apiError('invalid_request', 'after must be a non-negative integer.');
      return pump(res, ownedTurn(owner, parts[2]), Number(raw), auth.family.id);
    }
    if (route(['chat', 'turns', '*', 'stop'], 'POST')) {
      const turn = ownedTurn(owner, parts[2]);
      stop(turn);
      return sendCloudJson(res, 202, turn.state());
    }
    if (route(['chat', 'turns', '*', 'approval'], 'POST')) return handleApproval(req, res, owner, parts[2]);
    throw apiError('invalid_request', 'Method not allowed.', { status: 405 });
  }

  return {
    handle,
    hooks: {
      /** The profile that owns `workspaceId`'s cloud data; `null`: none (`profile_unavailable`). */
      setCloudProfile: (workspaceId, profile) => {
        if (profile === null) profiles.set(workspaceId, null);
        else profiles.set(workspaceId, Math.max(1, Math.floor(profile)));
      },
      /** A server restart: running and retained turns and answered message ids are gone. */
      forgetCloudTurns: () => {
        for (const turn of turns.values()) turn.complete(turn.outcome ?? 'error');
        turns.clear();
        answered.clear();
      },
      /** Finished turns' journals expire; their answered message ids stay (`message_answered`). */
      expireCloudTurns: () => {
        for (const [id, turn] of turns) {
          if (!turn.completed) continue;
          if (turn.clientKey !== null) answered.set(`${turn.owner}\n${turn.clientKey}`, turn.sessionId);
          turns.delete(id);
        }
      },
      /** Open turn event streams (a reader that left is not counted). */
      cloudStreamCount: () => openStreams,
      /** Ends every open stream of a revoked token family cleanly, without a terminal frame; its turns go on. */
      cutFamilyStreams: (familyId) => {
        for (const cut of [...(familyStreams.get(familyId) ?? [])]) cut();
        familyStreams.delete(familyId);
      },
    },
  };
}
