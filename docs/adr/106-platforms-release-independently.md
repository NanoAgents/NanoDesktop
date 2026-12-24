# ADR-106 — Platforms release independently

Status: accepted, 2026-12-24. Amends ADR-039 (one update feed for every platform).

## Context

`latest.json` holds one version for every platform, so it could change only when
Windows, Linux and macOS were all built. GitHub's macOS runners are unreliable:
0.3.26, 0.3.43 and 0.3.46 were not published because no Apple Silicon runner was
free within 15 minutes, and the whole release was started again.

## Decision

1. The `updater` release also carries `latest-windows.json`, `latest-linux.json`
   and `latest-macos.json`. A build asks for its own feed first and for
   `latest.json` when that one does not answer.
2. Windows and Linux are published once both are built and CI is green on the
   tagged commit. macOS joins the same release when its package is ready.
3. `latest.json` still changes only with every platform it serves, for the
   versions up to 0.3.46 that read nothing else.
4. A feed is never replaced by one of an older version.

## Consequences

Copies up to 0.3.46 are offered an update only after macOS is ready, as before.
A release without a macOS package leaves its macOS users on the previous one.
Signatures, the updater key and the confirmation before installing do not change.
