/** Colors and icons a person gives to a project: local UI metadata, like every mark (ADR-064, ADR-101). */
export const PROJECT_COLORS = ['black', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

/** The order new projects take colors in: a vivid one first, black last. */
export const DEFAULT_COLOR_ORDER: readonly ProjectColor[] = ['blue', 'green', 'orange', 'purple', 'pink', 'red', 'yellow', 'black'];

export interface ProjectIconInfo {
  readonly id: string;
  /** English name: the label and the first thing a search matches. */
  readonly label: string;
  /** Search words in English and Russian. Data for the search, never shown. */
  readonly keywords: string;
}

const ICONS = [
  { id: 'folder', label: 'Folder', keywords: 'directory project папка каталог проект' },
  { id: 'money', label: 'Money', keywords: 'cash finance budget banknote деньги финансы бюджет наличные' },
  { id: 'book', label: 'Book', keywords: 'read docs library книга чтение документация библиотека' },
  { id: 'graduation-cap', label: 'Graduation cap', keywords: 'education study school university learning шапка выпускника учёба учеба школа университет обучение' },
  { id: 'pencil', label: 'Pencil', keywords: 'edit draw write карандаш правка рисовать' },
  { id: 'feather', label: 'Feather', keywords: 'quill write blog перо писать блог' },
  { id: 'braces', label: 'Braces', keywords: 'code json curly brackets {} скобки код' },
  { id: 'terminal', label: 'Terminal', keywords: 'shell console command cli терминал консоль командная строка' },
  { id: 'music', label: 'Music note', keywords: 'note song audio sound нота музыка песня звук' },
  { id: 'popcorn', label: 'Popcorn', keywords: 'movie film cinema snack попкорн кино фильм' },
  { id: 'tools', label: 'Tools', keywords: 'wrench repair settings fix инструменты гаечный ключ ремонт настройки' },
  { id: 'palette', label: 'Palette', keywords: 'art paint design colors палитра краски дизайн искусство' },
  { id: 'stethoscope', label: 'Stethoscope', keywords: 'medicine doctor health medical стетоскоп медицина врач здоровье' },
  { id: 'puzzle', label: 'Puzzle', keywords: 'piece plugin game пазл головоломка плагин' },
  { id: 'lotus', label: 'Lotus', keywords: 'flower yoga calm zen wellness лотос цветок йога' },
  { id: 'briefcase', label: 'Briefcase', keywords: 'portfolio work business job портфель работа бизнес' },
  { id: 'chart', label: 'Chart', keywords: 'graph analytics growth statistics report график диаграмма аналитика рост статистика отчёт отчет' },
  { id: 'weight', label: 'Weight', keywords: 'kettlebell heavy гиря вес' },
  { id: 'dumbbell', label: 'Dumbbell', keywords: 'gym fitness sport workout гантель спорт зал фитнес тренировка' },
  { id: 'document', label: 'Document', keywords: 'file text page paper notes документ файл текст страница заметки' },
  { id: 'scales', label: 'Scales', keywords: 'balance law justice legal весы закон право юрист' },
  { id: 'globe', label: 'Globe', keywords: 'world web internet earth site глобус мир сайт интернет земля' },
  { id: 'plane', label: 'Airplane', keywords: 'flight travel trip самолёт самолет полёт полет путешествие поездка' },
  { id: 'key', label: 'Access key', keywords: 'password access secret security ключ пароль доступ секрет' },
  { id: 'paw', label: 'Paw', keywords: 'pet animal dog cat лапа питомец животное собака кошка' },
  { id: 'flask', label: 'Flask', keywords: 'science lab chemistry experiment колба наука лаборатория химия эксперимент' },
  { id: 'brain', label: 'Brain', keywords: 'mind ai think idea мозг разум ум ии мысль идея' },
  { id: 'heart', label: 'Heart', keywords: 'love like favorite сердце любовь избранное' },
  { id: 'gift', label: 'Gift', keywords: 'present birthday подарок праздник' },
] as const satisfies readonly ProjectIconInfo[];

export type ProjectIcon = (typeof ICONS)[number]['id'];
export const PROJECT_ICONS: readonly (ProjectIconInfo & { readonly id: ProjectIcon })[] = ICONS;
export const DEFAULT_ICON: ProjectIcon = 'folder';

export function isProjectColor(value: unknown): value is ProjectColor {
  return (PROJECT_COLORS as readonly unknown[]).includes(value);
}

export function isProjectIcon(value: unknown): value is ProjectIcon {
  return typeof value === 'string' && PROJECT_ICONS.some((icon) => icon.id === value);
}

const fold = (text: string): string => text.toLowerCase().replaceAll('ё', 'е');

/** Icons whose name or search words contain every word typed; all of them for an empty query. */
export function searchProjectIcons(query: string): readonly (ProjectIconInfo & { readonly id: ProjectIcon })[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return PROJECT_ICONS;
  return PROJECT_ICONS.filter((icon) => {
    const text = fold(`${icon.label} ${icon.id} ${icon.keywords}`);
    return words.every((word) => text.includes(word));
  });
}

/** The color a new project takes: the one the fewest projects use, a tie going to the earlier in the order. */
export function nextProjectColor(used: readonly ProjectColor[]): ProjectColor {
  const counts = new Map<ProjectColor, number>(DEFAULT_COLOR_ORDER.map((color) => [color, 0]));
  for (const color of used) counts.set(color, (counts.get(color) ?? 0) + 1);
  let best: ProjectColor = DEFAULT_COLOR_ORDER[0] ?? 'blue';
  for (const color of DEFAULT_COLOR_ORDER) if ((counts.get(color) ?? 0) < (counts.get(best) ?? 0)) best = color;
  return best;
}
