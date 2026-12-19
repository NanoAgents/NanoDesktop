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

## Review two revisions locally

The same optional Svelte review component handles an existing draft and two
pasted texts. The reply shortcut is an explicit action. It starts with the
submitted content, without the exact removable instruction, and the reply.
The comparison is line-based plain text. It aligns identical paragraphs,
unique clause bodies and labels, then shows edits, additions, removals and
relocations with line numbers. A move has one decision for both positions.
Names, dates, amounts and user marks are hints for human review. The final
preview is required even when all individual changes were accepted.

The desktop imports the editor on demand. The browser uses the optional
`mountRevisionReview` export in the same verified conversation artifact.
Both follow `contracts/revision-review-v1.ts`. After explicit confirmation,
`apply(reviewed, original)` transfers the reviewed text to the current local
draft and retains the original only for reference in that form. A prior
draft can be restored before further edits. Changing a draft invalidates
consent. Only the final draft may enter the existing separately confirmed
request. The source, comparison decisions and marks are never added to it.

Each mount belongs to one live form. A change of owner, loss of access or
disposal invalidates callbacks and clears transient copies. A budget pause
for the same member does not authorize another request. After a reply the
browser must explicitly obtain new terms. An unavailable editor falls back
to manual input. No storage, transport, provider, pricing or IPC change is
introduced by the comparison.

## View two published revisions

A host that shows two published revisions of a document uses the separate
`mountRevisionRead` export of the same artifact (`RevisionReadOptionsV1`).
`RevisionReviewOptionsV1` and `mountRevisionReview` are unchanged, and the
desktop draft editor keeps its hand-off. The entry mounts the same component
in a fixed view-only mode: it compares at once and has no editable text,
decision, final text, consent or hand-off, and it accepts no callback. Each
line is one published fragment. The component names both sides with the
host's labels, counts their fragments and says that published fragments are
compared, not source files. Disposal removes both texts from the page.

An artifact without `mountRevisionRead` predates this mode. Its host must
show the comparison as unavailable. It must not fall back to
`mountRevisionReview`, which would offer a draft hand-off.
