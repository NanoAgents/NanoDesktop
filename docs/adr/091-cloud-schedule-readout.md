# ADR 091 · Reading cloud graph schedules

Status: accepted

## Scope

The cloud calendar lists ordinary profile jobs and scheduled runs of saved
graphs. A graph rule has its own identity, a graph draft ID and a fixed
revision. Matching titles or IDs across sources never imply a common owner.
A local calendar or paired desktop cannot acquire a server schedule by import.

## Capability and protocol

The server offers `automation@2` alongside `automation@1` when the current
profile can read graph schedules. The main window chooses
`nano_cloud_schedules_v2` only for that combination. The native client uses
the same account, device, workspace, profile, request fence and single
`GET cloud/catalog/schedules` as the v1 list. It validates the owner again
before delivery. Older combinations keep the runtime job list through v1.

The optional HTTP field `graphSchedules` is separate from `schedules`.
The host only serializes the fields in `contracts/nano-cloud-schedules-v2.ts`.
Each graph row has source `graph`, nonempty canonical schedule and graph IDs,
a positive revision, and either a one-time or interval cadence. Only the
interval kind has a positive interval in minutes. A missing or invalid graph
list means unavailable. An empty array confirms that no rules are visible.
The legacy job response remains usable in both cases.

## Display and authority

The calendar labels both sources and converts UTC instants to the local
date, time and zone. The details disclose the two identifiers and the
original scheduling zone when supplied. No input values, prompts, outcomes,
credentials or destinations are part of this projection. The UI only reads
and filters. Scheduling, permission checks and execution remain on the
server. Closing a calendar or disconnecting a workstation does not cancel a
server rule.

Since 0.3.35, when the location also declares `graphs@1` (ADR 097), the
dialog can open cloud pipelines in the main window, and a graph row can open
its pipeline there. This is navigation only: the schedule stays read-only.
