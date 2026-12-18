# ADR 092 · Working with company cases in Desktop

Status: accepted

## Access

The cloud shell can read cases when the server offers `business@1`.
Offering `business@2` alongside it enables the native desk and the nine
commands in `contracts/nano-cloud-cases-v2.ts`. Older servers keep the
existing read-only panel and the authorized link to the same cloud case.
The remote viewer does not gain any of the commands. Changes of workspace,
profile, account generation or advertised families retire the pane.

The main window only offers actions from the current case view. A decision
also requires its explicit decision ID, review state, question, report and
lines. The server verifies authorization, desk version, case version and
decision ID on receipt. A handoff deadline clears the open snapshot even
without a network response. The visible pane refreshes on return and every
20 seconds, the same interval as the web activity panel. It merges only
contiguous comment events within the same case revision and desk version.
Lost access retires the affected snapshot. A transient outage preserves the
draft until the next read if the previous grant and revision still apply.

## Files and results

A user picks both UTF-8 CSVs through the native dialog. The WebView sees a
filename, byte count and scoped handle. Rust validates the content, role
and digest before upload, applying the server's existing inline size
policy. A replacement requires explicit agreement. A download starts only
on a user request and verifies the digest before committing the destination.
Filtering rows retains their original positions for source lookup. Monetary
values and credits cross IPC as decimal strings. A missing cost stays
unknown. A decision does not instruct a payment.

## Recovery

Each explicit action reserves a new request ID before submission. The
existing cloud storage namespace stores only that ID and the command name,
plus case ID and version where applicable. A write fails closed if the
recovery marker cannot be verified. A definitive response clears the marker.
An ambiguous outcome, including an owner change during submission, leaves it
for a read-only receipt check when that owner returns. Explicit sign-out
uses the existing cloud storage cleanup policy.

There is no automatic POST retry. Receipt checks match the request and any
known case, version and decision outcome. Missing receipts do not prove a
request failed. A user may dismiss a reminder after checking independently.
An unresolved command blocks repeating that action or casting a contrary
decision. It does not block an independent stop request.

## Continue from a line (0.3.34)

A server that has the personal report mark (migration 367) also declares
`businessbookmark@1` with the `id` field, like every other family. The host
accepts it only together with `business@2` and ignores other versions; an
older host or server shows nothing and sends nothing. The commands
`nano_cloud_case_bookmark_v2` and `nano_cloud_case_mark_v2` read
`GET business/cases/{id}/bookmark/{version}/{revision}` and save with
`POST business/cases/{id}/bookmark` carrying exactly `version`, `revision`,
`position` and `stamp`. Both need the declared pair before any request.

The position is the one-based index in the full report, taken before any
filter or search. The stamp belongs to this device's last read and lives in
memory only, never in storage, the recovery journal, logs or a URL. A new
case, version, revision or family availability forgets both and reads again.
Only an explicit click saves; the host sends the save once, and a lost
answer is never repeated. The person may only refresh the mark, which shows
the saved line with a new stamp.

The case card does not say who owns the case, so Desktop does not guess:
it reads the mark and the server decides. The mark group appears only after
the first answer for the case and report revision, so a reader who is not
the owner never sees it, not even while the read is in flight. A new case
version (a comment) reads the mark again. Meanwhile the group stays and no
earlier line is shown until the new stamp arrives. If the mark was verified
on this case and revision, the row button also stays, inactive, and keeps
keyboard focus. A save never carries the stamp of another version. If "Go to
line" disappears in the meantime, focus moves to "Refresh mark".

The row button exists only with a verified stamp or during that background
read. After any failure, including a failed first read or a background read,
it is removed until a read succeeds, so no control looks usable while it does
nothing. The group keeps "Refresh mark" and the notice that the mark could not
be verified.

Refusals: 409 `case_conflict` after a save leads to one read and the notice
that the mark changed; after a read it re-reads the case. 404
`case_not_found`, which also covers the server's 403 business refusal and a
reader who is not the owner, removes the mark and every control. The first
such 404 for a case and revision quietly re-reads the case. Later ones on the
same screen re-read it only if a mark was shown there, so a reader does not
cause an extra case read on every comment. A 404
without an error body, for example from a node without the route during a
staged rollout, reaches the WebView as `unsupported-server` and turns the
mark off without a message, as `feature-unavailable` does. 404
`workspace_not_found`, 401 `device_revoked` and the other owner codes end
the pane and read the context again. A real 403 is only `scope_missing`.
A dropped connection after the server accepted or blocked the request is
reported as unverified and is not sent again. When the focused control
disappears after a failure, keyboard focus moves to "Refresh mark", or to
the line list when the mark is off. Focus that is still on a control, or
that the person moved elsewhere, is left alone.

Accepted limits, all fail-closed:

- An answer of the wrong shape is also reported as `unsupported-server`
  and turns the mark off silently. In the UI this cannot be told apart from
  a server without the route. The host does not relax its check. A release
  needs a live run of this Desktop against a server with migration 367,
  where the group appears and a save succeeds.
- If the access record changes without a new policy version (for example a
  renamed member), the server answers 404. The mark stays off until the case
  is opened again or its version changes. There is no automatic retry.
- If a device is no longer allowed in the workspace, the mark routes may
  answer 404 `case_not_found` before `workspace_not_found`. The mark closes
  first. The pane ends on the case re-read that follows that 404, or at the
  latest on the next regular read.
- If the very first read fails without a server answer (a dropped
  connection), the group appears with "Refresh mark" and the unverified
  notice, but without a row button or any line, even for a reader who is not
  the owner. The server's 404 on "Refresh mark" then removes it. Without this
  the owner would have no way to retry after such a failure.
