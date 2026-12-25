import assert from 'node:assert/strict';
import test from 'node:test';
import { mustCheck } from './verified-by-pr.mjs';

const commit = 'c'.repeat(40);

/** A repository where the merged branch contained master and its PR run passed. */
function api({ parents = ['base', 'head'], status = 'ahead', files = ['apps/desktop/src/main.ts'], runs = 1 } = {}) {
  return (path) => {
    if (path === `commits/${commit}`) return { parents: parents.map((sha) => ({ sha })) };
    if (path === 'compare/base...head') return { status };
    if (path === `compare/base...${commit}`) return { files: files.map((filename) => ({ filename })) };
    assert.match(path, /actions\/workflows\/ci\.yml\/runs\?head_sha=head&event=pull_request&status=success/);
    return { total_count: runs };
  };
}

test('a merge the pull request already tested needs no second run', () => {
  assert.equal(mustCheck(commit, api()), undefined);
});

test('anything the pull request run did not cover is checked on master', () => {
  assert.ok(mustCheck(commit, api({ parents: ['base'] })));
  assert.ok(mustCheck(commit, api({ status: 'diverged' })));
  assert.ok(mustCheck(commit, api({ runs: 0 })));
});

test('a change of cache inputs runs on master so the caches are saved', () => {
  for (const file of ['Cargo.lock', 'crates/piui-nano/Cargo.toml', 'pnpm-lock.yaml', '.github/workflows/ci.yml']) {
    assert.ok(mustCheck(commit, api({ files: [file] })), file);
  }
});
