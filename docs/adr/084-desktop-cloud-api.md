# ADR-084. Cloud conversations and company cases in the desktop client

## Context

The signed-in desktop account owns the credential. Its web window is a separate
untrusted browser with no desktop IPC. A cloud chat in the main desktop window
needs the same server history and active turn as the web app. A local chat
continues to belong to the device. Selecting another location never copies or
moves messages, attachments or commands.

## Decision

Only a device with an active account and the cloud entitlement may request
`GET /api/desktop/v1/workspaces/{workspaceId}/cloud/context`, after the account
has discovered `capabilities.cloudConversations`. No second discovery, browser
cookie, API key or user-supplied base URL enters the flow. Servers that omit
the capability retain the existing isolated browser entry point. Safe mode
does not contact a server.

The account generation, workspace, entitlement and profile govern every
response. Context v1 exposes conversations v1 only. Context v2 exposes the
intersection of server and host family/version pairs. An account epoch also
detects a move away and back. A second epoch invalidates pending operations
when the profile or the set of available families changes. Transient loss of
connectivity disables new reads and cuts streams. A matching account can
resume after reconnection. The server compares `X-Nano-Cloud-Profile` before
serving each request after discovery. Losing the workspace or profile ends
the location.

- Conversations v1 covers lists, history, send, replay of a known turn,
  approvals and a stop of one exact server turn. Stream protocol v2 is
  consumer-driven, with an explicit next frame and close. Closing a reader
  detaches the local view and leaves the server turn alone. A transport failure
  after send has an unknown outcome. A recoverable retry uses the original
  client message ID. A lost server turn is never automatically resubmitted.
- Conversations v2 adds the rich operations and the server's attachment
  policy. File names and opaque handles cross IPC. Only native dialogs grant
  paths. In-flight steps keep their handle, an upload offset cannot exceed the
  local file size, and retrying an inline send rechecks its ordered digests
  even after a new pick. Replacing the main window document revokes its
  readers and handles.
- Business v1 shows only an authorized employee's cases and a permitted
  read-only projection of one case. The summary preserves decimal text.
  Losing one case removes the detail and calls for a refresh, leaving the
  workspace intact. A decision still needs the signed-in web flow and its
  current version check.

The isolated window can request the server to open an eligible business case
or the original of a context transfer. The main window supplies a kind and an
opaque id. Native code builds `X-Nano-Cloud-Target` and requires a response
confirming that target, workspace and profile. Only the existing trusted
`/api/hermes/sso/desktop` callback may be used. The optional `workspace`
query contains the server slug, distinct from a device's public workspace id.
The one-use code binds the launch to the owner. Expiry, confirmation and the
return path are server responsibilities. The host never persists a link or
falls back to another destination.

## Verification

The fixtures under `contracts/fixtures/unified-shell` cover the server
projection, streaming and rich requests. Rust tests use an in-process
synthetic service and exercise stale profiles, workspace removal, offline
recovery, upload conflicts, cross-owner handles and SSO mismatch. This proves
the client boundary. A running server and real device remain separate release
checks.
