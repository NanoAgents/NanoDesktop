# ADR-085. Optional company usage and personal practice

## Context

An employee may use personal subscriptions on a workstation. A company can separately sponsor a private text conversation. A usage report must never make a personal receipt billable, copy a local chat or turn a company chat into a personal one.

## Decision

The signed-in account settings in the local main window use five versioned host commands in `contracts/nano-business-v1.ts`. They use the existing account's device, workspace, issuer and credentials. Safe mode, the remote web client, plugin windows and the cloud browser cannot start these commands. No relay whitelist is extended. Losing the signed-in account or its workspace invalidates in-flight reads and local collection. Opening settings reads available options. Both panels stay hidden when no options are returned. A user must act before any write.

### Subscription counters

Each supported source requires an explicit opt-in for the active workspace and device. Connecting exposes the employee number, source and connection time. Native usage is read only as new local turns run. No scans of saved conversations, provider files, prompts or credentials occur. Nano model calls, imported history and automated pipelines are excluded from this path. The count reflects available native receipts for a harness. It is indicative and cannot prove that a provider charged a particular subscription.

A process-local map stores hashed receipt identities and token deltas. Repeated events replace their earlier value. A cumulative session needs a baseline before any increase can be counted. A missing total is unknown. A process restart discards unshared readings. The next explicit start can use the last published token count as its starting point.

A publication sends the reviewed absolute number or the unavailable status and an observation time to the configured workspace. Refresh, account switch and shutdown never publish. The host revalidates source version, readout and active consent before sending. Withdrawal stops local collection first. Failed requests leave consent unconfirmed until checked again. The company must enable each source on the server. These readings do not alter credits or reserves.

### Company-funded practice

A server offer identifies the payer, processors, employee number, reporting period, pooled funding rule, confirmed credits and reserve. The server validates the offer again when admitting the request. Changing terms requires a new review. Without a verified route, eligible client version, funding and active membership, there is no company-funded practice.

Opening personal practice uses a dedicated IndexedDB journal scoped to issuer, device, workspace and member. History, saved draft and notes use separate AES-GCM records and a non-exportable local key. These records are excluded from work history, sync, search and exports. This isolates accidental sharing between spaces. It does not protect against a compromised device, a privileged administrator or malicious code executing in the app origin.

Only the explicit send action shares the visible conversation and current draft with the listed processors. Notes never enter the request. Before sending, the local journal records a pending operation ID and terms version. Leaving Settings does not drop an answer while the app remains open. An uncertain outcome keeps the draft and requires a deliberate decision before another attempt. A manual retry under the same terms keeps the ID. The server refuses duplicate admissions and cannot restore lost text. Abandoning this attempt allows a new, chargeable request. Local deletion removes this journal and key. It cannot retract data already processed by the gateway.

## Verification

Run `cargo test --release --locked -p piui-desktop --lib business` to exercise receipt replacement, cumulative baselines, unknown and oversized values, and request/preview isolation. Use synthetic data to verify opt-in, withdrawal, manual publication, local storage separation and uncertain requests. Do not enable a real organization or contact a paid model for regression checks.

In UI Lab, open Settings → Account with `?nano=signed-in&nanoBusiness=ready`. The browser fixture supplies three synthetic local sources, a simulated payer and a fixed response. With `nanoBusiness=uncertain`, each newly admitted request loses its response. A retry with the same ID is refused and keeps one receipt for that attempt. The default lab profile hides both panels. Browser-lab journals use browser-local storage, so use synthetic text and clear it after the run.
