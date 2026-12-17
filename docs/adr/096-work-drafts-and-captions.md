# ADR 096 · Work drafts and caption excerpts

Status: accepted

## Decision

Both the desktop app and the browser use the same document instructions and
the same local Svelte caption editor. Each host owns its own layout, the
draft and permission to submit it. The editor receives a language and an
append callback. It has no account, storage, tool or transport API.

The user previews an instruction before inserting it. For a decision recorded
in WebVTT or SRT, the user chooses the supporting cue, can choose a second cue
for the deadline and fills in the details they have checked. The excerpt
quotes the selected text with the original time intervals. A voice annotation
is a hint. Confirming a speaker requires independent verification by the user.
Missing people and dates remain unspecified. This feature consumes existing
captions. It does not transcribe or identify speakers.

The source, unselected lines and intermediate choices stay in the editor.
Changing the source clears the choices. Closing the editor discards them.
The host receives only the reviewed excerpt through an explicit action.
Inserting text invalidates consent. The user can edit the combined draft
and must check the selected payer, gateway and provider before sending.

## Compatibility and failure

The optional browser entry uses `MeetingNoteOptionsV1` from
`contracts/meeting-note-v1.ts`. A host without the matching editor still
allows manual input. The existing work request and billing contracts are
unchanged. A late callback cannot send a draft or append across accounts.
A rejected append leaves the excerpt available for correction while the
same editor is open. An uncertain request outcome never triggers a retry.
