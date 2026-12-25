# ADR-109 — The tail of a chat

Status: accepted, 2026-12-25. Contract: `contracts/chat-tail-v1.ts`. Why: `docs/PIPELINES_RETHINK_RU.md`.

## Context

People already write pipelines as sentences: "build it, then two Sol reviews, then a PR". Drawing the same
thing as a graph gained nothing, and in a chat the agent forgets a step, stops at "ready for review" or dies
with the application. A graph's `repeat_from` starts a step afresh, so an author would lose its context.

## Decision

1. A tail is a fixed-order list of steps under one ordinary chat: check command, review, commit, pull
   request, deploy. The host owns its state; every turn, tool, credential and history stays with the harness.
   Graphs stay as they are for schedules and complex schemes.
2. One agent writes, in its own chat. A failed check and reviewers' remarks return to that chat, two rounds
   at most, then a person decides. The command's exit code is a verdict; a review is advice the author may
   reject. An author that changes nothing after remarks has rejected them and is not reviewed again.
3. Reviewers are ordinary linked chats in `read-only`, with the task and the diff and nothing else. Only
   harnesses that enforce reading can review. The person picks them, so this is not a delegation by the author
   and the rule on comparable authority does not apply. This is no claim of an OS sandbox.
4. The check command is the person's own text, shown before sending, one line, run in the folder of a trusted
   project. Commands found in manifests are only suggested. Commit, pull request and deploy are done by the
   author with the chat's permissions. Deploy always waits for approval.
5. The diff is between two snapshots of the folder, taken without touching the person's index or branch. Other
   writers in the same folder show up in it.
6. A person's message holds a working tail and answers a waiting one. Their words may take the work elsewhere,
   so a commit, pull request or deploy they interrupted is given anew instead of being counted as done. One
   permission sends one deploy. A commit counts when it is there or nothing is left to commit, a pull request
   when its address is known. A chat whose permissions refuse every command is refused such steps at once.
7. A usage limit that resets soon is waited out in the same chat. After a restart a check or a review repeats,
   because it changed nothing; an author's turn with an unknown outcome asks the person instead.
8. Steps come from the person's words by local rules, without a model or a network. The author reads the same
   words, so the message ends with a note that the application does those steps.
9. State is one JSON file per chat and per project in `chat-tails-v1`: steps, stage, snapshot ids, and
   reviewers' answers and check output cut to 4000 characters and 6000 bytes. An unreadable file is set aside,
   never deleted. Safe mode reads and starts nothing.
10. A reviewer reads a change nobody vouches for, so the linked-chat tool refuses it.
11. The project's own steps end without a word when an answer changed no files.

## Consequences

- Outside git a tail runs a command but not a review.
- Snapshots are unreferenced commits; git removes them by its own schedule.
- A chat works on one tail at a time.
- Pipeline runs now store when they began and ended. A build up to 0.3.47 cannot read such a file and
  removes it, so going back to one of them loses saved pipelines and runs.
