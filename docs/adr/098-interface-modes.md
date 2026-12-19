# ADR 098 · Simple and Full interface

Status: accepted

## Decision

The shell has two interfaces. Full is the default and shows everything. Simple
hides the entry points a person does not need to chat with an agent in a
project: pipelines, runs, automations, the library, session history, board and
team, Fusion, worktrees, macros, marks, split panes, moving and linking chats,
the browser, allowing Computer Use, and the Extensions settings.

`SIMPLE_HIDDEN` in `src/app/shell/interfaceMode.svelte.ts` is the only list.
Views ask `interfaceMode.hides(feature)` and never compare the mode.

The mode changes visibility only. It stops nothing, writes no other key and
changes no permission. It never decides who answers a message: a remembered or
default pipeline is restored as in Full, and is then shown.

- Never hidden: approvals, the Inbox and its count, trust decisions, errors,
  safe mode, every Stop, Pause all automations, the working permission, remote
  access and Plugins.
- What is in use stays visible: Runs once a pipeline has run (a paused run or a
  step that waits for a decision has no running agent), the rail entry of the
  open screen, a chosen pipeline, worktree or Fusion pair, a linked card, a move
  to another device that has started, an enabled Computer Use, settings sections
  that hold macros or worktrees on disk.
- A control that was in use stays until its view closes, so the focus is not lost.
- Hidden screens still open from a saved route, a run card or the Inbox.
  Shortcuts keep working.

## First run

`piui.interface.mode` holds `simple`, `full` or `ask`. An installation with no
`piui.*` key is new and stores `ask`; the question returns at each start until
it is answered. An installation that already has keys keeps Full and is not
asked. Unavailable storage means Full without a question. The store is the
first import of `main.ts`, before any module that could write a key.

The question is a lazy chunk. It waits for the host catalog and does not appear
in safe mode, over an error or confirmation, or in a remote browser. The UI Lab
shows it only with `?firstRun=1`. Its pictures are SVG in theme tokens, so they
follow the appearance and the style.
