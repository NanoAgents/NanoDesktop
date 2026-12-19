# ADR 097 · Cloud pipelines in the main window

Status: accepted (0.3.35)

## Scope

Desktop edits, saves, starts, follows and stops the saved pipelines of the
current cloud location in the main window. It mounts the shared
`GraphEditor.svelte` and `GraphExecution.svelte` (ADR-089) over the typed
port in `contracts/nano-cloud-graphs-v1.ts`. The Nano server's existing graph
owner stores drafts, admits, schedules, executes and prices every run.
Desktop has no second engine, scheduler, admission check or price. A local
pipeline and a cloud draft never share an identifier, cache or draft, even
when their names match.

## Availability

The server declares `graphs@1` in the v2 cloud context. The host reports it
only as the intersection with the families it implements, and admits each of
the ten `nano_cloud_graphs_*_v1` commands behind the main-window guard only
when the admitted location carries that pair. Otherwise it answers
`feature-unavailable` before any request. A server that does not declare
the family gets no graph request. Its location looks as it did before:
schedules remain a read (ADR-091) and the separate cloud window remains the
way to its graph page. Safe mode, a signed-out account and a stale fence are
refused before any request. The remote viewer has none of these commands,
and the WebView client refuses in a remote bundle before invoking the host.
The cloud window still has no IPC.

Only a context that declares the family, with the host port present, gives
its cloud owner a pipelines owner. The sidebar shows "Cloud pipelines" and
the schedules dialog offers "Open cloud pipelines here" and, on a graph
schedule row, "Open this pipeline". Scheduling itself stays in the cloud
window.

Whether the location can run pipelines is the answer of
`graph-capabilities`, not discovery. `unavailable` (for example
`graph_worker_unconfigured` or a plan code) keeps editing and saving and
hides the start. The screen states that pipelines run on the Nano server, not
on this computer. When the context also declares `business`, it calls the
pipelines company work in the company workspace. Otherwise the label is a
neutral workspace.

## Drafts and versions

A save is compare-and-swap on the draft revision with the exact portable
document. `conflict` offers reload or keeping the edits as a new draft. An
unconfirmed save stays open, and Save sends the same change again. A start
names one saved draft revision. Unsaved edits block it ("Save your changes
first"), and a revision changed elsewhere answers `conflict`
(`draft_revision_changed`). Preflight checks a saved revision under kernel
protocol 2 only. Protocol 1 has no structured admission; the server still
decides at start.

The shared editor fits the whole graph beside a 260px side panel, so in a
narrow canvas the step cards become hard to read. While no step is selected,
that panel lists every step under "Select a step to edit it.": its name, its
executor as the card shows it, and where its result goes (the next step or
Result). Each line is a button that selects the step and focuses its Name
field; in a read-only editor that field is disabled and keeps no focus. The
canvas, its zoom and the saved layout are unchanged. At 800px or less the
panel, and the list with it, moves below the canvas without horizontal
scrolling.

Leaving the pipelines for another cloud route, or Mod+N, with unsaved edits
asks the person to save and continue, discard or keep editing. Showing this
computer keeps the edits in memory. A change of location, account generation
or family set closes them, and they are never carried into another profile.
Only the same account is told that this happened.

## Start, stop and a lost answer

A start is explicit only: the existing `RunInputsDialog` is both the input
form and the confirmation. The host fixes `contractVersion: 1` and
`usePinnedData: false`; the request carries no payer, workspace or execution
authority. The workspace comes from the admitted location.

Run and command identities are minted once per action and frozen with the
exact input. There is no automatic retry anywhere. "Send the same start
again" sends the identical request, which the server's receipts make
idempotent. When a start is unconfirmed, "Check the run" reads the run by its
identity, and the run list also settles it. "Forget this start…" needs a
confirmation that says the run continues in the cloud if it arrived. A
refused retry does not settle the first attempt. A pending start lives in
memory only; after a window reload the run list shows whether it was
accepted.

The only action on a running process is `cancel`, after confirmation. A
kernel protocol 2 run is stopped from the shared panel. A protocol 1 run, or
a snapshot the panel rejected, has Desktop's own "Stop run". An unconfirmed
stop keeps its `commandId`, and stopping again sends the same request. A
stop takes effect only when a read reports it. Completed steps stay in
history. Decisions, step retries, repeat, reconcile, pause and resume create
attempts or need the web panel's duplicate-effect warning, so they open in
the Nano Cloud window. Deleting a draft has a server route but no host
command.

## Status

While the pipelines are shown, the selected top-level run is read again
every 20 seconds as long as it may still run. A poll never marks the view
busy, so Stop stays available. A failed poll marks the view disconnected
until the next successful read. "Refresh run" reads it at once.

The main window lists the selected top-level run's own steps with their
status under "Steps of this run". A step that reports a result offers "View
result"; the result of exactly that step revision is read on request, never
polled or repeated, and shown as plain text. An answer about another run,
step or revision is refused. A refusal or a failed read shows its reason next
to the step, and only another click reads again. While the view is
disconnected, the result is hidden and the button is disabled. Another saved
version, another selected run or another owner clears these results, and a
late answer or failure for a version, run or owner no longer shown is
dropped. This is the host's
top-level result surface required by ADR-089; the shared panel keeps drawing
nested runs only, and the cloud window keeps its own top-level results.

## Usage and price

Only a fresh read of one top-level run carries `usage`. Lists, nested runs,
start and command receipts never do, and their absence means "not read",
never zero. Every surface reads it through one check, `readRunUsage` in
`shared/graph/cloudExecution.ts`, and draws it with one component,
`shared/graph/GraphRunUsage.svelte` (marked `data-graph-usage`): the shared
panel for protocol 2 runs and Desktop's own line for protocol 1 runs. The
check accepts only what the server sends:

- `unmetered`: attempts are not recorded in this space; `partial`: the records
  are incomplete, so no totals are shown. Neither carries a figure.
- `recorded` with zero attempts: the server always sends `0, 0, null, null,
  null, 0`, and the line says "No attempts yet.", never "0 credits".
- Otherwise attempts, input and output tokens (or "no data") and the count
  without a token report.
- If any attempt is unpriced, the server sends `confirmedCredits: null` and the
  line says "Cost not confirmed." with the number of unpriced attempts. An
  unknown price is never shown as 0. "confirmed credits: 0" appears only
  when every attempt is priced and the server confirmed zero. `-0` reads as 0.

Any other combination contradicts the counts: a sum next to an unpriced
attempt, no sum when every attempt is priced, tokens with no attempt that
reported them. The whole summary is then hidden rather than shown with a
figure dropped or invented; the run itself stays.

Credits may be fractional and are shown exactly as the server wrote them, up
to 15 significant digits, with the language's digit grouping. A negative or
non-finite amount, a non-zero value outside binary64's normal range that
would read as 0, or one longer than 15 significant digits (already rounded on
the way) cannot be shown exactly: the host omits the whole summary and the
WebView drops it. The case cost card (`caseCredits` in
`shared/work/caseFact.ts`) formats its decimal string with the same grouping
and keeps every digit and the stated scale. No money, provider or model is
shown.

The projection is stricter than the wire: the WebView decoder
(`nanoCloudGraphsWire.ts`) and the Rust host still pass a `recorded` summary
with every attempt priced and no sum, and the projection hides it. Aligning
them is a later change.

## Versions

The release adds the `graphs@1` family and its contract. The
`usage` member of `contracts/graph-execution-v1.ts` is additive. Kernel
protocols 1 and 2, the remote protocol and the shared panel's contract
version are unchanged. Which kernel protocol new runs use is the server's
decision.

## Accepted limits

- A pending start is not stored: the cloud storage policy keeps cloud
  values out of local storage. A reload leaves only the run list.
- Closing the window or the application with unsaved edits is not
  intercepted, as before.
- The company label depends on `business` being declared. A member
  without business access sees the neutral label.
- Run inputs keep the existing client limits (32 KB per field, 128 KB in
  total, 20 fields). A server with other limits refuses the start.

## Verification

`contracts/fixtures/unified-shell/nano-cloud-graphs-v1.json` (synthetic) is
read by the Rust host tests inline in `crates/piui-nano/src/graphs/mod.rs`
and by `apps/desktop/src/host-api/nanoCloudClient.test.ts`. The gate's
admission and fences are tested inline in
`crates/piui-nano/src/cloud/graph_gate.rs`. The owner's fences, the
retry identity, the guard before leaving and the top-level step result read
are covered in
`apps/desktop/src/app/cloud/cloudCatalog.test.ts`, the usage rules in
`apps/desktop/src/shared/graph/cloudExecution.test.ts` and
`packages/nano-ui/tests/graph-execution.spec.ts`, and the case credits in
`apps/desktop/src/shared/work/caseFact.test.ts`. The editor's step list has
no test of its own and needs a UI Lab check at 1280×900 and at 800px or
less, with the keyboard. The UI Lab exercises a
synthetic owner with `?lab=demo&nano=signed-in&cloudGraphs=ready`, `v1`,
`empty` or `unavailable`; without the parameter the family is not declared.
This evidence is synthetic. A release also needs a live run against a server
that declares `graphs@1`, reported separately.
