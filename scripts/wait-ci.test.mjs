import test from 'node:test';
import assert from 'node:assert/strict';
import { ciState } from './wait-ci.mjs';

const commit = 'a'.repeat(40);
const run = (status, conclusion = '', extra = {}) => ({ headSha: commit, event: 'push', status, conclusion, ...extra });

test('only a green run of the released commit opens the gate', () => {
  assert.equal(ciState([run('completed', 'success')], commit), 'passed');
  assert.equal(ciState([run('completed', 'failure'), run('completed', 'success', { event: 'workflow_dispatch' })], commit), 'passed');
  assert.equal(ciState([run('completed', 'success', { headSha: 'b'.repeat(40) })], commit), 'missing');
  assert.equal(ciState([run('completed', 'success', { event: 'pull_request' })], commit), 'missing');
});

test('an unfinished run is waited for and a failed or cancelled one stops the release', () => {
  assert.equal(ciState([run('queued')], commit), 'waiting');
  assert.equal(ciState([run('completed', 'failure'), run('in_progress')], commit), 'waiting');
  assert.equal(ciState([run('completed', 'failure')], commit), 'failed');
  assert.equal(ciState([run('completed', 'cancelled')], commit), 'failed');
  assert.equal(ciState([], commit), 'missing');
});
