# ADR-089. A scoped readout for cloud graph checks and nested runs

Accepted for the optional graph presentation port.

## Context

The local editor checks the native project, resolves saved launch commands and
uses the orchestration v6 host. A cloud run belongs to a different workspace
and profile, executes a saved draft revision and may require a different
kernel. A successful local check cannot grant permission in the cloud.

## Decision

Ship an additional Svelte mount in the same scoped graph artifact. The
presentation port, draft contract, portable schema and kernel keep independent
versions. A host using an older module can feature-detect the mount and keep its
existing editor. Existing native runs continue to use the native host.

The owner sends snapshots to the panel and accepts four kinds of request.

- Check the selected saved draft revision without starting it. Invalidate the
  check when the draft, revision, owner or capabilities change. The server
  rechecks at start. Kernel 1 does not provide structured admission.
- Read a child through the parent's pipeline step and current task revision.
  Follow the edge only when the returned run names that parent and step.
- Request result text for an accessible descendant step and revision. Render it
  as plain text only. Never send session references, history, credentials or the
  saved graph itself. The host already presents top-level step results.
- Ask to stop the entire selected run after explicit confirmation. A poll of
  the same root and revision preserves confirmation. A new revision invalidates
  it. The host owns command identity, retry, receipt and reconciliation. Show a
  requested stop only when the host reports it. The terminal state comes from
  the server.

An unavailable route for a new start leaves a previously admitted run visible.
The owner verifies user, workspace, profile, relation to the selected root and
expected revisions again, prevents overlapping mutations, and drops late replies.
An unfinished check or read leaves confirmation and stop available on the
current root. Only mutations set `busy`. Each panel update returns whether
the supplied snapshot was accepted. An invalid snapshot clears the panel and
leaves the host's own stop control available.
Clear and dispose the panel before changing identity. The port has no storage,
network access, native bridge or authorization logic.

Since 0.3.35 the Desktop main window is also a host of this panel and the
shared editor for cloud pipelines (ADR 097). It keeps every rule above, sends
only `cancel` and leaves the other run actions to the Nano Cloud window.

## Verification

The projection tests cover protocol fallback, detached branches, duplicate
identities, task revisions, policy errors and draft changes. The static graph
fixture exercises both editor and panel with the packaged JS and CSS in a
persistent browser profile, including a narrow viewport and connection loss.
