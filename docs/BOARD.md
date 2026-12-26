# Project board and teammates (ADR-041)

Status: in implementation (branch `feat/project-board`). Contracts:
`contracts/board-v1.ts`, `contracts/teammates-v1.ts`. This document is the
behavioral specification; the contracts are normative for shapes.

## What it solves

Each project gets one durable, person-owned list of intent (cards) visible to
the person and to every agent in that project:

- hand work to an agent without a chat (assign a card to a teammate);
- an agent in an ordinary chat leaves a trace on the board (create / update /
  move / comment) and keeps updating the same card on follow-up messages
  instead of creating duplicates;
- run results land back on the card;
- the person sees and can undo agent changes; attention items go to the Inbox.

Non-goals: Jira/Linear clone (sprints, estimates, custom fields/workflows);
autonomous zero-human loops; polling "heartbeat" agents; semantic AI dedup
service; cross-project boards; external tracker sync in core (plugin
territory). Card comments are board data, never a second chat format.

Extension test (AGENTS.md): a board cannot be a plugin today (no main-view or
sidebar slot, no host storage API for plugins) and its authority checks sit
beside the coordinator. Core owns store + tool + views; sync/import/export are
left to plugins.

## Teammates

A teammate (`@handle`) is a project-scoped address that resolves to exactly
one saved launch command. `simple` teammates generate an ordinary one-step
graph (profile, one-member team, one-step pipeline with a `card` long-text
input, launch command) in the same atomic save; the generated launch command
carries `managedByTeammateId`. `pipeline` teammates wrap any existing launch
command, including large multi-step pipelines. Runs always go through the
existing orchestration run path (`RunDefinitionSnapshot` frozen by value).

Storage: `WorkspaceOrchestration.teammates` (additive `#[serde(default)]`),
saved and deleted in the same generation as the definitions they manage.
Deleting a teammate deletes its managed definitions and clears a chat default
that pointed at its launch command. Handles are unique per project.

Card input resolution (`cardInput.auto`): input named `card`, else `message`,
else the single `text`/`long-text` input; otherwise the teammate is saved but
reported `notAssignableReason`. The card text given to the run is labelled
untrusted task data: `#N title`, description, labels, last 5 comments.

Availability: `working` when a live run has `trigger.kind == 'board'` with its
`teammateId`; `queued` when pending starts or the concurrency queue hold work;
else `idle`.

Surfaces: Team screen (route `team`), quick-create dialog, executor picker in
chat lists teammates first (raw launch commands under "More pipelines…"),
`@handle` autocomplete in chat and card comments, board assign picker.

## Board storage

`app_data/boards-v1/<workspaceId>/board-<20-digit generation>.json`, one
document per project, copied from the `pipeline_library.rs` pattern:
create-only generation writes with fsync, revision check, damaged generation
skipped (previous kept), safe-mode refusal of writes, older generations pruned
(keep last 3). Behind a `BoardStore` trait so ADR-031 can replace it. Limits
from `board-v1.ts`. Never written into the project folder.

A board that was never saved reads as disabled with default settings.
Disabling keeps all data, hides the Board sidebar item, and removes the
`board` tool from new agent sessions.

## Statuses and automation

`backlog, todo` (unstarted) · `inProgress, inReview` (active) · `blocked` ·
`done, cancelled` (closed). Backlog never starts a run.

A card created without `status` (person `createCard`, agent `create`,
`handoff`) starts in `todo`. `moveCard.order` is the 0-based position inside
the target column (0 = top); the host renumbers that column's `order` keys
(layout only, no card revision bump). An absent `order` appends to the end;
a position past the end also appends.

Starting a run for a card (person `startRun`, accepted pending start, or a
wake rule) is one board generation plus one orchestration run creation:
claim the card (run holds the claim), move to `inProgress`, add a `run` link
and `runStarted` activity, create the run with
`RunTrigger::Board { cardId, teammateId, cause, chainDepth }` and the card
text in the resolved input. If run creation fails, the board change is rolled
back (claim released, status restored, run link removed) and an activity
comment explains why. A rolled-back start does not count toward the cooldown.

Run end: `succeeded` → comment with the truncated final result (≤ 4 KiB) +
run link, move to `inReview`; `failed` → comment with the failure, move to
`blocked`; `cancelled` → release claim, status unchanged. Agents never move a
card to `done`/`cancelled` directly: such a move becomes a proposal.

Wake rules (host events, never polling):

- assign: the teammate's `wake.onAssign` (`ask` → pending start in Inbox,
  `always` → start, `never` → only assign), unless the command says
  `start: now|later`. Only when the card is `todo`/`inProgress`/`blocked` or
  was created in `todo`; assigning a `backlog` card never starts.
- a person's `@handle` comment with `wake.onMention` → same rule, cause
  `mention`, the comment appended to the input. A mention on a card already
  claimed by a live run is only a comment.
- blockers: when all `blockedBy` cards are closed, a `blocked` card moves to
  `todo` (activity `unblocked`) and wakes its assignee by its rule.
- moved to `todo` by a person with an assignee → rule, cause `movedToTodo`.

Loop protection: `chainDepth` is 0 when the cause actor is the person; +1 when
it is a chat agent or run member (from the causing run's depth); stops at
`MAX_TRIGGER_CHAIN_DEPTH` (pending start instead). A run's own board writes
never wake the same card. Per-card cooldown 60 s between automatic starts
(only successful starts count: a `runStarted` whose run link is still on the
card). One
live run per card (claim). Concurrency: per teammate `maxConcurrentRuns`, per
board `settings.maxConcurrentRuns`; excess starts queue in priority then age
order and start when a slot frees.

Claims: lease `CLAIM_LEASE_SECONDS`, renewed by holder activity, held by runs
until run end; host sweeps expired claims. `claim` on a claimed card →
`ALREADY_CLAIMED` (tool text: do not retry, pick other work).

Run engine (host, `board_runs.rs`): board runs are created through the same
path as `orchestration_start_run_v6` (scope check, plugin-node check,
frozen snapshot, scheduler). The engine observes committed orchestration
generations; when a board run ends it records the end on its card once
(idempotent across restarts: a `runFinished` activity or a host comment
carrying the run id marks it) and retries queued starts of that project. The
result is the last succeeded step's recorded output or verified native final
answer; a failure comment names the failed step, its code and bounded
detail. A 60 s sweep releases expired agent claims and run claims whose run
is gone, then retries queues. Details:

- A start that hits a concurrency limit waits in `BoardV1.queuedStarts`
  (`QueuedStartV1`: id, cardId, teammateId, cause, chainDepth, requestedBy,
  createdAt; stored in arrival order, started by card priority then age). The
  entry and a `queued` card activity are written in one board generation; the
  generation that starts the run removes the entry. The queue is part of the
  board document, so it survives a restart: at startup the engine loads the
  boards of projects with teammates and drains their queues. At most 500
  queued starts per board. Teammate `queued` counts pending starts plus
  queued starts, both read from the document.
- Cooldown, too deep a chain or no run engine turn an `always` start into a
  pending start for the person instead of dropping it.
- A run member's own writes never wake the card whose claim or run link
  belongs to its run.
- A queued start is dropped when its card is closed, moved to `backlog`,
  deleted, unassigned or reassigned, when its teammate is disabled or
  deleted, and at drain time when it no longer applies (claimed, board off,
  teammate not assignable, start refused). A start still without a slot keeps
  its place. Without a run engine the queue is kept, not drained.

## Agent access: the `board` host tool

A second host tool beside the coordinator `workspace` tool, enabled by
`NativeRuntimeConfig.host_tools: ["board"]`, independent of `coordination`
(it must not disable native subagents). Bridges:

| Harness | Mechanism |
|---|---|
| Claude Code | same local HTTP MCP server as coordination (bearer token), tool `board`, `--allowed-tools` gains `mcp__piui__board` (exact name follows the existing server name) |
| Hermes / ACP | same HTTP MCP in `session/new`/`session/load` `mcpServers`; ACP needs `mcpCapabilities.http`, otherwise `unsupported-board-tool` |
| Prime | second SDK custom tool |
| Codex | second dynamic tool on fresh threads; Codex persists it, so a resumed thread started with it keeps it and one started without it gets none |
| Pi | session-scoped generated extension `pi-board.ts`, registered only for ordinary Pi when `board.settings.piBoardTool` is true and host tools include `board`; Nano stays excluded |

`runner.mjs` validates `BoardToolOperationV1` with exact key sets and emits
`NativeEvent::BoardRequest { request_id, operation }`; the host answers
through the same response path as coordinator requests. Where the tool is
unavailable the chat shows "Board tools unavailable in this chat" and the
instruction block tells the agent to ask the person to update the card.

The host offers the tool only when the project board is enabled, the
project is not the personal chats pseudo-project, safe mode is off and
`HarnessKind::supports_board_tool()` holds. For Pi this additionally requires
the explicit `settings.piBoardTool` opt-in (off by default); an already-open Pi
chat loses access on its next tool call when the opt-in is turned off. Otherwise, with the board
enabled, the session carries the notice `unsupported-board-tool` and an ordinary
chat gets the short "ask the person to update the card" block: additive
`SessionSnapshot.notices` and workspace event `{type:'notice', code}`
(contracts/workspace-v15.ts). An adapter that finds out at start emits the notice
itself: ACP without HTTP MCP `unsupported-board-tool`, a resumed Codex thread
whose rollout shows it was started without the board
`unsupported-board-tool-resume`. The write budget
(`MAX_AGENT_WRITES_PER_TURN`) is keyed by session and turn: every `prompt` or
`follow-up` send starts a new turn; a `steer` joins the running one.

Actor and scope come from the session binding (`BoardBinding { workspace_id,
session_id, run_id?, member_id?, profile_id?, teammate_id? }`), never from
arguments. An agent only touches its session's project board. Permissions:
ordinary chats use `settings.chatAgentPermissions`; managed runs started for
a teammate use `teammate.board`; other runs get read+comment. A board-linked
timed/event run grants its orchestrator member the target teammate's board
permissions, scoped to the host-created root card and its direct children, while
the schedule, occurrence, target revision and root shape stay valid. Agent-written
card text shown to another agent is wrapped as untrusted task data.

Mode: `auto` (default) applies writes immediately with an undoable activity;
`proposal` turns writes into proposals (Inbox + inline chat card). Closing is
always a proposal. Rate limit `MAX_AGENT_WRITES_PER_TURN` per turn.

Dedup: `create` without `confirmNew` returns `possibleDuplicates` when open
cards overlap by title/label tokens (lowercased word + trigram Jaccard ≥
0.45). `context` returns the chat's active card and up to 5 similar open
cards. Creating from a chat links the card to that chat and makes it active.

## Board-linked automations

A timed or event schedule may carry an optional `boardTarget { teammateId,
teammateRevision, workers, maxChildren, maxRework }`; overlap must be `skip`, the target
must be an enabled assignable agent teammate (Pi/Codex/Claude Code, not an
`llm`/callable/conditional/router director) of the same launch command with
board `read/create/assign`, and all pipeline inputs remain required. `workers`
is an explicit allowlist of assignable non-self teammates (no board write rights
required); `maxChildren` defaults to 8 and is capped at 8. `maxRework` (0 to 3, default 1)
is how many times a review may return work without a person. Save/enable and
every due or event claim revalidate the target and worker revisions and inputs;
stale targets fail the occurrence with `launch-command-changed`, never
synthesize data, and leave ordinary schedules unchanged. One open cycle per
schedule: a later occurrence waits until the root card is closed/cancelled, and
closing notifies the host to release the schedule. A run refused or cancelled
before its root card exists releases the schedule when it ends.

Before the first ready step of a linked run starts, the host creates exactly one
root card `automation-<runId>` (`createdBy: Host`, `inProgress`, assigned to the
target, claimed by the run and linked with `CardLink::Run`). Creation is
idempotent across recovery. The board must be enabled in `auto` mode; the lead
orchestrator must support the board tool and, for Pi, the project must opt in to
`piBoardTool`, and the target must have read/create/assign permissions. Failure
fails the ready step closed rather than running without visible intent.

Only the orchestrator member receives the generated director instruction block
and a scoped context (`director_card`, including only the allowed `roster`). It
may read the board, update/comment on its root, and create/assign/move direct
children within the existing per-turn write and `maxChildren` caps. It cannot
claim, release, link, reassign the root, assign itself or a worker outside the
allowlist, close a card, or touch unrelated cards. Checks repeat in each
mutation transaction. Pi still only receives the tool through the explicit
project opt-in; other harnesses keep their own adapter and static support rules.

Child workers must have `wake.onAssign=always` ("Starts when assigned") if the director is to start them without a person. The existing Inbox start request remains for `ask` and never silently starts.

The run engine observes finished board-linked timed/event runs and records their
result/failure on the root once. The root stays `inProgress` while workers or
the review go on, and is `blocked` when a child failed or a person has to act.
Each child keeps its own `[code]`: a code repeated with another title is
refused. Once the initial run and every child execution really
succeeded, the host freezes the successful worker run ids, links and starts one
deterministic read-only review run `board-review-<rootRunId>` (no tools, launch
command, network or board writes). It gets the request (the run inputs, the
director's own task, expected result and role) and, for each card, its assignment
(title and description) with its result; the reviewer is told when one was cut.
With two or more results the run has two steps: `answer` merges them into one
answer, and `review` judges each result against its own assignment and the answer
against the request. A repeated review also gets the earlier remarks, checks them
first and does not reopen work that was not sent back.
Only a validated JSON verdict `accepted: true` with a non-empty
`summary` moves the root to `inReview`; `false`, malformed output or a failed
review leaves it blocked with a reason. The accepted answer itself is the result
comment on the root, with the verdict after it. `rework` has one line per card,
`#2: what to redo`, or `answer: what to change` when only the merged answer is
wrong. While reworks are left (`maxRework`), the verdict and the return are one
board transaction: each named worker gets its own line, and the next review is
`board-review-<rootRunId>-r2`, `-r3` and so on. An `answer` alone starts no
worker, only the next review. When several cards are open to blame and none is
named, nothing goes back by itself. Then the root keeps `reviewRemarks`: a person
accepts it (`done`) or sends it back (`returnWork`; all cards when none is named). A
review delayed by a pause or a restart starts on a later sweep. One that can no
longer start (the automation or teammate changed, a result is missing) hands the
root to the person in `inReview` with a comment.
Cancellation or failure blocks the root with a visible reason. A person moving a
successful root to `done` completes safe `inReview` children in the same board
transaction; unsafe children are deferred and reported rather than forced.
Closing or cancelling the root closes the cycle and frees the schedule.

## Chat ↔ card

`CardLink::session`. The most recently linked open card is the chat's active
card: chip in the chat header (open / unlink / change). Set by the person
("Link to card"), the agent (`link`), or `create`/`handoff` from that chat.

Instruction block for ordinary chats when the board is enabled and the tool
is available (≈150 tokens, injected through the existing per-harness
instructions path):

> This project has a PiUI board (tool `board`). Active card: #42 "Fix login"
> (inProgress) | none. Keep the board truthful: when this conversation starts
> a distinct piece of work the person wants tracked, call board context
> first, prefer updating/commenting/moving the active or a similar card, and
> create a card only for a distinct deliverable. Do not create cards for
> questions or small talk. Hand work to teammates with `roster` + `handoff`.
> Never move cards to done/cancelled; move to inReview when you finish.

## UI

- Route `{ name: 'board'; workspaceId; cardId? }`, sidebar per-project item
  "Board" (shown when enabled; project menu offers "Enable board" otherwise).
- Columns = statuses; `done`/`cancelled` collapsible. Card: `#N`, title,
  priority mark, labels, teammate avatar, run/claim dot, link count.
- Card drawer: fields, assignee picker (availability, notAssignable reason),
  blockers, parent, linked chats/runs, timeline (comments, activity with Undo,
  proposals with Accept/Reject), Start/Stop run, comment box with `@`.
- Keyboard: columns `role="list"`, cards `role="listitem"` with roving
  tabindex; arrows move focus, `Shift+←/→` moves status, `Enter` opens, `n` new
  card, `/` filter, `Esc` closes; `aria-live="polite"` announcements. Drag and
  drop is an enhancement over the keyboard path.
- Route `{ name: 'team'; workspaceId; teammateId? }`: list with status pills,
  quick-create (3 steps: identity; simple agent chips or existing pipeline;
  rules), detail with assigned cards and run history.
- Inbox: sections "Board proposals" and "Runs waiting to start".
- Settings: per-project board toggle, agent mode, chat agent permissions,
  concurrency.
- UI Lab: `boardFake.ts` and `teammatesFake.ts` with seeded data; every flow
  works there.

## Roadmap

0. Spikes: Codex `thread/resume` MCP/dynamic tools override; ACP two tools;
   generation write latency at 2000 cards; save-teammate transaction.
1. Board for people + teammates (store, contracts, Team screen, picker).
2. Agents in chats (`board` tool, active card, dedup, auto+undo, roster,
   handoff, mentions).
3. Board-driven runs (`RunTrigger::Board`, wake rules, claims, results,
   blockers, concurrency, loop protection).
4. CLI fallback for Pi/Codex-resume, steering comments into live runs,
   archive, teammate-pack and markdown export.
