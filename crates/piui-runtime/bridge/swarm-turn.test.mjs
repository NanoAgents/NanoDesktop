import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./swarm-turn.mjs', import.meta.url));

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'nano-turn-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const log = join(root, 'log');
  appendFileSync(log, '');
  const name = `nano-turn-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const run = (args, env = {}) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, NANO_TURN_NAME: name, LOG: log, ...env } });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const ended = new Promise(resolve => child.on('close', code => resolve({ code, output })));
    return { child, ended };
  };
  return { log: () => readFileSync(log, 'utf8'), run };
}

const work = ms => [`node -e "const f=require('fs');f.appendFileSync(process.env.LOG,'<');setTimeout(()=>f.appendFileSync(process.env.LOG,'>'),${ms})"`];
const until = async (check) => {
  for (let tries = 0; !check(); tries++) {
    assert.ok(tries < 400, 'nothing happened');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};

test('heavy commands run one after another and keep their exit codes', async t => {
  const { log, run } = setup(t);
  const ends = await Promise.all([...Array(4)].map(() => run(work(150)).ended));
  assert.deepEqual(ends.map(end => end.code), [0, 0, 0, 0]);
  assert.equal(log(), '<><><><>');
  const failed = await run(['node', '-e', 'console.log(process.argv[1]);process.exit(3)', 'two words']).ended;
  assert.equal(failed.code, 3);
  assert.match(failed.output, /two words/);
});

test('an agent that waited long enough goes on without its command', async t => {
  const { log, run } = setup(t);
  const holder = run(work(4000));
  await until(() => log() === '<');
  const second = await run(work(0), { NANO_TURN_WAIT_MS: '1' }).ended;
  assert.equal(second.code, 75);
  assert.match(second.output, /^BUSY/);
  await holder.ended;
  assert.equal(log(), '<>');
});

test('a command over its time is stopped, and a killed holder frees the turn', async t => {
  const { log, run } = setup(t);
  const slow = await run(work(60_000), { NANO_TURN_RUN_MS: '1500' }).ended;
  assert.notEqual(slow.code, 0);
  assert.match(slow.output, /STOPPED/);
  assert.equal(log(), '<');
  const killed = run(work(800));
  await until(() => log() === '<<');
  killed.child.kill('SIGKILL');
  await killed.ended;
  assert.equal((await run(work(0)).ended).code, 0);
});
