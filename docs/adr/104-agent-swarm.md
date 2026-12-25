# ADR-104 — Agent Swarm

Status: accepted, 2026-12-24. Design and research: `docs/AGENT_SWARM_PLAN_RU.md`.
Contract: `contracts/swarm-v2.ts`.

## Context

A pipeline fits steps known in advance and Fusion fits one lasting partner. Many
independent tasks fit neither: the pipeline engine stops on one unclear step,
starts under one lock and rewrites a document of every run. One process per agent
also does not reach a hundred agents on a laptop.

## Decision

1. **A swarm is a list of rows.** A row is a harness, a model, an effort and a
   share. Any harness and model may be added, any number of times; one row is
   enough. In each level (work, repeats, review) the next launch goes to the free
   row furthest behind its share. A row with 0 runs only while no other row can.
2. **The host dispatches.** `crates/piui-swarm` owns the queue, shares, limits,
   retries and journal and has no Tauri dependency. A lead model is optional: it
   splits the goal and writes the result, and never assigns work. A person's own
   list needs no lead.
3. **Every attempt is an ordinary native session** with its native history.
   Its `runId` is `swarm-<run>`; it stays out of the chat list until the person
   opens it.
4. **Access has a ceiling.** `read` and `write` admit only harnesses the host can
   hold to them (`write`: Claude Code and Codex). Hermes, Prime Agent and ACP
   agents need `full`. Refusals come before anything starts. This is not a sandbox.
5. **Edits go to copies.** With git each writing attempt has its own worktree;
   the host commits, merges one at a time into the swarm's branch and runs the
   check command on the merged tree. The project folder changes only on Apply.
   Git older than 2.38 is refused before the start. A copy whose changes could not
   be collected stays. Commits a person adds to the swarm's branch are kept: the
   next merge goes on top of them. While a work tree stands on that branch the run
   pauses instead of moving it. Without git one agent writes at a time, in the folder.
6. **Limits belong to a subscription.** A limited source pauses all its rows until
   the reported reset; its work waits or goes to the other rows. A limit does not
   use up an attempt.
7. **Memory decides how many start.** One more agent starts beside running ones
   only while its estimated size and a reserve of 1500 MB are free.
8. **The journal is its own SQLite file.** After a restart a run is paused until
   the person resumes it. Interrupted tasks return to the queue when agents have
   copies; in a shared folder they become `uncertain` and wait for the person, and
   so does any task whose agent was cut off there after it began to work.
9. **Codex agents of all swarms share one app-server.** Starting a thread with a
   folder and write access makes Codex write project trust into the person's
   global `config.toml`, so a swarm thread starts read-only and is raised with
   `thread/settings/update`.

## Shared with the other modes

- **Usage limits.** A pipeline step stopped by a limit that resets within six
  hours waits and goes on in the same chat; a longer or unknown one fails as
  before. A chat offers "Continue then". A Fusion lead reads in the report which
  limit stopped its sidekick and when it resets.
- **Memory.** A pipeline step beside running ones also waits for free memory.
- **Shared Codex process.** One session that fails to start no longer stops the
  others of a pipeline.

Not shared: ordinary chats and Fusion keep one Codex process each, because a
hung turn is stopped with its whole process; the window keeps receiving events of
closed chats, which feed the Inbox, notifications and statuses.

## Consequences

The first release has no sub-leads, no agent-to-agent chat, no share changes by
the app and no swarm file format; saved swarms stay on this computer.
`system-file-v5` is unchanged. While a step waits for a limit the application must
stay open: after a restart it needs checking, like any running step.
