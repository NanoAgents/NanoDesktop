# ADR-090. Confirm the recipients of a one-off company request

## Context

The same account can have a personal subscription, company-sponsored practice and a work budget. A work request must use the employer and processors shown to the employee. Moving between settings, local chats or accounts must never attach files or transfer a draft to someone else.

## Decision

The signed-in local account settings show this panel only if the server offers work text. Safe mode and the remote browser have no access. The two guarded host commands in `contracts/nano-work-text-v1.ts` use the existing account, selected workspace and current device.

`GET /api/desktop/v1/workspaces/{workspaceId}/work-text` supplies the payer, gateway, model provider, their regions, period and the employee's remaining credits and reserve. A shared budget has no personal limit. The personal balance includes all workspaces in the company and sponsored practice. Other limits can still prevent payment.

The user writes a single text, checks the recipients and payer, then confirms. Editing or refreshing clears approval. The app sends no local history, tools, attachments, practice or personal notes. The native client checks the offer and the active account again. The POST to `work-text/answer` carries only the opaque version, a new request ID and that text. The server checks the version, identity, route, budget and price before reserving credits. No alternate payer or model is selected.

If the local check finds different terms before POST, the host returns `null`. The employee can read the new terms and confirm the same draft. An error after POST is always treated as uncertain, even if the server later denies access.

The view holds the draft and reply in memory. A new view can wait for an earlier submission to finish but cannot retrieve its reply. An uncertain outcome or a reply discarded after leaving settings leaves only a warning for this account and workspace until acknowledged or the app closes. The client does not replay a POST after a failure, including a lost reply or expired session. The employee can review the current reserve and choose to start a new, separately chargeable request.

## Verification

Use the loopback account fixture in `cargo test --release --locked -p piui-nano work_text` and `e2e/nano-work-text.spec.ts` in the browser UI Lab. The synthetic flags `nano=signed-in&nanoBusiness=ready`, `workText=limit`, `workText=changed` and `nanoBusiness=uncertain` cover approval, exhausted credit, changed recipients and lost replies without provider calls.
