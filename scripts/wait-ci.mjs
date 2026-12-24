// Holds a release until CI has passed on the exact commit being released:
//
//   node scripts/wait-ci.mjs <commit>
//
// The Release workflow builds the packages meanwhile, so the checks run once
// (in ci.yml) and never twice in a row. Needs `gh` with read access to Actions.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const POLL_MS = 15_000;
/** A run appears a few seconds after the push; without one, nothing will come. */
const APPEAR_MS = 3 * 60_000;
const DEADLINE_MS = 60 * 60_000;

/**
 * 'passed' | 'waiting' | 'failed' | 'missing' for the runs of one commit.
 * Pull request runs do not count: they test a merge result, not this commit.
 */
export function ciState(runs, commit) {
  const own = runs.filter((run) => run.headSha === commit && ['push', 'workflow_dispatch'].includes(run.event));
  if (own.some((run) => run.status === 'completed' && run.conclusion === 'success')) return 'passed';
  if (own.some((run) => run.status !== 'completed')) return 'waiting';
  return own.length > 0 ? 'failed' : 'missing';
}

function listRuns(commit) {
  const result = spawnSync(
    'gh',
    ['run', 'list', '--workflow', 'ci.yml', '--commit', commit, '--limit', '50', '--json', 'headSha,event,status,conclusion,url'],
    { encoding: 'utf8' },
  );
  if (result.error || result.status !== 0) return undefined;
  return JSON.parse(result.stdout);
}

async function main([commit]) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('Usage: node scripts/wait-ci.mjs <full commit id>');
  const started = Date.now();
  let last = '';
  for (;;) {
    const elapsed = Date.now() - started;
    const runs = listRuns(commit);
    // An unreadable answer is retried until the deadline, never taken as a pass.
    const state = runs === undefined ? 'unreadable' : ciState(runs, commit);
    if (state !== last) console.log(`CI on ${commit}: ${state} ${(runs ?? []).map((run) => run.url).join(' ')}`);
    last = state;
    if (state === 'passed') return;
    if (state === 'failed') throw new Error('CI failed on this commit. Rerun it, then rerun the failed jobs of this release.');
    if (state === 'missing' && elapsed > APPEAR_MS) {
      throw new Error('No CI run for this commit. Start one with `gh workflow run ci.yml --ref <tag>`, then rerun the failed jobs of this release.');
    }
    if (elapsed > DEADLINE_MS) throw new Error('CI did not finish in time.');
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
