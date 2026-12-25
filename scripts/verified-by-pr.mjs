// Tells CI that a push to master has nothing new to check:
//
//   node scripts/verified-by-pr.mjs <commit>
//
// A merge of a branch that already contained master has the branch's own tree,
// and the pull request run has tested exactly that. Writes `skip=true|false` to
// $GITHUB_OUTPUT. Needs `gh` with read access to the repository and Actions.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Only master runs save the dependency caches, so these changes need one. */
const CACHE_INPUTS = /(^|\/)(Cargo\.toml|Cargo\.lock|pnpm-lock\.yaml|rust-toolchain\.toml)$|^\.github\/workflows\/ci\.yml$/;

/** Why this commit must be checked again, or undefined when the pull request run covers it. */
export function mustCheck(commit, api) {
  const [base, head, ...more] = api(`commits/${commit}`).parents.map((parent) => parent.sha);
  if (!head || more.length > 0) return 'not a merge of one branch';
  const merged = api(`compare/${base}...${head}`);
  if (merged.status !== 'ahead') return 'the branch did not contain master';
  const changed = api(`compare/${base}...${commit}`).files;
  // The API lists at most 300 files: past that, an input could be hidden.
  if (changed.length >= 300 || changed.some((file) => CACHE_INPUTS.test(file.filename))) return 'it changes what CI caches';
  const runs = api(`actions/workflows/ci.yml/runs?head_sha=${head}&event=pull_request&status=success&per_page=1`);
  if (runs.total_count === 0) return 'no green pull request run for the branch';
  return undefined;
}

function github(path) {
  const result = spawnSync('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/${path}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(result.stderr || 'gh api failed');
  return JSON.parse(result.stdout);
}

function main([commit]) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('Usage: node scripts/verified-by-pr.mjs <full commit id>');
  const reason = mustCheck(commit, github);
  console.log(reason ? `Checking: ${reason}.` : 'The pull request run already checked this tree.');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `skip=${reason === undefined}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
