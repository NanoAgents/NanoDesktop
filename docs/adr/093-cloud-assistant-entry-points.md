# ADR 093 · Opening assistant tools from the cloud sidebar

Status: accepted

The signed-in desktop sidebar offers these actions alongside New conversation.
They are independent of the agent picker and of the company case desk.

| Context family | IPC destination | Server target |
| --- | --- | --- |
| `assistantcreate@1` | `new` | `assistant/new` |
| `departmentassistants@1` | `department` | `business/assistants` |

Discovery uses the existing conversations v1 baseline and v2 family projection.
Older hosts and servers omit either unknown pair. The remote viewer has no
launch port. No choice creates, selects or publishes an assistant by itself.

The main window sends only a host fence and a destination through
`nano_cloud_open_assistant_v1`. Rust checks the active owner's grant and maps
the enum to a fixed target. The existing native launch path asks the server to
confirm that target, profile and workspace. The isolated window alone receives
the single-use SSO URL. No web route can be supplied by the sidebar.

Opening either page keeps the current conversation, drafts and attachments in
place. The web app owns the form, trial, department library and permissions.
Reopening the existing agent picker reads the current server list. A lost
grant hides only that action for the current owner. A changed profile causes
fresh discovery. No failed launch is replayed automatically.
