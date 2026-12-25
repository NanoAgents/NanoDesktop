# ADR-107 — Operator API: board, team and a switch in Settings

Status: accepted, 2026-12-25. Extends the operator API (docs/AGENT_API.md).

## Context

A person asked their agent to set up the project team and the Kanban board. The
operator API created projects, profiles, pipelines and schedules, but had no
board or teammate methods, and on Linux it could only be enabled by quitting the
app and starting it from a shell with a self-made token.

## Decision

1. Protocol 3 adds `board`, `teammates` and `help`. `board` and `teammates` take
   the same commands as `board_command_v1` and `teammates_command_v1` and call
   those functions, so safe mode, project and revision checks are the desktop's.
   `help` returns a short guide an agent can read without the repository.
2. Settings has a switch, off by default, that starts the same listener inside
   the running app: a random loopback port and a 256-bit token in
   `<app data>/operator-api/connection.json` (mode 0600 in a 0700 directory on
   Unix; the user profile's access list on Windows). The choice survives
   restarts. Turning it off closes the port, removes the file and refuses
   requests on connections already open.
3. The switch is refused in safe mode and while the host was started with
   `PIUI_AGENT_API_*`. It is not part of the remote-access allowlist. The WebView
   gets the file's path, never the token; the person copies instructions that
   name the file.

## Consequences

While the switch is on, any program of the same user that can read the file has
the person's authority, including agents with access to their files. That is
what the switch says. The token is still removed from the environment of every
managed agent.

An operator's board changes are recorded as the person's, as any command of the
desktop is.
