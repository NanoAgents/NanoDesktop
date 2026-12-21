import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR_ORDER, PROJECT_COLORS, PROJECT_ICON_IDS, isProjectColor, isProjectIcon, nextProjectColor } from './projectIcons';
import { PROJECT_ICONS, searchProjectIcons } from './projectIconSearch';

const ids = (query: string): string[] => searchProjectIcons(query).map((icon) => icon.id);

describe('project colors and icons', () => {
  it('offers eight colors and the whole set of icons, each named once', () => {
    expect(PROJECT_COLORS).toEqual(['black', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink']);
    expect([...DEFAULT_COLOR_ORDER].sort()).toEqual([...PROJECT_COLORS].sort());
    expect(PROJECT_ICONS).toHaveLength(29);
    expect(PROJECT_ICONS.map((icon) => icon.id)).toEqual([...PROJECT_ICON_IDS]);
    expect(new Set(PROJECT_ICONS.map((icon) => icon.id)).size).toBe(29);
    expect(new Set(PROJECT_ICONS.map((icon) => icon.label)).size).toBe(29);
    for (const icon of PROJECT_ICONS) expect(icon.keywords.trim(), icon.id).not.toBe('');
  });

  it('knows its own ids only', () => {
    expect(isProjectColor('black')).toBe(true);
    expect(isProjectColor('teal')).toBe(false);
    expect(isProjectColor(undefined)).toBe(false);
    expect(isProjectIcon('terminal')).toBe(true);
    expect(isProjectIcon('toString')).toBe(false);
    expect(isProjectIcon(3)).toBe(false);
  });
});

describe('searchProjectIcons', () => {
  it('lists every icon for an empty or blank query', () => {
    expect(ids('')).toHaveLength(29);
    expect(ids('   ')).toHaveLength(29);
  });

  it('matches the English name and English search words, in any case', () => {
    expect(ids('Terminal')).toEqual(['terminal']);
    expect(ids('airplane')).toEqual(['plane']);
    expect(ids('GRADUATION cap')).toEqual(['graduation-cap']);
    expect(ids('flight')).toEqual(['plane']);
    expect(ids('{}')).toEqual(['braces']);
  });

  it('matches Russian words, with е for ё', () => {
    expect(ids('гиря')).toEqual(['weight']);
    expect(ids('Терминал')).toEqual(['terminal']);
    expect(ids('самолет')).toEqual(['plane']);
    expect(ids('самолёт')).toEqual(['plane']);
    expect(ids('шапка')).toEqual(['graduation-cap']);
    expect(ids('лапа')).toEqual(['paw']);
  });

  it('needs every word typed and shows nothing for a stranger', () => {
    expect(ids('graduation pencil')).toEqual([]);
    expect(ids('zzzz')).toEqual([]);
  });
});

describe('nextProjectColor', () => {
  it('starts with a vivid color and walks the order', () => {
    expect(nextProjectColor([])).toBe('blue');
    expect(nextProjectColor(['blue'])).toBe('green');
    expect(nextProjectColor(['blue', 'green', 'orange'])).toBe('purple');
  });

  it('takes the color the fewest projects use, black last', () => {
    expect(nextProjectColor(['blue', 'green', 'orange', 'purple', 'pink', 'red', 'yellow'])).toBe('black');
    expect(nextProjectColor(PROJECT_COLORS)).toBe('blue');
    expect(nextProjectColor([...PROJECT_COLORS, 'blue', 'green'])).toBe('orange');
    expect(nextProjectColor(['blue', 'blue', 'green'])).toBe('orange');
  });
});
