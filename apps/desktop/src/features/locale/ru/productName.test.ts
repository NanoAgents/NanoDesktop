import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GATE_WORDS } from '../../../../../../packages/nano-ui/src/remote/gateCopy';
import { legacyRu } from '../legacyRu';
import { russianUi } from '../russianUi';
import { shellRu } from '../shellRu';

type Catalog = Readonly<Record<string, string>>;

/**
 * The brand is «Нано» in Russian copy, the app is «Нано для компьютера», in a sentence
 * «приложение Нано». The Latin spelling and the half-English «Нано Десктоп» are out.
 */
const LATIN = /\bnano\b|нано[\s-]*(desktop|десктоп)/i;

/** Sources of a directory, tests left out, as paths relative to it. */
const sources = (directory: URL, pattern: RegExp): string[] =>
  readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .map((name) => name.replaceAll('\\', '/'))
    .filter((name) => pattern.test(name) && !/\.test\.ts$|(^|\/)tests?(\.rs$|\/)|_tests\.rs$/.test(name));

describe('Russian copy writes the brand in Russian', () => {
  it('has no Latin «Nano» in any catalog value', async () => {
    const catalogs: [string, Catalog][] = [
      ['shellRu.ts', shellRu],
      ['legacyRu.ts', legacyRu],
      ['russianUi.ts', russianUi],
      ['gateCopy.ts', GATE_WORDS.ru as unknown as Catalog],
    ];
    const names = readdirSync(new URL('./', import.meta.url))
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    for (const name of names) {
      const module = (await import(/* @vite-ignore */ `./${name.slice(0, -'.ts'.length)}`)) as Record<string, unknown>;
      for (const value of Object.values(module)) {
        if (value !== null && typeof value === 'object') catalogs.push([`ru/${name}`, value as Catalog]);
      }
    }
    const offenders = catalogs.flatMap(([source, catalog]) =>
      Object.entries(catalog)
        .filter(([, value]) => LATIN.test(value))
        .map(([key, value]) => `${source}: ${key} -> ${value}`),
    );
    expect(offenders).toEqual([]);
  });

  it('translates every interface string that carries the brand', async () => {
    const { lookupRussian } = await import('../ruCatalog');
    const source = new URL('../../../', import.meta.url);
    const offenders = sources(source, /\.(svelte|ts)$/)
      .filter((name) => !/^(features\/locale|host-api\/lab)\//.test(name))
      .flatMap((name) =>
        [...readFileSync(new URL(name, source), 'utf8').matchAll(/\$?\bt\(\s*'((?:[^'\\\n]|\\.)*\bNano\b(?:[^'\\\n]|\\.)*)'/g)]
          .map((match) => match[1]!.replaceAll("\\'", "'"))
          .filter((key) => {
            const value = lookupRussian(key);
            return value === undefined || LATIN.test(value);
          })
          .map((key) => `${name}: ${key}`),
      );
    expect(offenders).toEqual([]);
  });

  // Catalogs that are not exported, inline copy and the native strings of the Rust host.
  it('has no Latin «Nano» in any other Russian literal', () => {
    const roots = [
      new URL('../../../', import.meta.url),
      new URL('../../../../../../packages/nano-ui/src/', import.meta.url),
      new URL('../../../../src-tauri/src/', import.meta.url),
    ];
    const offenders = roots.flatMap((root) =>
      sources(root, /\.(svelte|ts|rs)$/).flatMap((name) => {
        const text = readFileSync(new URL(name, root), 'utf8');
        const literals = name.endsWith('.rs')
          ? text.replace(/'\\?"'/g, '').match(/"(?:[^"\\]|\\[\s\S])*"/g)
          : text.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g);
        return (literals ?? [])
          .filter((literal) => /[а-яё]/i.test(literal) && !literal.includes('\\p{L}') && LATIN.test(literal))
          .map((literal) => `${name}: ${literal}`);
      }),
    );
    expect(offenders).toEqual([]);
  });
});
