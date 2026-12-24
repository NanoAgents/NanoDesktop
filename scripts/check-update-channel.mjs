// Read-only CI entry point: node scripts/check-update-channel.mjs [feed file name]
// Absence of a candidate is handled by release.yml.
// Its only stdout is the safe channel operation for the current candidate.
import { readFileSync } from 'node:fs';
import { checkUpdateChannel } from './publish-update.mjs';

const file = process.argv[2] ?? 'latest.json';
const next = JSON.parse(readFileSync(`release/${file}`, 'utf8'));
const { channelAction } = checkUpdateChannel({
  repository: process.env.GITHUB_REPOSITORY,
  channel: process.env.UPDATER_CHANNEL,
  next,
  file,
});
console.log(channelAction);
