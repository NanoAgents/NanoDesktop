# Nano Desktop operator API

You act with the person's own authority over the application. Never print the
token. Do only what the person asked for.

## Transport

Connect to `127.0.0.1:<port>` from the connection file. Send the token and LF,
then one JSON request and LF, then read one JSON line. One request per
connection.

Request: `{"protocol":3,"method":"<method>","params":{…}}`
Reply: `{"protocol":3,"ok":true,"result":…}` or `{"protocol":3,"ok":false,"error":{"code":…}}`

On a lost connection, read the current state before repeating a change.
`help` `{}` returns this guide.

## Projects

- `workspace` `{"type":"catalog"}`: projects (`workspaceId`), trust, installed harnesses, chats.
- `addProject` `{"path":"/absolute/folder"}`: registers the folder as restricted.
- `setProjectTrust` `{"projectId":"…","trustState":"trusted"}`: only after the person explicitly trusts that folder.
- `models` `{"workspaceId":"…","harness":"codex"}`: real model ids and reasoning levels. Harnesses: `claude-code`, `codex`, `pi`, `nano`, `prime-agent`, `hermes`, `acp:<id>`.

## Team

`teammates`, params by `type`:

- `{"type":"list","workspaceId":w}`
- `{"type":"save","workspaceId":w,"teammate":T}`
- `{"type":"setEnabled","workspaceId":w,"teammateId":id,"enabled":true}`
- `{"type":"delete","workspaceId":w,"teammateId":id,"expectedRevision":n}`

`T` (add `id` and `expectedRevision` to replace an existing teammate):

```json
{
  "handle": "writer",
  "name": "Writer",
  "color": "blue",
  "avatar": "W",
  "role": "What to hand to this teammate",
  "body": {"type": "simple", "agent": {"harness": "claude-code", "model": "<from models>", "permissionMode": "read-only", "instructions": "…"}},
  "cardInput": {"type": "auto"},
  "board": {"read": true, "comment": true, "create": true, "move": true, "claim": true, "assign": false},
  "maxConcurrentRuns": 1,
  "wake": {"onAssign": "ask", "onMention": true},
  "enabled": true
}
```

- `handle`: `^[a-z0-9][a-z0-9-]{1,31}$`.
- `body` may instead be `{"type":"pipeline","launchCommandId":"…"}` for a saved pipeline.
- Optional in `agent`: `modelProvider`, `reasoning`, `serviceTier` (`standard`|`fast`), `networkAccess`.
- `permissionMode`: `native`, `read-only`, `workspace-write`, `full-access`. Use what the harness supports and the person allowed.
- `wake.onAssign`: `ask`, `always`, `never`. `always` starts paid runs by itself.

## Board

`board`, params by `type`; every one takes `workspaceId`:

- `get`: cards, settings, revision.
- `setEnabled` `{enabled}`: turn the board on before anything else.
- `updateSettings` `{expectedRevision, settings:{agentMode:"auto"|"proposal", chatAgentPermissions:{read,comment,create,move,claim,assign}, maxConcurrentRuns, piBoardTool}}`
- `createCard` `{card:{title, description?, priority?, labels?, blockedBy?, parentId?}, status?}`
- `updateCard` `{cardId, expectedRevision, patch}`
- `moveCard` `{cardId, to, order?}`
- `comment` `{cardId, body}`
- `assign` `{cardId, teammateId|null, start:"later"|"ask"|"now"}`
- `startRun` `{cardId}`
- `deleteCard` `{cardId, expectedRevision}`
- `returnWork` `{cardId}`: send a cycle whose review rejected the results back to its workers
- `undo` `{cardId, activityId}`, `releaseClaim` `{cardId}`
- `resolveProposal` `{proposalId, accept}`, `resolvePendingStart` `{pendingStartId, accept}`: the person's decisions; use only when they told you.

Statuses: `backlog`, `todo`, `inProgress`, `inReview`, `blocked`, `done`, `cancelled`.
Priorities: `urgent`, `high`, `normal`, `low`.

## Automations

Protocol 2 or 3: `listSchedules`, `saveSchedule`, `setScheduleEnabled`, `deleteSchedule`.
`saveSchedule` `{workspaceId, expectedRevision?, value:{id, name, launchCommandId, trigger, missedRunPolicy:"skip"|"coalesce", overlapPolicy:"skip"|"allow", boardTarget?:{teammateId, teammateRevision, workers?:[{teammateId, teammateRevision}], maxChildren?, maxRework?}}}`.
`trigger`: `{"type":"once","at","timeZone"}`, `{"type":"interval","every","unit":"minutes"|"hours","anchorAt","timeZone"}` or `{"type":"calendar","time":"HH:MM","days":[1-7],"startsAt","timeZone"}`.
A saved schedule is off; enabling it is a separate call. A `boardTarget` needs that teammate's `launchCommandId` and `overlapPolicy:"skip"`.

## Pipelines and runs

`catalog`, `getProfile`, `getTeam`, `getPipeline`, `getLaunchCommand`, `saveGraph`,
`startRun`, `listRuns`, `getRun`, `waitRun`, `usage`, `controlFlow`, `cancelRun`,
`cancelTask`. Parameters are the desktop's own contracts; `getRun` after
`startRun` and report a run as done only from its state and results.
