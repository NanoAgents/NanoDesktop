# ADR 094 · Opening the original after continuing a Web dialog

Status: accepted

The account may declare `capabilities.contextTransfer` in desktop metadata.
When enabled, the chat menu offers a direct copy of an eligible personal
Nano chat even if device execution is unavailable. When absent, the original
entry in Move work remains available on servers supporting device moves.
An explicit refusal disables online copies in both directions. Local archive
import keeps its own checks. Copying a chat still requires a reviewed selection
and consent. The host resolves each approved file again from the trusted
project and refuses unavailable files.

A Web copy is initially a restricted project. The first message still requires
the person's trust decision. The `nano_web_dialog_accept_v2` response adds a
single-use local creation UUID when the host can identify the source profile.
The older accept command returns its original shape. A manually chosen ZIP
never has a verified Web origin.

Only the main window can use `nano_web_dialog_start_v1`. It accepts that UUID
and a Nano create-session or create-chat request for the approved project.
It checks account custody and delegates to the usual workspace or placement
creation path. The regular commands, remote dispatcher and agent API keep
their existing contracts. A failed start may be retried. Successful creation
consumes the UUID and binds the local chat before runtime settings or the
first message can fail. No retry or upload is initiated by the link.

The native record contains a validated opaque transfer id and a binding hash
over the server, device, workspace, profile, project, chat and transfer.
The filename is derived from the local chat id. The record contains no prompt,
path, URL, email or credential. `nano_web_dialog_origin_v1` can read one
locally owned chat under the matching signed-in account. Deletion of a chat
removes its record. Sign-out and expiry clear all references. Startup and a
temporary disconnection preserve them. Offline, safe mode, remote access and
a moved chat do not offer the link.

Opening the original always requests a new profile-fenced cloud launch.
The server checks the source and access again. The desktop never reconstructs
missing origins from history, titles or filenames, including earlier imports
made without a verified reference.
