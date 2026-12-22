# ADR-103 — Calm sidebar list and update button

Status: accepted, 2026-12-22. Amends ADR-039 (automatic checks were opt-in).

## Context

The owner compared the sidebar with the ChatGPT desktop app and found ours
irritating: every row competed for attention with a chevron, a folder, a bold
project name, a status dot at the right edge and hidden buttons that still took
width, so most titles were cut. A newer version was announced only by a toast,
and only after the person had turned automatic checks on, so most people never
saw that an update existed.

## Decision

1. **List.** Projects and chats use 14px rows of 30px. A project name has
   regular weight; there is no chevron, the default folder (ADR-101) is
   drawn open while a project is expanded. Chat titles start on the same vertical as project names. Linked
   chats are indented without a tree line. The section heading is sentence case.
2. **Width goes to titles.** A chat's status dot sits in the indent left of its
   title. A project's options and board buttons are positioned over the row and
   shown on hover or focus (always on touch screens); New chat stays visible.
3. **Footer.** One row: the account, then the update button when there is one,
   then Settings as an icon button with a tooltip and an accessible name.
4. **Update button.** `SidebarUpdateButton` loads well after first paint, never
   in a remote browser, reads the host's app-update v1 status and appears only
   while a version is offered, an install runs or a restart is required. It
   keeps the About page's confirmation before installing (running chats stop),
   shows download progress as a ring and replaces the update toast.
5. **Rail.** The entries form three groups separated by space, and Runs and
   Automations no longer share a clock. Menus list icons with names; a menu of
   names alone has no empty icon column. The work location is one button in the
   footer's row: the separate cloud icon looked like the other half of the
   switch but opened a window, so that action moved into the switch's menu.
6. **Automatic checks are on by default.** With no saved preference the host
   checks well after start and once a day; a saved choice stands, an unreadable
   or unknown file still fails closed (off), safe mode never checks and a check
   never installs. The person turns checks off in Settings → About.

## Consequences

An installed release contacts the configured update feed without an opt-in;
builds without updater keys still make no request. Both sidebars, this
computer and Nano Cloud, share the footer through `SidebarFooter`.
