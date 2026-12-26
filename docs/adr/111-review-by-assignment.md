# ADR-111 — Review by assignment and one assembled answer

- Status: Accepted
- Date: 2026-12-26
- Changes: ADR-110 (one automatic return, all cards when none is named)

## Context

The reviewer of a board cycle got the original request and the raw results, but not what each worker had been asked for.
A result that did its own part could be rejected for missing somebody else's, and the whole remark went to every returned
worker. A review that named no card returned all of them. Nobody merged the results, so the person got several cards
instead of an answer. A comparison on 0.3.49 spent nine runs on a rejected cycle of three workers.

## Decision

1. Each result goes to the review with its card's assignment. The director's own task is part of the request, and the
   director's profile fields no longer leak into the reviewer's prompt.
2. `rework` names cards one per line with a remark each; a worker sees only its own. `answer` means that only the merged
   answer is wrong. A review that names nobody returns nothing by itself unless there is a single card.
3. With two or more results the review run first merges them (`answer` step) and then judges the merged answer. It stays
   one run, so its identity, links, recovery and cancellation do not change. The accepted answer is written on the root.
4. `boardTarget.maxRework` (0 to 3, default 1) limits automatic returns. The verdict and the return are one board
   transaction, so the card never shows a refusal while the work is already going back.
5. The root card shows the runs and tokens of its cycle, in total and by teammate.

All contract fields are optional and omitted by default: `boardTarget.maxRework`, `reviewRemarks.notes` and
`reviewRemarks.answer`.

## Consequences

A cycle of two or more workers costs one more model turn per review. An older build refuses a board or a schedule that
uses the new fields, because unknown fields are rejected.

## Not done

Messages between agents: they add turns without evidence of better results. A specialist started without a director waits
for a repeated comparison.
