import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GATE_WORDS } from '../../../../../../packages/nano-ui/src/remote/gateCopy';
import { legacyRu } from '../legacyRu';
import { russianUi } from '../russianUi';
import { shellRu } from '../shellRu';

type Catalog = Readonly<Record<string, string>>;

/** Half English, half Russian: the app is «Нано для компьютера», in a sentence «приложение Нано». */
const MIXED = /(nano|нано)[\s-]*(desktop|десктоп)/i;

describe('Russian copy names the app in Russian', () => {
  it('has no «Nano Desktop» or «Нано Десктоп» in any catalog value', async () => {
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
        .filter(([, value]) => MIXED.test(value))
        .map(([key, value]) => `${source}: ${key} -> ${value}`),
    );
    expect(offenders).toEqual([]);
  });

  it('translates every interface string that carries the English name', async () => {
    const { lookupRussian } = await import('../ruCatalog');
    const source = new URL('../../../', import.meta.url);
    const files = readdirSync(source, { recursive: true, encoding: 'utf8' })
      .map((name) => name.replaceAll('\\', '/'))
      .filter((name) => /\.(svelte|ts)$/.test(name) && !/\.test\.ts$|^features\/locale\/|^host-api\/lab\//.test(name));
    const { readFileSync } = await import('node:fs');
    const offenders = files.flatMap((name) =>
      [...readFileSync(new URL(name, source), 'utf8').matchAll(/\$?\bt\(\s*'((?:[^'\\\n]|\\.)*Nano Desktop(?:[^'\\\n]|\\.)*)'/g)]
        .map((match) => match[1]!.replaceAll("\\'", "'"))
        .filter((key) => {
          const value = lookupRussian(key);
          return value === undefined || MIXED.test(value);
        })
        .map((key) => `${name}: ${key}`),
    );
    expect(offenders).toEqual([]);
  });
});
