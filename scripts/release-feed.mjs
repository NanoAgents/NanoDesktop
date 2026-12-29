// Release text and the signed update feed, from the files a release build
// produced. Used by .github/workflows/release.yml; runs anywhere with Node.
//
//   node scripts/release-feed.mjs notes --version 0.2.0 [--lang ru]
//       prints the CHANGELOG.md (or, with --lang ru, CHANGELOG.ru.md) section of a version
//   node scripts/release-feed.mjs feed --dir release --tag v0.2.0 --repository owner/name --out release/latest.json
//       writes the Tauri updater feed when update signatures (*.sig) exist:
//       `notes` from CHANGELOG.md and `notes_ru` from CHANGELOG.ru.md.
//       --split <dir> also writes, and without --out only writes, one feed per
//       platform there (latest-windows.json, latest-linux.json, latest-macos.json)
//   node scripts/release-feed.mjs release-notes --dir release --tag v0.2.0 --windows-signing signed|unsigned --out notes.md
//       writes the GitHub release description
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CHANGELOG_FILE = 'CHANGELOG.md';
export const CHANGELOG_RU_FILE = 'CHANGELOG.ru.md';

/** The body of `## [version]` in a Keep a Changelog file, without its heading. */
export function changelogSection(text, version, file = CHANGELOG_FILE) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const heading = new RegExp(`^## \\[${version.replaceAll('.', '\\.')}\\](?:\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) throw new Error(`${file} has no section for ${version}.`);
  const end = lines.findIndex((line, index) => index > start && (/^## \[/.test(line) || /^\[[^\]]+\]: /.test(line)));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim();
}

/** Markdown → readable plain text for the in-app notes (shown as plain text). */
export function plainNotes(markdown) {
  return markdown
    .split('\n')
    .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The in-app notes of a version: English `notes` (read by every installed
 * build) and Russian `notesRu` (read by builds that know `notes_ru`). A version
 * missing from either file stops the feed.
 */
export function feedNotes({ changelog, changelogRu, version }) {
  return {
    notes: plainNotes(changelogSection(changelog, version, CHANGELOG_FILE)),
    notesRu: plainNotes(changelogSection(changelogRu, version, CHANGELOG_RU_FILE)),
  };
}

/** A changelog file of the repository, or a readable error when it is missing. */
export function readChangelog(root, file) {
  const path = join(root, file);
  if (!existsSync(path)) throw new Error(`${file} is missing.`);
  return readFileSync(path, 'utf8');
}

/** Updater platform keys for one release file name (see tauri-plugin-updater). */
export function platformKeys(name) {
  if (/_x64-setup\.exe$/.test(name)) return ['windows-x86_64', 'windows-x86_64-nsis'];
  if (/_amd64\.AppImage$/.test(name)) return ['linux-x86_64-appimage'];
  if (/_amd64\.deb$/.test(name)) return ['linux-x86_64-deb'];
  if (/_universal\.app\.tar\.gz$/.test(name)) return ['darwin-x86_64', 'darwin-aarch64', 'darwin-x86_64-app', 'darwin-aarch64-app'];
  return [];
}

/**
 * The static Tauri updater feed, or null when no file has an update signature.
 * `files` are release file names; `signature(name)` reads `<name>.sig`.
 */
export function updaterFeed({ files, signature, size, version, tag, repository, notes, notesRu = '', pubDate }) {
  const platforms = {};
  for (const name of [...files].sort()) {
    if (!files.includes(`${name}.sig`)) continue;
    const keys = platformKeys(name);
    if (keys.length === 0) continue;
    const url = `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
    // The host's progress total when a proxy drops `Content-Length`.
    const entry = { signature: signature(name).trim(), url, ...(size ? { size: size(name) } : {}) };
    for (const key of keys) {
      if (platforms[key]) throw new Error(`Two release files claim the updater platform ${key}.`);
      platforms[key] = entry;
    }
  }
  if (Object.keys(platforms).length === 0) return null;
  return { version, notes, ...(notesRu ? { notes_ru: notesRu } : {}), pub_date: pubDate, platforms };
}

const FEED_SYSTEMS = { windows: 'windows-', linux: 'linux-', macos: 'darwin-' };
const FEED_FILE = /^latest(-[a-z]+)?\.json$/;

/** File name → feed with only that platform's entries, for each platform the feed serves. */
export function platformFeeds(feed) {
  const feeds = {};
  for (const [system, prefix] of Object.entries(FEED_SYSTEMS)) {
    const platforms = Object.fromEntries(Object.entries(feed.platforms).filter(([key]) => key.startsWith(prefix)));
    if (Object.keys(platforms).length > 0) feeds[`latest-${system}.json`] = { ...feed, platforms };
  }
  return feeds;
}

const PLATFORM_ROWS = [
  {
    system: 'Windows 10/11 x64',
    pattern: /(_x64-setup\.exe|_windows_x86_64\.exe)$/,
    note: (context) =>
      `Primary, verified platform. Installer and portable executable. ${context.windowsSigning === 'signed' ? 'Authenticode-signed.' : 'Not code-signed yet: Windows SmartScreen may warn about an unknown publisher.'}`,
  },
  {
    system: 'Linux x64',
    pattern: /_amd64\.(deb|AppImage)$/,
    note: () => 'Builds in CI; native agent lifecycle containment is not yet verified on Linux, so harnesses show as not verified there.',
  },
  {
    system: 'macOS (Apple Silicon and Intel)',
    pattern: /_universal\.dmg$/,
    note: () => 'Experimental: ad-hoc signed and not notarized. Open it with right-click → Open the first time.',
  },
];

export function releaseNotes({ files, tag, version, windowsSigning, feed, changelog }) {
  // Installers and packages first, then portable files.
  const rank = (name) => (/(-setup\.exe|\.deb|\.dmg)$/.test(name) ? 0 : 1);
  const rows = PLATFORM_ROWS.map((row) => {
    const names = files.filter((name) => row.pattern.test(name)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return names.length === 0
      ? `| ${row.system} | — | Not available for this release yet. |`
      : `| ${row.system} | ${names.map((name) => `\`${name}\``).join('<br>')} | ${row.note({ windowsSigning })} |`;
  });
  return `Nano Desktop ${tag} — a desktop workbench for native agent harnesses (Codex, Claude Code, Pi, Hermes, Prime Agent) and multi-agent pipelines. Developer preview.

| System | Files | Status |
| --- | --- | --- |
${rows.join('\n')}

## Before you install

1. On Windows x64, sign in to Nano Desktop to use the included Nano harness. To use Codex, Claude Code, Pi, Hermes or Prime Agent, install that harness and sign in with its own tool. Claude Code uses a Claude subscription login (\`claude\` → \`/login\`).
2. Verify your download against \`SHA256SUMS.txt\`:
   - Windows (PowerShell): \`Get-FileHash .\\NanoDesktop_${version}_x64-setup.exe -Algorithm SHA256\` and compare with the matching line of \`SHA256SUMS.txt\`.
   - Linux and macOS: \`sha256sum --check --ignore-missing SHA256SUMS.txt\` (macOS: \`shasum -a 256 --check --ignore-missing SHA256SUMS.txt\`).
3. Do not write to the same session from Nano Desktop and the harness CLI at the same time.

## Updates

${
  feed
    ? 'This release publishes a signed update feed. Installed builds can check for updates in Settings → About; "Check for updates automatically" is off until you turn it on. Nano Desktop installs an update only after its signature matches the key built into your version.'
    : 'This release has no update feed. Install newer versions manually over this one; your chats, pipelines and settings stay in place.'
}

## What changed

${changelog}
`;
}

function optionalOption(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : option(argv, name);
}

function option(argv, name) {
  const index = argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : argv[index + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} is required.`);
  return value;
}

function main(argv) {
  const [command, ...rest] = argv;
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const changelog = () => readChangelog(root, CHANGELOG_FILE);
  if (command === 'notes') {
    const language = optionalOption(rest, 'lang') ?? 'en';
    if (language !== 'en' && language !== 'ru') throw new Error('--lang must be en or ru.');
    const [file, text] = language === 'ru' ? [CHANGELOG_RU_FILE, readChangelog(root, CHANGELOG_RU_FILE)] : [CHANGELOG_FILE, changelog()];
    process.stdout.write(`${changelogSection(text, option(rest, 'version'), file)}\n`);
    return;
  }
  const directory = resolve(option(rest, 'dir'));
  const tag = option(rest, 'tag');
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error(`"${tag}" is not a release tag.`);
  const version = tag.slice(1);
  const files = readdirSync(directory).filter((name) => !FEED_FILE.test(name));
  if (command === 'feed') {
    const out = optionalOption(rest, 'out');
    const split = optionalOption(rest, 'split');
    if (out === undefined && split === undefined) throw new Error('--out or --split is required.');
    const { notes, notesRu } = feedNotes({ changelog: changelog(), changelogRu: readChangelog(root, CHANGELOG_RU_FILE), version });
    const feed = updaterFeed({
      files,
      signature: (name) => readFileSync(join(directory, `${name}.sig`), 'utf8'),
      size: (name) => statSync(join(directory, name)).size,
      version,
      tag,
      repository: option(rest, 'repository'),
      notes,
      notesRu,
      pubDate: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    });
    if (feed === null) {
      console.log('No update signatures (*.sig) in this release: the update feed is skipped.');
      return;
    }
    const write = (path, content) => writeFileSync(path, `${JSON.stringify(content, null, 2)}\n`);
    if (out !== undefined) write(resolve(out), feed);
    if (split !== undefined) {
      for (const [name, content] of Object.entries(platformFeeds(feed))) write(join(resolve(split), name), content);
    }
    console.log(`Update feed for ${version}: ${Object.keys(feed.platforms).sort().join(', ')}`);
    return;
  }
  if (command === 'release-notes') {
    const windowsSigning = option(rest, 'windows-signing');
    if (windowsSigning !== 'signed' && windowsSigning !== 'unsigned') throw new Error('--windows-signing must be signed or unsigned.');
    const notes = releaseNotes({
      files,
      tag,
      version,
      windowsSigning,
      feed: readdirSync(directory).some((name) => FEED_FILE.test(name)),
      changelog: changelogSection(changelog(), version),
    });
    writeFileSync(resolve(option(rest, 'out')), notes);
    return;
  }
  throw new Error('Usage: node scripts/release-feed.mjs <notes|feed|release-notes> …');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
