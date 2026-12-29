# ADR-116 — Word and Excel files of a chat open in the app

Status: accepted, 2026-12-29. Extends ADR-074. Contract: `contracts/chat-documents-v1.ts`; host: `workspace_chat_document.rs`.

## Decision

- A `.docx` or `.xlsx` card opens in the inspector's place. The system application is still never started for Office files.
- `workspace_chat_document_v1` takes `read` and `write` with a session id and a file id. Scope, handle checks and safe mode are those of chat files. It serves `.docx`/`.xlsx` zip packages up to 20 MiB. Remote viewers have no access.
- `write` replaces a `.docx` only when its SHA-256 equals the `revision` the viewer read, through a sibling temporary file and a rename.
- The WebView parses the package itself (`lib/ooxml`): `DecompressionStream`, `DOMParser` and Svelte elements, no new dependency and no CSP change. Entry count and unpacked sizes are limited, a DOCTYPE is refused, external relationships are never loaded and links are plain text.
- Revision numbering and grouping are copied from Nano Web (`hermes-office-review.js`), and accept/reject from the runtime (`office_docx_track.py`). The same code numbers the view and applies the decision, so the two cannot disagree. A change to numbering is made in all three places.
- `.xlsx` is read only, one sheet at a time, with only the rows in view in the DOM (at most 100 000 rows and 256 columns).

## Consequences

- The host does not check that the written package is a correct document: a compromised WebView could damage a `.docx` of the chat, and only a `.docx`.
- The view is not Word's layout: page breaks, floating positions, theme colours and fonts, and number formats beyond dates and percents are not reproduced. List numbers are counted per list and level.
