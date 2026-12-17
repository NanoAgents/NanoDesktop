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
