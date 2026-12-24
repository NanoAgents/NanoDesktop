# ADR-105: updating a harness from its picker row

Status: accepted, 2026-12-24.

A harness lists its own models, so a new model appears only after its CLI is updated.

- The harness picker shows Update on a row whose installed CLI has a newer published release.
- Offered only for copies the host can name: a global npm package the app launches from (Claude Code, Codex, Pi, OpenCode) and Claude Code's native install. The bundled Nano engine, pnpm and bun installs and other copies are not offered.
- `harness_update_v1` (`contracts/harness-update-v1.ts`) takes a harness name only. The host runs `npm view`, `npm install -g --prefix <that prefix> <package>@latest` or `claude update`, without a shell, in its own process tree.
- The release is looked up when the picker is first opened, then reused for an hour. Safe mode and remote viewers cannot use it.
