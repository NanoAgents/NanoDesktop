# ADR-110 — Returned work and the team on the board

Status: accepted, 2026-12-26. Changes ADR-041 and `docs/BOARD.md`. Contract: `contracts/board-v1.ts`.

## Context

A director's tasks merged into one card, the reviewer read cut-off answers and called them incomplete, and a
rejected review ended the cycle without a next step. Nothing on the board showed that agents were at work.

## Decision

1. A task code names one task: a repeated code with another title is refused, never merged.
2. The reviewer gets every result whole, up to 15 KiB each, and is told when one was cut.
3. A rejected review returns the named cards to their workers once, by itself. After that the remarks stay on
   the root card and a person accepts the results or returns them again (`returnWork`).
4. The root is `blocked` only when somebody has to act. While workers or the review go on it is `inProgress`.
5. The board has one low strip with the team: those at work stand large with what they do now, the others
   small. It draws on the canvas of the swarm stage (24 frames a second, nothing while nobody works) and obeys
   reduced motion. Work flies between bots only on new entries of the cards' history.
6. A card says why it stands still and carries the button of the next step. Host sentences are matched whole
   against fixed templates to be translated; texts of agents are never changed.

## Consequences

One cycle may start up to two runs per worker and two reviews without a person. Codes and titles of old cards
stay as they are.
