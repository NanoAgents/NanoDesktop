import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checksumLines, releaseFiles } from './prepare-release-artifacts.mjs';
import { changelogSection, feedNotes, plainNotes, platformFeeds, platformKeys, readChangelog, releaseNotes, updaterFeed } from './release-feed.mjs';

function bundle(files) {
  const root = mkdtempSync(join(tmpdir(), 'piui-release-bundle-'));
  for (const path of files) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), path);
  }
  return root;
}

test('each platform gets a feed with only its own entries', () => {
  const feed = { version: '0.2.0', notes: 'n', platforms: { 'windows-x86_64': { url: 'w' }, 'linux-x86_64-deb': { url: 'l' }, 'darwin-aarch64': { url: 'm' } } };
  assert.deepEqual(platformFeeds(feed)['latest-macos.json'], { version: '0.2.0', notes: 'n', platforms: { 'darwin-aarch64': { url: 'm' } } });
  assert.deepEqual(Object.keys(platformFeeds(feed)), ['latest-windows.json', 'latest-linux.json', 'latest-macos.json']);
  assert.deepEqual(Object.keys(platformFeeds({ ...feed, platforms: { 'windows-x86_64': {} } })), ['latest-windows.json']);
});

test('collects Linux packages with their update signatures', () => {
  const root = bundle(['deb/Nano Desktop_0.2.0_amd64.deb', 'appimage/Nano Desktop_0.2.0_amd64.AppImage', 'appimage/Nano Desktop_0.2.0_amd64.AppImage.sig', 'appimage/Nano Desktop_0.1.1_amd64.AppImage']);
  try {
    assert.deepEqual(
      releaseFiles(root, 'linux', '0.2.0').map((file) => file.name),
      ['NanoDesktop_0.2.0_amd64.deb', 'NanoDesktop_0.2.0_amd64.AppImage', 'NanoDesktop_0.2.0_amd64.AppImage.sig'],
    );
    assert.throws(() => releaseFiles(root, 'linux', '0.3.0'), /Expected exactly one \.deb for 0\.3\.0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('names the macOS update archive with its version and writes sorted checksums', () => {
  const root = bundle(['dmg/Nano Desktop_0.2.0_universal.dmg', 'macos/Nano Desktop.app.tar.gz', 'macos/Nano Desktop.app.tar.gz.sig']);
  try {
    const files = releaseFiles(root, 'macos', '0.2.0');
    assert.deepEqual(files.map((file) => file.name), ['NanoDesktop_0.2.0_universal.dmg', 'NanoDesktop_0.2.0_universal.app.tar.gz', 'NanoDesktop_0.2.0_universal.app.tar.gz.sig']);
    assert.equal(files[1].source, join(root, 'macos', 'Nano Desktop.app.tar.gz'));
    writeFileSync(join(root, 'dmg', 'SHA256SUMS.txt'), 'ignored');
    const digest = createHash('sha256').update('dmg/Nano Desktop_0.2.0_universal.dmg').digest('hex');
    assert.deepEqual(checksumLines(join(root, 'dmg')), [`${digest}  Nano Desktop_0.2.0_universal.dmg`]);
    assert.throws(() => releaseFiles(root, 'windows', '0.2.0'), /Unsupported platform/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const CHANGELOG = `# Changelog

## [Unreleased]

## [1.2.0] - 2026-10-01

### Chat

- Added **bold** things and \`code\`.

## [1.1.0] - 2026-09-01

- Older.

[1.2.0]: https://example.test/compare
`;

test('extracts one changelog section, including the real 0.2.0 entry', () => {
  assert.equal(changelogSection(CHANGELOG, '1.2.0'), '### Chat\n\n- Added **bold** things and `code`.');
  assert.equal(changelogSection(CHANGELOG, '1.1.0'), '- Older.');
  assert.throws(() => changelogSection(CHANGELOG, '1.3.0'), /no section for 1\.3\.0/);
  const real = changelogSection(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8'), '0.2.0');
  assert.match(real, /Signed automatic updates/);
  assert.doesNotMatch(real, /## \[0\.1\.1\]/);
});

const CHANGELOG_RU = `# Журнал изменений

## [Unreleased]

## [1.2.0] - 2026-10-01

### Чат

- Добавлены **жирные** вещи и \`код\`.

## [1.1.0] - 2026-09-01

- Старое.
`;

test('a missing section names the changelog file it was looked up in', () => {
  assert.throws(() => changelogSection(CHANGELOG_RU, '1.3.0', 'CHANGELOG.ru.md'), { message: 'CHANGELOG.ru.md has no section for 1.3.0.' });
  assert.throws(() => changelogSection(CHANGELOG, '1.3.0'), { message: 'CHANGELOG.md has no section for 1.3.0.' });
});

test('in-app notes come in English and Russian from their own files', () => {
  assert.deepEqual(feedNotes({ changelog: CHANGELOG, changelogRu: CHANGELOG_RU, version: '1.2.0' }), {
    notes: 'Chat\n\n- Added bold things and code.',
    notesRu: 'Чат\n\n- Добавлены жирные вещи и код.',
  });
  assert.throws(() => feedNotes({ changelog: CHANGELOG, changelogRu: CHANGELOG_RU.replace('## [1.2.0]', '## [1.0.0]'), version: '1.2.0' }), {
    message: 'CHANGELOG.ru.md has no section for 1.2.0.',
  });
  assert.throws(() => feedNotes({ changelog: CHANGELOG.replace('## [1.2.0]', '## [1.0.0]'), changelogRu: CHANGELOG_RU, version: '1.2.0' }), {
    message: 'CHANGELOG.md has no section for 1.2.0.',
  });
});

test('the Russian changelog repeats the English version headings and covers the current release', () => {
  const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  const headings = (text) => text.split(/\r?\n/).filter((line) => /^## \[/.test(line));
  const english = headings(read('CHANGELOG.md'));
  const russian = headings(read('CHANGELOG.ru.md'));
  assert.ok(russian.length >= 2);
  for (const heading of russian) assert.ok(english.includes(heading), `${heading} is not a heading of CHANGELOG.md`);
  const { version } = JSON.parse(read('package.json'));
  assert.match(changelogSection(read('CHANGELOG.ru.md'), version, 'CHANGELOG.ru.md'), /[А-Яа-яЁё]/);
  assert.match(changelogSection(read('CHANGELOG.ru.md'), 'Unreleased', 'CHANGELOG.ru.md'), /[А-Яа-яЁё]/);
});

test('a missing changelog file is reported by name', () => {
  const root = mkdtempSync(join(tmpdir(), 'piui-changelog-'));
  try {
    assert.throws(() => readChangelog(root, 'CHANGELOG.ru.md'), { message: 'CHANGELOG.ru.md is missing.' });
    writeFileSync(join(root, 'CHANGELOG.ru.md'), CHANGELOG_RU);
    assert.equal(readChangelog(root, 'CHANGELOG.ru.md'), CHANGELOG_RU);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('in-app notes drop Markdown decoration but keep bullets', () => {
  assert.equal(plainNotes('### Chat\n\n\n\n- Added **bold** things and `code`.'), 'Chat\n\n- Added bold things and code.');
});

test('maps release files to updater platforms', () => {
  assert.deepEqual(platformKeys('NanoDesktop_0.2.0_x64-setup.exe'), ['windows-x86_64', 'windows-x86_64-nsis']);
  assert.deepEqual(platformKeys('NanoDesktop_0.2.0_amd64.AppImage'), ['linux-x86_64-appimage']);
  assert.deepEqual(platformKeys('NanoDesktop_0.2.0_amd64.deb'), ['linux-x86_64-deb']);
  assert.equal(platformKeys('NanoDesktop_0.2.0_universal.app.tar.gz').length, 4);
  for (const name of ['NanoDesktop_0.2.0_windows_x86_64.exe', 'NanoDesktop_0.2.0_universal.dmg', 'SHA256SUMS.txt']) {
    assert.deepEqual(platformKeys(name), [], name);
  }
});

const RELEASE_FILES = [
  'NanoDesktop_0.2.0_amd64.AppImage',
  'NanoDesktop_0.2.0_amd64.AppImage.sig',
  'NanoDesktop_0.2.0_amd64.deb',
  'NanoDesktop_0.2.0_universal.dmg',
  'NanoDesktop_0.2.0_windows_x86_64.exe',
  'NanoDesktop_0.2.0_x64-setup.exe',
  'NanoDesktop_0.2.0_x64-setup.exe.sig',
  'SHA256SUMS.txt',
];

test('the update feed lists only signed artifacts with release URLs', () => {
  const feed = updaterFeed({
    files: RELEASE_FILES,
    signature: (name) => `signature of ${name}\n`,
    version: '0.2.0',
    tag: 'v0.2.0',
    repository: 'example/piui',
    notes: 'Notes',
    pubDate: '2026-09-27T12:00:00Z',
  });
  assert.deepEqual(feed, {
    version: '0.2.0',
    notes: 'Notes',
    pub_date: '2026-09-27T12:00:00Z',
    platforms: {
      'linux-x86_64-appimage': {
        signature: 'signature of NanoDesktop_0.2.0_amd64.AppImage',
        url: 'https://github.com/example/piui/releases/download/v0.2.0/NanoDesktop_0.2.0_amd64.AppImage',
      },
      'windows-x86_64': {
        signature: 'signature of NanoDesktop_0.2.0_x64-setup.exe',
        url: 'https://github.com/example/piui/releases/download/v0.2.0/NanoDesktop_0.2.0_x64-setup.exe',
      },
      'windows-x86_64-nsis': {
        signature: 'signature of NanoDesktop_0.2.0_x64-setup.exe',
        url: 'https://github.com/example/piui/releases/download/v0.2.0/NanoDesktop_0.2.0_x64-setup.exe',
      },
    },
  });
  const unsigned = RELEASE_FILES.filter((name) => !name.endsWith('.sig'));
  const sized = updaterFeed({ files: RELEASE_FILES, signature: () => 's', size: (name) => name.length, version: '0.2.0', tag: 'v0.2.0', repository: 'example/piui', notes: '', pubDate: '' });
  assert.equal(sized.platforms['linux-x86_64-appimage'].size, 'NanoDesktop_0.2.0_amd64.AppImage'.length);
  assert.equal(updaterFeed({ files: unsigned, signature: () => '', version: '0.2.0', tag: 'v0.2.0', repository: 'example/piui', notes: '', pubDate: '' }), null);
  assert.throws(
    () =>
      updaterFeed({
        files: ['A_amd64.deb', 'A_amd64.deb.sig', 'B_amd64.deb', 'B_amd64.deb.sig'],
        signature: () => 'x',
        version: '0.2.0',
        tag: 'v0.2.0',
        repository: 'example/piui',
        notes: '',
        pubDate: '',
      }),
    /Two release files claim/,
  );
});

test('the update feed carries the Russian notes next to the English ones', () => {
  const base = { files: RELEASE_FILES, signature: () => 'sig', version: '0.2.0', tag: 'v0.2.0', repository: 'example/piui', notes: 'Notes', pubDate: '2026-09-27T12:00:00Z' };
  const feed = updaterFeed({ ...base, notesRu: 'Заметки' });
  assert.deepEqual(Object.keys(feed), ['version', 'notes', 'notes_ru', 'pub_date', 'platforms']);
  assert.equal(feed.notes, 'Notes');
  assert.equal(feed.notes_ru, 'Заметки');
  assert.equal('notes_ru' in updaterFeed(base), false);
  assert.equal('notes_ru' in updaterFeed({ ...base, notesRu: '' }), false);
});

function feedRoot(russian) {
  const root = mkdtempSync(join(tmpdir(), 'piui-feed-command-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(new URL('./release-feed.mjs', import.meta.url), join(root, 'scripts', 'release-feed.mjs'));
  writeFileSync(join(root, 'CHANGELOG.md'), CHANGELOG);
  if (russian !== undefined) writeFileSync(join(root, 'CHANGELOG.ru.md'), russian);
  mkdirSync(join(root, 'release'));
  writeFileSync(join(root, 'release', 'NanoDesktop_1.2.0_x64-setup.exe'), 'installer');
  writeFileSync(join(root, 'release', 'NanoDesktop_1.2.0_x64-setup.exe.sig'), 'signature\n');
  return root;
}

function feedCommand(root, ...args) {
  return spawnSync(process.execPath, [join(root, 'scripts', 'release-feed.mjs'), ...args], { encoding: 'utf8' });
}

test('the feed command writes notes and notes_ru and stops without the Russian section', () => {
  const root = feedRoot(CHANGELOG_RU);
  const out = join(root, 'release', 'latest.json');
  const feed = () => feedCommand(root, 'feed', '--dir', join(root, 'release'), '--tag', 'v1.2.0', '--repository', 'example/piui', '--out', out);
  try {
    const written = feed();
    assert.equal(written.status, 0, written.stderr);
    const latest = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(latest.notes, 'Chat\n\n- Added bold things and code.');
    assert.equal(latest.notes_ru, 'Чат\n\n- Добавлены жирные вещи и код.');
    assert.deepEqual(Object.keys(latest.platforms), ['windows-x86_64', 'windows-x86_64-nsis']);

    assert.equal(feedCommand(root, 'notes', '--version', '1.2.0').stdout, '### Chat\n\n- Added **bold** things and `code`.\n');
    assert.equal(feedCommand(root, 'notes', '--version', '1.2.0', '--lang', 'ru').stdout, '### Чат\n\n- Добавлены **жирные** вещи и `код`.\n');
    assert.match(feedCommand(root, 'notes', '--version', '1.2.0', '--lang', 'fr').stderr, /--lang must be en or ru/);

    rmSync(out);
    writeFileSync(join(root, 'CHANGELOG.ru.md'), CHANGELOG_RU.replace('## [1.2.0]', '## [1.0.0]'));
    const missingSection = feed();
    assert.notEqual(missingSection.status, 0);
    assert.match(missingSection.stderr, /CHANGELOG\.ru\.md has no section for 1\.2\.0\./);
    assert.equal(feedCommand(root, 'notes', '--version', '1.2.0', '--lang', 'ru').status, 1);

    rmSync(join(root, 'CHANGELOG.ru.md'));
    const missingFile = feed();
    assert.notEqual(missingFile.status, 0);
    assert.match(missingFile.stderr, /CHANGELOG\.ru\.md is missing\./);
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('release notes describe every platform, signing and the update feed honestly', () => {
  const unsigned = releaseNotes({ files: RELEASE_FILES, tag: 'v0.2.0', version: '0.2.0', windowsSigning: 'unsigned', feed: false, changelog: '- Change.' });
  assert.match(unsigned, /Not code-signed yet/);
  assert.match(unsigned, /`NanoDesktop_0\.2\.0_x64-setup\.exe`<br>`NanoDesktop_0\.2\.0_windows_x86_64\.exe`/);
  assert.match(unsigned, /Experimental: ad-hoc signed and not notarized/);
  assert.match(unsigned, /This release has no update feed/);
  assert.match(unsigned, /Claude subscription login/);
  assert.doesNotMatch(unsigned, /Pi sessions only/);
  assert.match(unsigned, /## What changed\n\n- Change\.\n$/);
  const signed = releaseNotes({
    files: RELEASE_FILES.filter((name) => !name.endsWith('.dmg')),
    tag: 'v0.2.0',
    version: '0.2.0',
    windowsSigning: 'signed',
    feed: true,
    changelog: '',
  });
  assert.match(signed, /Authenticode-signed\./);
  assert.match(signed, /\| macOS \(Apple Silicon and Intel\) \| — \| Not available for this release yet\. \|/);
  assert.match(signed, /publishes a signed update feed/);
});
