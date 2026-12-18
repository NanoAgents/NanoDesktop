# ADR 082 · Stop one turn on its execution host

## Decision

A session survives several turns. A delayed Stop from a second viewer must leave
the next turn alone. A local model session remains owned by the desktop even
when its model is hosted elsewhere. Pairing grants no separate execution owner.

[work.stop v1](../../contracts/work-stop-v1.json) defines the owners. The live
[workspace v15](../../contracts/workspace-v15.ts) projection optionally carries
`session.turnV1`. The bridge creates a random UUID for each running turn,
including a queued follow-up that starts without an idle event. The reference
expires with the runtime. The host never records it in history, the durable
catalog, model requests or logs.

The remote welcome offers `workspace_stop_turn_v1` after pairing. The original
remote v1 base list, workspace protocol number and all other command names stay
unchanged. A viewer needs both the capability and a valid active turn. A missing
or repeated declaration disables that action and leaves history available.
Legacy remote and desktop IPC interrupts receive a typed refusal, since an
unscoped request cannot be safely assigned to the turn a person saw. Fusion
continues through its existing broker and background tasks retain their own API.

## Admission and recovery

The UI captures the displayed ID before any async work. The host checks safe
mode, project trust, ownership, broker restrictions and admission gates. It asks
the runner for the current turn without reading history. The runner checks again
and reserves that turn in the same JavaScript task as its adapter call. A later
or duplicate request cannot call the adapter, pause the queue or revoke grants.

A command UUID correlates the receipt. The turn UUID fences duplicate attempts.
Only an accepted request or an uncertain reply after a matched dispatch secures
the outbox and revokes the session grants. A lost preflight reply sends no
interrupt. Missing replies and invalid receipts trigger a status refresh, never
an automatic retry. Acceptance means stopping. The native interrupted outcome
and terminal status establish stopped. For a managed turn the server's matching
terminal event or completed record is authoritative. Closing a viewer has no
stop semantics.

## Transfer state for a paired viewer

A chat that can move (Nano and the native harnesses with transfer) shows on the
desktop whether this computer still owns it. A paired viewer gets the same fact
through the additive `workspace_transfer_status_v1` capability
([contract](../../contracts/work-transfer-status-v1.ts)), declared in the
welcome next to the stop command; the v1 base list stays unchanged. It takes
one session ID and answers `none`, `waiting-for-activation`, `moved` or
`unknown` for that session only. It names no device, grant, work or generation,
reads only this computer's ownership store and fences, resumes or moves
nothing. The desktop's own `nano_execution_recovery_v1`, with the destination
and its grant, stays local.

A refusal, a lost reply, a reply for another session or any malformed answer
leaves the status unknown and the chat as it was. On a host that does not
declare the read, a chat that can move shows the paired computer with an
unknown dependency instead of claiming the computer is required. Reading grants
no right to send, stop or move: the composer and stop keep the execution
owner's checks on the host. Scopes per pairing (read only, start, edit) are a
separate decision.

## Checks

The Rust host and bridge suites use synthetic adapters for simultaneous viewers,
late stops, queued turns and lost replies. Browser UI Lab covers keyboard stop
with an unsent draft, a paired phone and an older host. These checks do not
exercise provider processes, paid inference or the production relay.
