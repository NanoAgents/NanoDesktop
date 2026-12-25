# ADR-108 — A swarm reads as a chat

Status: accepted, 2026-12-25. Extends ADR-104.

## Context

ADR-104 showed a run as a page of task groups and shares. It answered "how much
is done" and hid everything else: which agent works, on what, what it reported
and what the reviewer said. The agents could not tell each other anything, and
a person could only pause or stop.

## Decision

1. A run is a session of its project: it is listed among the project's chats
   and opens as one screen with a live stage, a feed and a message field. The
   chats of its agents stay out of the list, as before.
2. A place is an agent. A run gives every attempt a number within its role
   (`lead`, `work`, `check`): a free one that the same harness and model held
   before, else the next new one. "Agent 3" stays one figure of one colour
   through its tasks, and a run may name more agents than work at once.
   `run.agents` lists every place taken with its latest attempt; the number is
   presentation and changes no scheduling.
3. The feed is a projection of the run's journal: goal, messages, plans, reports,
   notes, verdicts, failures, limits, the result and changes of state. Entries
   are numbered, never change, and are read by page. Text is cut at 2,000
   characters and read whole on request. It is no second chat format: the
   native history of each agent stays the source of its work.
4. What an agent does this second (thinking, writing, a tool with its title)
   leaves the host in batches, at most twice a second for a run, on
   `piui://swarm-activity-v2`. It is never stored. The blocks of an agent's chat
   still reach the window only once somebody reads that chat.
5. An agent may end a report with one `NOTE:` line. The host puts the notes into
   the prompts of attempts that start later and into the feed. Agents send each
   other nothing else and have no tool for it.
6. A person writes to a run (`say`). The lead reads it, answers and may add
   tasks; without a lead every line is a task. A finished run goes on.
7. An agent is a bot of open-bot-avatar (MIT): colour is the harness, shape is
   the model, on the stage, in the feed and in the captions. A lead wears a
   crown and is the largest, a reviewer wears glasses. `docs/SWARM_BOTS_RU.md`
   lists which model has which shape and why; a test holds the code to it. A
   model outside the list gets a plain figure by its name.
8. The stage draws the bots on one canvas, 24 times a second. A look (shape,
   colour, face, turn) is drawn from its outline once and then copied. Nothing
   is drawn while no agent works, while the window is hidden, or beyond one
   frame with reduced motion. The seats above the canvas are plain buttons, so
   the pointer, the keyboard and a screen reader meet the same agents.
9. The feed keeps its end on the page: past 160 entries it lets go of all but
   the last 80, and paging back reads them again.

The IPC contract becomes version 2 (`contracts/swarm-v2.ts`). The journal keeps
its file and its version: it gains events, and runs written by 0.3.47 open.

## Consequences

The plan of ADR-104 left out a feed and any exchange between agents because it
costs attention and tokens. The feed costs no model turn. A note costs its own
length in every later prompt, so its size and number are capped.

In the Lab, headless and without a GPU, a stage of 12 agents took 76% of the
main thread as animated circles and 15% as bots; 100 agents finishing 300 tasks
in under a minute took 93% and 59%. The whole window without the stage took 13%
and 17 to 21%. Synthetic evidence only.
