# ADR-111: A turn does not rearrange while it is watched

Status: Accepted. Changes ADR-073.

## Context

ADR-073 folded every reply that had work after it. A person watching a turn read a reply, then saw it move into the
folded line. It hit finished answers too: a background task that ends after the answer wakes the agent, new work
follows, and the answer folded.

A second fault made this worse. The host read a snapshot's blocks from the bridge and its revision afterwards. A block
that arrived between the two counted as included, so the window dropped its event. The message a person had just sent
could go missing, and two turns merged into one.

## Decision

- While the last turn works, each run of reasoning and tools is its own closed line and replies stay where they were
  written. A turn watched while it worked keeps this shape until the next message. Earlier turns, and a chat opened
  later, fold as in ADR-073.
- `NativeBlock.answer` marks a reply the harness itself ended its turn with: `stop_reason: "end_turn"` in Claude Code,
  `phase: "final_answer"` in Codex. Work before and after it folds separately; the answer stays. The field is optional:
  other harnesses keep the last reply rule.
- A snapshot request leaves a mark in the session's event stream, in the place the bridge took it. The snapshot takes
  its revision when the host reaches that mark.
  If a person's message published before the mark is still absent from the blocks, the host reads again, at most twice.
- A swarm agent's reply is JSON for the host. The window shows the lead's words and task titles, or the reviewer's
  decision, while it is still being written too. Text that is not such JSON is shown unchanged.

## Consequences

- A long working turn takes more height than one line.
- The live window and a reopened chat show a finished turn differently until the next message.
