# ADR-087. Agent choice and work lists in cloud conversations

## Context

Web and Desktop can display work from the same cloud profile. A local team,
a device schedule and a cloud schedule have different owners and controls.
The UI needs common search and keyboard behaviour while keeping permissions
and mutations with the application responsible for the work.

## Decision

The v1 contract in `contracts/nano-cloud-catalog-v1.ts` defines projections
of active agents, skills allowed for an agent, personal tasks and schedules.
Each family needs explicit server and host support under the current account,
workspace and profile. The client discards replies when the owner changes.
Older servers keep the existing conversation path.

The first message for an additional agent carries its positive id through a
dedicated command, including when it has attachments. A named conversation
continues on its existing server session. The main agent keeps the ordinary
send path. An uncertain retry retains the original target and operation id.
Changing the agent with files in the tray or an outstanding send is blocked.

A first draft for an additional agent lives in memory, scoped to that agent
and profile. Named and main drafts keep the established storage rules.
Temporary drafts are cleared when temporary mode ends. Adding a skill
inserts a slash command into the editor for review. The user sends it.

The common component described in `contracts/work-catalog-v1.ts` filters
host-rendered rows and moves keyboard focus between eligible choices.
It owns no account, credential or dispatch logic. Web keeps its original
controls if the component is absent. Desktop lists cloud tasks and schedules
for inspection. Editing and execution remain with their existing owners.
