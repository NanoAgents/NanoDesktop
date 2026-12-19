# ADR-085. Optional company usage and personal practice

## Context

An employee may use personal subscriptions on a workstation. A company can separately sponsor a private text conversation. A usage report must never make a personal receipt billable, copy a local chat or turn a company chat into a personal one.

## Decision

The signed-in account settings in the local main window use seven versioned host commands in `contracts/nano-business-v1.ts` (protocol 3; protocol 2 added the Codex usage window, protocol 3 binds every scope to the host's custody stamp, and command names are unchanged). They use the existing account's device, workspace, issuer and credentials. Safe mode, the remote web client, plugin windows and the cloud browser cannot start these commands. No relay whitelist is extended. Losing the signed-in account or its workspace invalidates in-flight reads and local collection. Opening settings reads available options. Both panels stay hidden when no options are returned. A user must act before any write.

Protocol 3 binds each request to the account custody it was read under. The local account status carries `businessProtocol: 3` and an opaque `businessCustodyStamp` only while signed in with a selected workspace and device. The host replaces the stamp whenever the generation, workspace, device, role or profile changes, including A -> B -> A. Every scope repeats the stamp from the same status. A scope without the current stamp is refused with `sign-in-required` before local effects, a token or a request. The settings call these commands, and the work-text commands that share the scope, only when `businessProtocol` equals their own protocol, so a host of another version gets no business command. Remote access receives neither field.

### Subscription counters

Each supported source requires an explicit opt-in for the active workspace and device. Connecting exposes the employee number, source and connection time. Native token usage is read only as new local turns run; the Codex usage window below is the one manual exception. No scans of saved conversations, provider files, prompts or credentials occur. Nano model calls, imported history and automated pipelines are excluded from this path. The count reflects available native receipts for a harness. It is indicative and cannot prove that a provider charged a particular subscription.

A process-local map stores hashed receipt identities and token deltas. Repeated events replace their earlier value. A cumulative session needs a baseline before any increase can be counted. A missing total is unknown. A process restart discards unshared readings. The next explicit start can use the last published token count as its starting point.

A publication sends the reviewed absolute number or the unavailable status and an observation time to the configured workspace. Refresh, account switch and shutdown never publish. The host revalidates source version, readout and active consent before sending. Withdrawal stops local collection first. Failed requests leave consent unconfirmed until checked again. The company must enable each source on the server. These readings do not alter credits or reserves.

### Codex usage window

`codex-window` is a separate source with its own consent. It reports the share of the current main Codex usage window used by the whole Codex account, on every device and app signed in to it. It is never a token counter and never starts one.

The server lists it only when the list request carries `?include=codex-window`. The list rejects unknown sources and fields, so an older client that does not send the parameter keeps reading and withdrawing its own sources. The client version header is not used to shape the answer. Without that row the client behaves as before.

`nano_business_codex_window_v1` runs only on the person's press, after consent for the current version. The host does not start Codex, open a chat or try chats in turn. It picks a running personal Codex chat in this app whose bridge is up and that is not on the Nano source or a Nano model. Coordinated, pooled and pipeline runs and Fusion sidekicks are never a source: a pooled app-server delivers thread-less sign-in notifications to no chat, so a Codex sign-in change could not be detected there. The host excludes them when choosing and again before sharing, and the Codex bridge of a coordinated run refuses both account methods; the pooled transport and other clients' protocol are unchanged. Ordinary chats share the person's own native home, so they give the same account answer. A chat on the app-owned profile of a transferred session may be signed in differently. When both kinds are open, the read reports `several-accounts`. When no such chat is open, it reports `no-running-codex`. A failed read never falls back to another chat.

The bridge calls the official app-server methods (https://developers.openai.com/codex/app-server/), verified against the generated schema of Codex 0.177.3:

1. `account/read` with `refreshToken: false`. Only a `chatgpt` sign-in proceeds.
2. `account/rateLimits/read` with `excludeResetCreditDetails: true`, without `threadId` and without experiment flags.
3. `account/read` again. A different user id, e-mail, plan or ChatGPT workspace, or a native `account/updated` or `account/login/completed` during the read, discards the result.

`userId` is optional in that schema and `email` may be null, so the bridge compares all four fields. A sign-in with neither a user id nor an e-mail cannot be told apart from another person on the same plan and gives no reading (`not-read`). A field of the wrong type is `unsupported-version`. The bridge keeps no raw value: it holds a digest of the fields under a random per-process key, in memory, for the last reading only.

The reading is the `primary` window of the `codex` bucket in `rateLimitsByLimitId`, or of `rateLimits` when that bucket names itself `codex`. If both are present and differ, there is no reading. Other limit groups, the secondary window, reserves, reset credits, spend controls and `ordinaryUsageAllowed` are ignored. `usedPercent` is an integer from 0 to 100 and is not rounded. `resetsAt` becomes the reset time; it is optional in the schema, so an absent and a null value both mean unknown. A `codex` view with a wrong type, a percent outside 0 to 100 or a reset that is not a positive time is `unsupported-version`, also when the other view is well-formed; nothing is clamped or picked. The schema itself sets no range for these integers: the range is this contract's reading of a percent and a time. The host never derives money, token amounts or when access returns. Usage notifications stay silent, and e-mail, plan and ids never leave the bridge.

Codex does not announce every sign-in change. When the host asks the bridge for its count of sign-in changes before a share, and the reading handed out last is still current, the bridge calls `account/read` once more and compares the digest. A different, unreadable or signed-out account advances the count, so the share is refused. This happens only on the person's share; without a current reading the bridge makes no native call.

The host keeps only the last reading, in memory, under a single-use id. Each reading records:

- the consent version and the signed-in account boundary;
- the chat instance and its count of native sign-in changes;
- the observation time, exactly as shown. It is the `serverUtc` of the consent row the host fetched for this read, with the server's digits kept, sub-second ones included, so a device clock that runs ahead or behind cannot place it in the server's future or before `sinceUtc`. The host only writes the UTC designator as `T…Z`: `z`, `+00:00` and a lowercase `t` are normalized, while `-00:00`, other offsets, a space separator and a time without an offset are refused. A reset at or before that time, or at or before the device clock, reports `outdated`.

A share request must repeat every shown field. The host consumes the reading before it checks anything else. It refuses the reading, and the person must read again, in any of these cases:

- a newer read;
- a consent change or withdrawal;
- a Nano sign-out, account switch or workspace switch;
- a closed or restarted chat;
- a Codex sign-in change;
- a mismatch with the shown values;
- the reported reset time has passed.

The share then reads the Nano list again and sends exactly these fields:

```
{version, observedAtUtc, status: "available", unit: "percent", used, remaining: 100 - used, expiresAtUtc}
```

There is no background read, retry or automatic share. In this source, an unavailable reading is shown and never sent. While the settings card stays open, a shown reading whose reset passes turns into `outdated` and cannot be shared, and a last shared value whose reset has passed says the limit renewed rather than renews; this local re-render fetches nothing. The remote web client and safe mode cannot reach either command. Local token counters are independent of this source.

### Company-funded practice

A server offer identifies the payer, processors, employee number, reporting period, pooled funding rule, confirmed credits and reserve. The server validates the offer again when admitting the request. Changing terms requires a new review. Without a verified route, eligible client version, funding and active membership, there is no company-funded practice.

Opening personal practice uses a dedicated IndexedDB journal scoped to issuer, device, workspace and member. History, saved draft and notes use separate AES-GCM records and a non-exportable local key. These records are excluded from work history, sync, search and exports. This isolates accidental sharing between spaces. It does not protect against a compromised device, a privileged administrator or malicious code executing in the app origin.

Only the explicit send action shares the visible conversation and current draft with the listed processors. Notes never enter the request. Before sending, the local journal records a pending operation ID and terms version. Leaving Settings does not drop an answer while the app remains open. An uncertain outcome keeps the draft and requires a deliberate decision before another attempt. A manual retry under the same terms keeps the ID. The server refuses duplicate admissions and cannot restore lost text. Abandoning this attempt allows a new, chargeable request. Local deletion removes this journal and key. It cannot retract data already processed by the gateway.

## Verification

Run `cargo test --release --locked -p piui-desktop --lib business` to exercise receipt replacement, cumulative baselines, unknown and oversized values, and request/preview isolation. Use synthetic data to verify opt-in, withdrawal, manual publication, local storage separation and uncertain requests. Do not enable a real organization or contact a paid model for regression checks. `account/tests.rs` and `nanoAccountClient.test.ts` prove that a protocol 2 scope is refused before any request and that a host without `businessProtocol: 3` gets no business command; `remote_tests.rs` proves that neither field reaches a remote viewer.

In UI Lab, open Settings → Account with `?nano=signed-in&nanoBusiness=ready`. The browser fixture supplies three synthetic local sources, a simulated payer and a fixed response. With `nanoBusiness=uncertain`, each newly admitted request loses its response. A retry with the same ID is refused and keeps one receipt for that attempt. The default lab profile hides both panels. Adding `&codexWindow=ready`, `zero` or `unavailable` adds the synthetic Codex usage window: a reading of 37 % with a reset time, 0 % with no reset time, or no open Codex chat. Browser-lab journals use browser-local storage, so use synthetic text and clear it after the run.
