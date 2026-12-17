import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { commonSources } from './surfaces.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const input = (path, version = 'same') => ({ path, sha256: hash(version) });
const manifest = (entry, ...sourceFiles) => ({ entry, sourceFiles, sourceTreeSha256: hash(JSON.stringify(sourceFiles)) });

test('intersection counts a common input once and permits surface-specific inputs', () => {
  const shared = input('catalog.ts');
  const { sources, shared: intersection } = commonSources([
    manifest('conversation', shared, input('transcript.ts')),
    manifest('remote', shared, input('transcript.ts'), input('remote.ts')),
    manifest('graph', shared, input('canvas.ts')),
  ]);
  assert.equal(sources.size, 4);
  assert.deepEqual([...intersection].sort(), ['catalog.ts', 'transcript.ts']);
});

test('different, repeated and unverified sources cannot form one release', () => {
  const a = manifest('conversation', input('ru.ts'));
  assert.throws(() => commonSources([a, manifest('remote', input('ru.ts', 'different'))]), /conversation and remote: ru\.ts/);
  assert.throws(() => commonSources([manifest('graph', input('a'), input('a'))]), /Duplicate source/);
  assert.throws(() => commonSources([{ ...a, sourceFiles: [input('b')] }]), /Invalid source fingerprint/);
  assert.throws(() => commonSources([manifest('graph')]), /Invalid source fingerprint/);
});
