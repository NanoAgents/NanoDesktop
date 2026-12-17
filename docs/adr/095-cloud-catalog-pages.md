# ADR 095 · Profile catalog pages and visible rows

Status: accepted

## Negotiation

The existing skills and automation families continue to own their lists.
With `workcatalog@1` and `automation@1` the signed-in main window may use
`nano_cloud_schedules_v3`. Only that reader asks for
`GET cloud/catalog/schedules?catalog=3`. The optional HTTP field
`lastRunFailed` is a boolean for a known runtime outcome. The host projects a
missing value as null in IPC. It never derives a run outcome from whether
the schedule is enabled, delivery status, or an error message. A graph list
still requires `automation@2` in the same epoch (ADR 091). Older hosts and
servers keep the original v1/v2 commands, URLs and payloads.

## Navigation

Only an explicit user action calls `nano_cloud_open_catalog_v1`. It takes a
fence and a closed destination. The four destinations are `skills` under
`skills@1`, `tasks` and `schedule` under `automation@1`, and `graphs` under
`automation@2`. All require `workcatalog@1`. The existing isolated window
opens only after the authenticated server confirms the exact target,
workspace and profile, and the host revalidates the owner. No URL, row or
command text comes from the view. Opening a page does not approve a task
or change its schedule. The web editor checks its own permissions.

## Shared presentation

The desktop and web render `WorkLineV1` labels through the same Svelte
component. Only the localized title, detail, current state and previous
outcome can cross this boundary. Selection, revision identifiers, native
editors, confirmations and error details stay with each host. The web
retains its own labels and controls with an older or unavailable module.
