# ADR-088. Selected continuation copies and lost receipts

## Decision

A local chat remains owned by its project on this computer. A continuation in
another location is a separate dialog with the destination's permissions.
Opening an existing cloud case or a linked dialog goes straight to the
server-authorized original in the isolated browser described in ADR-084.

For Desktop to Web, the main window requests a preview with
`nano_web_send_preview_v1`. The host reads the persisted history without
starting a runtime. It returns complete, nonblank user and assistant rows.
Tools, reasoning and truncated rows stay out. Files are independent choices
from the session registry. A selected send uses `nano_web_send_v2` and requires
the preview ticket, exact row ids in original order, approved file ids and
fresh affirmative consent. A change to messages, files or workspace removes
consent. The v1 full-chat command retains its strict historical input and
output and refuses a selection, including a null selection. The client never
falls back from a selected copy to a full one.

The host obtains the profile from `GET /api/desktop/v1/me` and binds the
upload to it with `X-Nano-Cloud-Profile`. No valid profile means no selected
upload. The account, workspace, device, selected profile and ownership epochs
are checked before upload and before showing a result. Neither the remote
control nor the isolated browser receives host commands, credentials or
local archive paths.

### Recovery

The host stores a private journal in `web-send/receipts` under its account
data. The file name hashes the server, device, workspace and local session.
The journal holds the profile, row digests, attachment ids, archive digest,
idempotency key and last opaque transfer link. It contains no transcript,
filenames, paths, archive bytes or credentials. Writes use a synchronized
temporary file and atomic replacement before network upload. The private
archive spool is removed on return. The next send sweeps abandoned spools.

A definitive first refusal restores the previous attempt. An ambiguous
response leaves the attempt available across restart. A retry rebuilds just
the saved rows and attachments and must reproduce the same archive digest
and key. A new row in the source cannot be added to a retry. A replaced
profile cannot recover an old receipt. To change the selection the person
must explicitly leave retry mode and approve the new set.

The local attachment registry can lose file ids on restart. The person can
check the saved key directly through `nano_web_send_receipt_v1` without
restaging files. Only the native host issues the read-only request to
`GET /api/desktop/v1/workspaces/{workspaceId}/context-imports/receipt` with
the same profile and key. A missing receipt or unavailable source never
causes an automatic resend. An inaccessible file blocks local reconstruction.
Opening a returned `ctr_` link requires the matching workspace and fresh
server authorization.

### Web to Desktop

`nano_web_dialog_offers_v2` adds optional message and attachment counts to
the v1 list. Attachment references may share a single ZIP entry. The host
checks message count and rejects extra files before acknowledging the
import. The original opens by its opaque id. The selected archive starts as
a restricted local project, with separate trust review at first send. A
change of account or workspace invalidates outstanding results. The existing
import ledger protects retries after a lost acknowledgement.

## Evidence

- Rust tests cover a lost reply and restart, changed file contents, a
  different profile and account epoch, exact replay, definite refusal,
  receipt-only GET, interrupted import and v1/v2 command separation.
- UI Lab tests cover keyboard selection, a lost reply recovered without a
  second upload and a file refusal that preserves the reviewed subset.
  These use synthetic local data and the fixture transport.
