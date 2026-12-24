import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Match the host's concatenated bridge; this also detects injection/export drift.
const source = ['codex.mjs', 'codex-pool.mjs', 'runner.mjs']
  .map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n');
const { createCodexPool } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const fixture = fileURLToPath(new URL('codex.test-fixture.mjs', import.meta.url));
const config = {
  harness: 'codex', cwd: process.cwd(), sessionDir: process.cwd(),
  permissionMode: 'native', coordination: true, runtimeProgram: process.execPath,
  runtimeArgs: [fixture, '--pool', '--hold-turn'],
};

test('pooled threads isolate output and active retirement; native failure reaches every owner', async () => {
  const events = [];
  const pool = await createCodexPool(config, event => events.push(event));
  const request = (sessionId, method, params = {}) => pool.sessionRequest({ sessionId, method, params });
  try {
    await Promise.all(['one', 'two'].map(sessionId => pool.openSession({ sessionId, config })));
    const one = await request('one', 'snapshot'), two = await request('two', 'snapshot');
    assert.notEqual(one.nativeId, two.nativeId);
    await request('one', 'prompt', { text: 'first agent', mode: 'prompt' });
    await request('two', 'prompt', { text: 'second agent', mode: 'prompt' });
    await request('one', 'dispose');
    assert.equal((await request('two', 'snapshot')).status, 'running');
    assert.ok(events.some(e => e.sessionId === 'one' && e.event.type === 'textDelta' && e.event.text === 'first agent'));
    assert.ok(events.some(e => e.sessionId === 'two' && e.event.type === 'textDelta' && e.event.text === 'second agent'));
    assert.ok(!events.some(e => e.sessionId === 'two' && e.event.type === 'textDelta' && e.event.text === 'first agent'));
    await assert.rejects(request('one', 'snapshot'));
    await assert.rejects(pool.openSession({ sessionId: 'foreign', config: { ...config, runtimeArgs: [] } }));
    await pool.openSession({ sessionId: 'three', config });
    await assert.rejects(request('three', 'prompt', { text: 'crash fixture', mode: 'prompt' }));
    assert.equal((await request('two', 'snapshot')).status, 'failed');
    assert.equal((await request('three', 'snapshot')).status, 'failed');
    assert.ok(events.some(event => event.type === 'error'), 'root transport must be invalidated for recovery');
  } finally {
    await pool.dispose();
  }
});

test('a refused session leaves the others of its server running, and a limit reaches them all', async () => {
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const runtimeArgs = [fixture, '--pool', '--ignore-sidekick-sandbox', `--limit-reset=${reset}`];
  const events = [];
  const pool = await createCodexPool({ ...config, runtimeArgs }, event => events.push(event));
  const step = overrides => ({ ...config, runtimeArgs, ...overrides });
  try {
    for (const sessionId of ['one', 'two']) await pool.openSession({ sessionId, config: step() });
    await assert.rejects(pool.openSession({ sessionId: 'refused', config: step({ permissionMode: 'workspace-write', backgroundTasks: false }) }));
    for (const sessionId of ['one', 'two']) {
      assert.equal((await pool.sessionRequest({ sessionId, method: 'snapshot', params: {} })).status, 'idle');
    }
    const ended = sessionId => events.some(e => e.sessionId === sessionId && e.event.type === 'turnCompleted');
    for (const sessionId of ['one', 'two']) {
      await pool.sessionRequest({ sessionId, method: 'prompt', params: { text: 'rate limit fixture', mode: 'prompt' } });
      while (!ended(sessionId)) await new Promise(resolve => setTimeout(resolve, 10));
      const { blocks } = await pool.sessionRequest({ sessionId, method: 'snapshot', params: {} });
      assert.match(blocks.find(block => block.label === 'Usage limit').text, /It resets at \d{4}-/);
    }
  } finally { await pool.dispose(); }
});

test('a session closed around its turn start leaves no turn behind and no server stopped', async () => {
  const runtimeArgs = [fixture, '--pool', '--hold-turn', '--slow-turn-start'];
  const own = { ...config, runtimeArgs };
  const pool = await createCodexPool(own, () => {});
  const request = (sessionId, method, params = {}) => pool.sessionRequest({ sessionId, method, params });
  try {
    for (const sessionId of ['sent', 'waiting', 'other']) await pool.openSession({ sessionId, config: own });
    const prompts = [
      request('sent', 'prompt', { text: 'first agent', mode: 'prompt' }),
      // The fixture dies if this one ever reaches it.
      request('waiting', 'prompt', { text: 'crash fixture', mode: 'prompt' }),
    ];
    await new Promise(resolve => setTimeout(resolve, 50));
    await Promise.all([request('waiting', 'dispose'), request('sent', 'dispose'), Promise.allSettled(prompts)]);
    assert.equal((await request('other', 'snapshot')).status, 'idle');
    await request('other', 'prompt', { text: 'goes on', mode: 'prompt' });
    assert.equal((await request('other', 'snapshot')).status, 'running');
  } finally { await pool.dispose(); }
});

test('a server that does not answer is stopped with the session that waits for it', async () => {
  const runtimeArgs = [fixture, '--pool', '--turn-start-hangs'];
  const own = { ...config, runtimeArgs };
  const events = [];
  const pool = await createCodexPool(own, event => events.push(event));
  try {
    await pool.openSession({ sessionId: 'stuck', config: own });
    const prompt = pool.sessionRequest({ sessionId: 'stuck', method: 'prompt', params: { text: 'hello', mode: 'prompt' } });
    await new Promise(resolve => setTimeout(resolve, 50));
    await Promise.allSettled([prompt, pool.sessionRequest({ sessionId: 'stuck', method: 'dispose', params: {} })]);
    assert.ok(events.some(event => event.type === 'error'), 'the host must open a fresh server');
  } finally { await pool.dispose(); }
});

test('agents of a swarm share one app-server, each in its own folder with its own access', async () => {
  const folders = ['a', 'b', 'c'].map(name => mkdtempSync(join(tmpdir(), `piui-swarm-${name}-`)));
  const runtimeArgs = [fixture, '--pool', '--swarm'];
  const agent = (index, permissionMode) => ({
    ...config, cwd: folders[index], coordination: false, swarm: true, backgroundTasks: false, permissionMode, runtimeArgs,
  });
  const agents = [agent(0, 'workspace-write'), agent(1, 'full-access'), agent(2, 'read-only')];
  const pool = await createCodexPool(agents[0], () => {});
  try {
    await Promise.all(agents.map((config, index) => pool.openSession({ sessionId: `agent-${index}`, config })));
    const ids = await Promise.all(agents.map(async (_, index) =>
      (await pool.sessionRequest({ sessionId: `agent-${index}`, method: 'snapshot', params: {} })).nativeId));
    assert.equal(new Set(ids).size, 3);
    await assert.rejects(pool.openSession({ sessionId: 'managed', config: { ...config, runtimeArgs, cwd: folders[1] } }));
  } finally {
    await pool.dispose();
  }
  const managed = await createCodexPool(config, () => {});
  try {
    await assert.rejects(managed.openSession({ sessionId: 'elsewhere', config: { ...config, cwd: folders[0] } }));
  } finally {
    await managed.dispose();
  }
  // Codex kept one agent read-only: that agent is refused, the others stay.
  const stuck = agents.map(agent => ({ ...agent, runtimeArgs: [...runtimeArgs, '--keep-read-only'] }));
  const refused = await createCodexPool(stuck[0], () => {});
  try {
    await refused.openSession({ sessionId: 'fine', config: stuck[0] });
    await assert.rejects(refused.openSession({ sessionId: 'stuck', config: stuck[1] }), { bridgeCode: 'unsupported-permission-mode' });
    await refused.openSession({ sessionId: 'late', config: stuck[2] });
    assert.equal((await refused.sessionRequest({ sessionId: 'fine', method: 'snapshot', params: {} })).status, 'idle');
  } finally {
    await refused.dispose();
    for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});
