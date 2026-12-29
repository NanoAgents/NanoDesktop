import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PublishError, buildFeed, checkChecksums, checkFeedPlatforms, checkUpdateChannel, publishOptions, publishPlan, releaseFiles } from './publish-update.mjs';

const BUILT = [
  'NanoDesktop_0.3.6_x64-setup.exe',
  'NanoDesktop_0.3.6_x64-setup.exe.sig',
  'NanoDesktop_0.3.6_windows_x86_64.exe',
  'SHA256SUMS.txt',
  'NanoDesktop_0.3.5_x64-setup.exe',
];
const COMMIT = 'a'.repeat(40);

test('a release carries the files of its own version, the checksums and the feed', () => {
  assert.deepEqual(releaseFiles(BUILT, '0.3.6'), [
    'NanoDesktop_0.3.6_windows_x86_64.exe',
    'NanoDesktop_0.3.6_x64-setup.exe',
    'NanoDesktop_0.3.6_x64-setup.exe.sig',
    'SHA256SUMS.txt',
    'latest.json',
  ]);
});

test('a build without an update signature is refused before anything is published', () => {
  const unsigned = BUILT.filter((name) => !name.endsWith('.sig'));
  assert.throws(() => releaseFiles(unsigned, '0.3.6'), (error) => error instanceof PublishError && /\.sig is missing/.test(error.message));
  assert.throws(() => releaseFiles(BUILT, '0.3.7'), PublishError);
});

test('options are parsed strictly, so a mistyped target never falls back to the default release', () => {
  assert.deepEqual(publishOptions([], {}), { dir: 'artifacts', repository: 'CrazyAngelm/PiUI', channel: 'updater', publish: false, dropPlatforms: false });
  assert.equal(publishOptions(['--channel=beta', '--repository=me/fork'], {}).channel, 'beta');
  assert.equal(publishOptions(['--channel=beta', '--repository=me/fork'], {}).repository, 'me/fork');
  assert.equal(publishOptions([], { PIUI_UPDATER_CHANNEL_TAG: ' nightly ' }).channel, 'nightly');
  assert.throws(() => publishOptions(['--chanel', 'beta'], {}), PublishError);
  assert.throws(() => publishOptions(['--channel'], {}), PublishError);
  assert.throws(() => publishOptions(['--repository', 'not a repo'], {}), PublishError);
  assert.throws(() => publishOptions(['--channel', 'v0.3.6'], {}), PublishError);
});

test('every uploaded program must match the checksums of its build', () => {
  const files = releaseFiles(BUILT, '0.3.6');
  const sums = ['1'.repeat(64), '2'.repeat(64)].map((hash, index) => `${hash}  ${files[index]}`).join('\n');
  const hashes = { [files[0]]: '1'.repeat(64), [files[1]]: '2'.repeat(64) };
  assert.doesNotThrow(() => checkChecksums(sums, files, (name) => hashes[name]));
  assert.throws(() => checkChecksums(sums, files, (name) => (name === files[1] ? '3'.repeat(64) : hashes[name])), /does not match/);
  assert.throws(() => checkChecksums(sums.split('\n')[0], files, (name) => hashes[name]), /not in SHA256SUMS/);
});

test('a Windows-only feed does not silently take the update channel from other platforms', () => {
  const next = { platforms: { 'windows-x86_64': {}, 'windows-x86_64-nsis': {} } };
  assert.doesNotThrow(() => checkFeedPlatforms(undefined, next, false));
  assert.doesNotThrow(() => checkFeedPlatforms({ platforms: { 'windows-x86_64': {} } }, next, false));
  const mixed = { platforms: { 'windows-x86_64': {}, 'linux-x86_64': {} } };
  assert.throws(() => checkFeedPlatforms(mixed, next, false), /linux-x86_64/);
  assert.doesNotThrow(() => checkFeedPlatforms(mixed, next, true));
});

const guarded = { repository: 'o/r', channel: 'updater', tag: 'v0.3.6', next: { platforms: { 'windows-x86_64': {} } } };
const listing = (assets) => JSON.stringify([{ tag: 'updater', assets }]);

test('a confirmed first publication and an empty channel do not request or overwrite any feed', () => {
  for (const [response, channelAction] of [['[]', 'create'], [listing([]), 'upload'], [listing(['notes.md']), 'upload']]) {
    const calls = [];
    const actual = checkUpdateChannel(guarded, (args) => {
      calls.push(args);
      return response;
    });
    assert.deepEqual(actual, { releaseExists: false, channelAction });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 3), ['api', '--paginate', 'repos/o/r/releases']);
  }
});

test('a protected channel on another release page keeps all live platforms, including macOS', () => {
  const releases = JSON.stringify([{ tag: 'v0.3.6', assets: [] }]) + '\n' + listing(['latest.json']) + '\n';
  const current = { platforms: { ...guarded.next.platforms, 'darwin-aarch64-app': {}, 'darwin-x86_64': {} } };
  const read = (args) => {
    if (args[0] === 'api') return releases;
    assert.deepEqual(args, ['release', 'download', 'updater', '--repo', 'o/r', '--pattern', 'latest.json', '--output', '-']);
    return JSON.stringify(current);
  };
  assert.throws(() => checkUpdateChannel(guarded, read), /darwin-aarch64-app, darwin-x86_64/);
  const expected = { releaseExists: true, channelAction: 'replace' };
  assert.deepEqual(checkUpdateChannel({ ...guarded, next: current }, read), expected);
  assert.deepEqual(checkUpdateChannel({ ...guarded, dropPlatforms: true }, read), expected);
});

test('a lookup failure or unreadable existing feed never grants permission to replace it', () => {
  const trouble = () => { throw new Error('denied'); };
  for (const read of [trouble, () => '', () => '{}', () => '[{}]', () => '[]\nbroken']) {
    assert.throws(() => checkUpdateChannel(guarded, read), /Could not verify releases/);
  }
  for (const download of [trouble, () => '', () => 'bad', () => 'null', () => '{}', () => '{"platforms":[]}', () => '{"platforms":{}}']) {
    const read = (args) => args[0] === 'api' ? listing(['latest.json']) : download();
    assert.throws(() => checkUpdateChannel({ ...guarded, dropPlatforms: true }, read), /latest\.json/);
  }
  assert.throws(() => checkUpdateChannel({ ...guarded, next: {} }, trouble), /candidate/);
  assert.throws(() => checkUpdateChannel({ ...guarded, channel: 'v0.3.6' }, trouble), /channel tag/);
});

test('the plan tags new releases at this commit and always refreshes the update channel last', () => {
  const files = releaseFiles(BUILT, '0.3.6');
  const fresh = publishPlan({ version: '0.3.6', files, repository: 'o/r', channel: 'updater', notesFile: 'notes.md', commit: COMMIT, releaseExists: false, channelExists: false });
  assert.deepEqual(fresh.map((command) => command.slice(0, 3)), [
    ['release', 'create', 'v0.3.6'],
    ['release', 'upload', 'v0.3.6'],
    ['release', 'create', 'updater'],
    ['release', 'upload', 'updater'],
  ]);
  assert.ok(fresh[0].includes('--prerelease'));
  assert.equal(fresh[0][fresh[0].indexOf('--target') + 1], COMMIT);
  assert.ok(!fresh.at(-1).includes('--clobber'));
  const empty = publishPlan({ version: '0.3.6', files, repository: 'o/r', channel: 'updater', notesFile: 'notes.md', commit: COMMIT, releaseExists: true, channelExists: true });
  assert.ok(!empty.at(-1).includes('--clobber'));
  const again = publishPlan({ version: '0.3.6', files, repository: 'o/r', channel: 'updater', notesFile: 'notes.md', commit: COMMIT, releaseExists: true, channelExists: true, replaceFeed: true });
  assert.deepEqual(again.at(-1).slice(-2), ['--clobber', 'latest.json']);
  assert.deepEqual(again.map((command) => command[1]), ['upload', 'upload']);
  const split = publishPlan({ version: '0.3.6', files, repository: 'o/r', channel: 'updater', notesFile: 'notes.md', commit: COMMIT, releaseExists: true, channelExists: true, replaceFeed: true, platformFiles: ['latest-windows.json'] });
  assert.deepEqual(split.slice(-2).map((command) => command.at(-1)), ['latest-windows.json', 'latest.json']);
});

test('an older release never replaces a newer feed, and a platform feed is checked by its own file', () => {
  const platforms = { 'windows-x86_64': {} };
  const read = (args) => {
    if (args[0] === 'api') return JSON.stringify([{ tag: 'updater', assets: ['latest-windows.json'] }]);
    assert.ok(args.includes('latest-windows.json'));
    return JSON.stringify({ version: '0.3.10', platforms });
  };
  const check = (version, file) => checkUpdateChannel({ repository: 'o/r', channel: 'updater', next: { version, platforms }, file }, read).channelAction;
  assert.equal(check('0.3.10', 'latest-windows.json'), 'replace');
  assert.equal(check('0.4.0', 'latest-windows.json'), 'replace');
  assert.throws(() => check('0.3.9', 'latest-windows.json'), /already offers 0\.3\.10/);
  assert.equal(check('0.3.9', 'latest-linux.json'), 'upload');
});

function publishRoot({ english = '# Changelog\n\n## [0.3.6] - 2026-12-01\n\n- Faster runs.\n', russian = '# Журнал изменений\n\n## [0.3.6] - 2026-12-01\n\n- Запуски быстрее.\n' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'piui-publish-feed-'));
  const directory = join(root, 'artifacts');
  mkdirSync(directory);
  writeFileSync(join(directory, 'NanoDesktop_0.3.6_x64-setup.exe'), 'installer');
  writeFileSync(join(directory, 'NanoDesktop_0.3.6_x64-setup.exe.sig'), 'signature\n');
  if (english !== null) writeFileSync(join(root, 'CHANGELOG.md'), english);
  if (russian !== null) writeFileSync(join(root, 'CHANGELOG.ru.md'), russian);
  return { root, directory };
}

const feedInput = (root, directory) => ({ root, directory, files: releaseFiles(BUILT, '0.3.6'), version: '0.3.6', repository: 'o/r', pubDate: '2026-12-01T00:00:00Z' });

test('the update feed carries the English and the Russian notes, the release page only the English section', () => {
  const { root, directory } = publishRoot();
  try {
    const { feed, changelog } = buildFeed(feedInput(root, directory));
    assert.equal(feed.notes, '- Faster runs.');
    assert.equal(feed.notes_ru, '- Запуски быстрее.');
    assert.deepEqual(Object.keys(feed.platforms), ['windows-x86_64', 'windows-x86_64-nsis']);
    assert.equal(changelog, '- Faster runs.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('publishing stops, with the file named, when a changelog lacks the version', () => {
  const problems = [
    [{ russian: '# Журнал изменений\n\n## [0.3.5] - 2026-11-01\n\n- Старое.\n' }, /^CHANGELOG\.ru\.md has no section for 0\.3\.6\.$/],
    [{ russian: null }, /^CHANGELOG\.ru\.md is missing\.$/],
    [{ english: '# Changelog\n\n## [0.3.5] - 2026-11-01\n\n- Old.\n' }, /^CHANGELOG\.md has no section for 0\.3\.6\.$/],
  ];
  for (const [contents, message] of problems) {
    const { root, directory } = publishRoot(contents);
    try {
      assert.throws(() => buildFeed(feedInput(root, directory)), (error) => error instanceof PublishError && message.test(error.message));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
