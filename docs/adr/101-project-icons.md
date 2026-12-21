# ADR 101 · Project color and icon

Status: accepted. Extends ADR-064.

## Decision

A project wears an icon on a colored badge: eight colors (black, red, orange,
yellow, green, blue, purple, pink) and 29 Lucide icons, chosen in the project
settings dialog (name, color, icon, search). The badge replaces the grey folder
in the sidebar and the harness mark on the tabs of that project's chats, so
chats of different projects differ at a glance. Personal chats and chats of an
unknown project keep the harness mark. An open chat names its harness in its
header.

The choice is a mark of the existing local store (`piui.marks.v1`):
`{ "kind": "icon", "icon": "terminal", "color": "red" }`. It stays on this
device, reaches no harness or host, and the project name still goes through
`renameProject`. Emoji and shape marks keep working; the project menu no longer
offers them, and a chosen color or icon replaces one.

Simple mode (ADR-098) hides the chat mark entry points only; the project settings
stay in the project menu, because the badge is how projects are told apart.

Defaults: when the catalog is known, every project without a mark gets a folder
in the color the fewest projects use, in registry order, once and written down,
so a color does not move when another project is added or removed. Personal
chats get none.

## Compatibility

An entry a build does not know (an icon or color added later) is kept apart and
written back untouched, as before. No storage version changes. The search words
of each icon, English and Russian, are data in `projectIcons.ts`, not interface
text.

## Checks

`projectIcons.test.ts`, `projectMarks.test.ts`, `markTokens.test.ts`,
`e2e/project-icons.spec.ts`.
