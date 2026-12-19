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

Context protocol 3 binds every cloud fence to the host's custody. Both
context commands answer `protocol: 3` with an opaque 128-bit `custodyStamp`
that the host replaces whenever the custody, the location or the offered
families change. A cloud fence must repeat it; a missing or stale stamp is
`stale-fence` before admission, authorization and any request. The WebView
accepts only context protocol 3, so it offers no cloud location on a host that
issues no stamp, and an older WebView refuses protocol 3. Command names, the
local fence and the HTTP API are unchanged. The stamp is local IPC only: it is
never persisted, logged, exported, sent to the server or forwarded to a remote
viewer.

The isolated window can request the server to open an eligible business case
or the original of a context transfer. The main window supplies a kind and an
opaque id. Native code builds `X-Nano-Cloud-Target` and requires a response
confirming that target, workspace and profile. Only the existing trusted
`/api/hermes/sso/desktop` callback may be used. The optional `workspace`
query contains the server slug, distinct from a device's public workspace id.
The one-use code binds the launch to the owner. Expiry, confirmation and the
return path are server responsibilities. The host never persists a link or
falls back to another destination.

## Main window

The rail and command palette can show the current cloud location in the
desktop shell. The isolated web view remains available. A local editor with
unsaved pipeline changes prevents automatic restoration of a cloud view.
Manual switches use the ordinary navigation guard. The local shell retains
its existing storage keys and never migrates those drafts to cloud storage.

The cloud view stores drafts and the last route by account, workspace and
profile. A matching fresh context is required to display them. Explicit
sign-out cancels pending writes before clearing this account's cloud values
only when the host has verified the issuer and device in this run. If no
account was verified, an email, previous selection or cached identifier is
insufficient to decide whose stored values can be erased.

Hiding a live cloud chat leaves the same reader following its turn. Only a
lost connection calls for a manual reconnect. Stop targets the displayed
turn and its owner, including a first reply without a conversation ID. A
successful request alone gives no terminal outcome. Neither a cloud chat nor
a read-only case card certifies that the computer may shut down.

The remote browser shell keeps its negotiated command allowlist. Its cloud
clients also refuse local account commands before invoking the transport.
The UI Lab can exercise a synthetic signed-in cloud with
`?lab=demo&nano=signed-in`. Use `&cloudCases=ready`, `missing`, `conflict` or
`revoked` to exercise the optional company grant. The regular fixture has no
such grant and cannot launch an external page.

## Shared case presentation

Desktop and Web use the same read-only case facts for totals, file revisions,
approval questions and receipts. The Web host can also project a visible source
clause and confirmed credit use. Decimal amounts cross the boundary as strings.
A card never receives file handles, approval tokens, actions or navigation
targets. Each host remains responsible for authorization, downloads, refresh
and decisions. Web retains its native view if the shared bundle fails to load.

## Verification

The fixtures under `contracts/fixtures/unified-shell` cover the server
projection, streaming and rich requests. Rust tests use an in-process
synthetic service and exercise stale profiles, workspace removal, offline
recovery, upload conflicts, cross-owner handles and SSO mismatch. This proves
the client boundary. A running server and real device remain separate release
checks. `family_context.rs`, `cloud_tests.rs`, `nanoCloudWire.test.ts`,
`cloudFamilies.test.ts` and `nanoCloudContextClient.test.ts` cover context
protocol 3 against answers of protocols 1, 2 and 4 and a fence without a
stamp.
