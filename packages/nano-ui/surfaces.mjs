// A release is one verified set. Ordinary per-entry Vite builds remain available for development.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = dirname(fileURLToPath(import.meta.url));
const repository = resolve(root, '../..');
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trimEnd();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const surfaces = [
  ['conversation', 'vite.conversation.config.ts', 'dist-conversation', 'conversation-manifest.json', 'nano-conversation.js', 'owner-callbacks'],
  ['remote', 'vite.remote.config.ts', 'dist-remote', 'remote-manifest.json', 'index.html', 'nano-remote.v1'],
  ['graph', 'vite.config.ts', 'dist', 'manifest.json', 'nano-graph.js', 'owner-callbacks'],
];

/** Compare all overlapping inputs, not just the entries or package versions. */
export function commonSources(manifests) {
  const sources = new Map();
  const shared = new Set();
  for (const manifest of manifests) {
    if (!manifest.sourceFiles?.length || sha256(JSON.stringify(manifest.sourceFiles)) !== manifest.sourceTreeSha256) {
      throw new Error('Invalid source fingerprint for ' + manifest.entry);
    }
    const seen = new Set();
    for (const { path, sha256: hash } of manifest.sourceFiles) {
      if (seen.has(path)) throw new Error('Duplicate source in ' + manifest.entry + ': ' + path);
      seen.add(path);
      const existing = sources.get(path);
      if (existing) {
        if (existing.hash !== hash) throw new Error('Different source for ' + existing.entry + ' and ' + manifest.entry + ': ' + path);
        shared.add(path);
      } else {
        sources.set(path, { hash, entry: manifest.entry });
      }
    }
  }
  return { sources, shared };
}

function requireCleanCommit() {
  const revision = git('rev-parse', '--verify', 'HEAD');
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('Build the shared release from a clean commit. Use per-entry builds while developing.');
  }
  return revision;
}

async function release(check) {
  const sourceCommit = requireCleanCommit();
  const tracked = new Set(git('ls-tree', '--full-tree', '-rz', '--name-only', sourceCommit).split('\0'));
  const files = [];
  for (const [name, config, out, file, entry, transport] of surfaces) {
    if (!check) await build({ configFile: join(root, config) });
    const path = join(root, out, file);
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    if (manifest.manifestVersion !== 1 || manifest.package !== '@piui/nano-ui' || manifest.contractVersion !== 1 ||
        manifest.entry !== entry || manifest.transport !== transport || !manifest.artifacts?.some(item => item.path === entry)) {
      throw new Error('Unsupported ' + name + ' build.');
    }
    for (const artifact of manifest.artifacts) {
      if (!artifact.path.split('/').every(part => /^[\w.@-]+$/.test(part) && part !== '.' && part !== '..') ||
          sha256(readFileSync(join(root, out, artifact.path))) !== artifact.sha256) {
        throw new Error('Invalid artifact in ' + name + ': ' + artifact.path);
      }
    }
    files.push({ name, path, manifest });
  }

  const { sources, shared } = commonSources(files.map(item => item.manifest));
  for (const [path, { hash }] of sources) {
    if (!tracked.has(path) || sha256(readFileSync(join(repository, path), 'utf8').replaceAll('\r\n', '\n')) !== hash) {
      throw new Error('Source differs from the checkout: ' + path);
    }
  }
  if (requireCleanCommit() !== sourceCommit) throw new Error('The checkout changed during the build.');

  // A per-surface build never receives a release identity. The three standard
  // importers preserve these fields, so a mixed set can also be detected after import.
  const set = files.map(({ name, manifest }) => {
    const { sourceCommit: _commit, surfaceSetSha256: _hash, ...content } = manifest;
    return { name, content };
  });
  const surfaceSetSha256 = sha256(JSON.stringify({ sourceCommit, set }));
  for (const { name, path, manifest } of files) {
    if (check) {
      if (manifest.sourceCommit !== sourceCommit || manifest.surfaceSetSha256 !== surfaceSetSha256) {
        throw new Error('Unmatched release manifest: ' + name);
      }
    } else {
      writeFileSync(path, JSON.stringify({ ...manifest, sourceCommit, surfaceSetSha256 }, null, 2) + '\n');
    }
  }
  console.log(JSON.stringify({ sourceCommit, surfaceSetSha256, sourceFiles: sources.size, sharedFiles: shared.size }));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--check')) throw new Error('Usage: node surfaces.mjs [--check]');
  await release(args.length === 1);
}
