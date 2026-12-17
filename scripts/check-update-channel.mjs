// Read-only CI entry point. Absence of a candidate is handled by release.yml.
// Its only stdout is the safe channel operation for the current candidate.
import { readFileSync } from 'node:fs';
import { checkUpdateChannel } from './publish-update.mjs';

const next = JSON.parse(readFileSync('release/latest.json', 'utf8'));
const { channelAction } = checkUpdateChannel({
  repository: process.env.GITHUB_REPOSITORY,
  channel: process.env.UPDATER_CHANNEL,
  next,
});
console.log(channelAction);
