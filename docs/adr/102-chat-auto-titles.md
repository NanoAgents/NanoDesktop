# ADR-102 — Chat names written by the model

Status: accepted, 2026-12-21.

## Context

A new chat took its title from the first line of the first message. Many
people start every chat with the same filler ("слушай, смотри, ..."), so the
sidebar and the tabs showed one name for every chat. Codex and Claude name a
chat after what it is about, with a model.

## Decision

- **When.** A chat started from the new-chat composer is named once, after its
  first answer ended (the session is idle and has one complete assistant text).
  It may be named once more after its third answer: the model gets the current
  title and answers with it unchanged when it still fits, or with a new one.
  Nothing else renames a chat: chats opened from history or imported, Fusion
  leads and sidekicks, `/btw` branches, pipeline chats and run chats are not
  registered.
- **Who writes it.** The host, with the signed-in Nano account
  (`nano_chat_title_v1`, `contracts/nano-account-v1.ts`). It sends one
  non-streaming chat completion to
  `POST /api/desktop/v1/workspaces/{workspaceId}/gateway/v1/chat/completions`
  with `model` set to the cheapest open mode: `free`, then `fast`, then `auto`
  (never `smart`), `temperature` 0.2 and a small `max_tokens`. It runs on the
  account generation the call started under, through the same gateway call as
  the relay. The host builds the system prompt; the WebView sends reply text
  only (at most 8 replies; the host reads 1200 characters of each and 4000 in
  all, each reply within an equal share of what is left, so the newest reply
  is always read) and never a mode, a model or a prompt. Angle brackets in
  the text and in the current title become `‹` and `›`: no text closes a tag
  of the prompt. The answer is cleaned to one line of at most 80 characters
  (the first line with words once cleaned), without quotes, markdown,
  control or direction characters and without a final period. No stop-word list and no
  pattern decides what the title says.
- **No account, no call.** Signed out, expired, offline, in safe mode, without
  an open mode or with the gateway off, the host makes no Nano network call
  and the chat keeps its title. A refusal, a timeout (30 s) or credits that
  ran out leaves the title as it is and shows nothing; after two failed
  attempts the chat is left alone. Only account-state failures (credits, mode
  lock, plan, revoked device) reach the account status, like any other
  request; a slow or odd answer does not.
- **A name the person gave is final.** The WebView keeps
  `piui.chatAutoTitle.v1` in local storage (at most 200 chats):
  `{ auto: 'pending' | 'named' | 'refined', initialTitle, lastAutoTitle, attempts }`.
  A chat is ours only while its title equals the title it was created with or
  the last one written here; any other title (typed in the list, the header or
  the dialog, or set by a harness) ends the automation for that chat. Renaming
  and deleting forget the chat before any request. The title is applied
  through the same `renameSession` as a manual rename.
- **Privacy.** Reply text leaves the computer only for a signed-in account's
  own Nano server, like any Nano chat. The host logs no prompt, reply or
  title; `Debug` output of the request shows counts only.

## Consequences

- One short request per named chat (two at most) on the free mode when the
  plan has it; paid modes only when `free` is closed.
- A chat created before this change, or from history, keeps its title.
- The server contract is unchanged: the call uses the gateway route that the
  relay already uses.
