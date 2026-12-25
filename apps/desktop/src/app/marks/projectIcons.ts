/** Colors and icons a person gives to a project: local UI metadata, like every mark (ADR-064, ADR-101). */
export const PROJECT_COLORS = ['black', 'red', 'orange', 'green', 'teal', 'blue', 'purple', 'pink'] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

/** The order new projects take colors in: a vivid one first, black last. */
export const DEFAULT_COLOR_ORDER: readonly ProjectColor[] = ['blue', 'green', 'orange', 'purple', 'pink', 'red', 'teal', 'black'];

/** Every project icon; names and search words live in `projectIconSearch.ts`, which only the picker loads. */
export const PROJECT_ICON_IDS = [
  'folder',
  'money',
  'book',
  'graduation-cap',
  'pencil',
  'feather',
  'braces',
  'terminal',
  'music',
  'popcorn',
  'tools',
  'palette',
  'stethoscope',
  'puzzle',
  'lotus',
  'briefcase',
  'chart',
  'weight',
  'dumbbell',
  'document',
  'scales',
  'globe',
  'plane',
  'key',
  'paw',
  'flask',
  'brain',
  'heart',
  'gift',
  'rocket',
  'lightbulb',
  'target',
  'star',
  'flame',
  'zap',
  'flag',
  'trophy',
  'crown',
  'gem',
  'house',
  'building',
  'landmark',
  'store',
  'shopping-cart',
  'shopping-bag',
  'package',
  'truck',
  'car',
  'bike',
  'ship',
  'map-pin',
  'compass',
  'mountain',
  'leaf',
  'tree',
  'sun',
  'cloud',
  'camera',
  'clapperboard',
  'image',
  'mic',
  'headphones',
  'gamepad',
  'dice',
  'monitor',
  'smartphone',
  'cpu',
  'server',
  'database',
  'bot',
  'bug',
  'shield',
  'lock',
  'mail',
  'message',
  'phone',
  'megaphone',
  'users',
  'calendar',
  'clock',
  'bell',
  'newspaper',
  'languages',
  'calculator',
  'wallet',
  'piggy-bank',
  'hammer',
  'scissors',
  'ruler',
  'microscope',
  'atom',
  'pill',
  'coffee',
  'utensils',
  'shirt',
  'cat',
] as const;

export type ProjectIcon = (typeof PROJECT_ICON_IDS)[number];
export const DEFAULT_ICON: ProjectIcon = 'folder';

export function isProjectColor(value: unknown): value is ProjectColor {
  return (PROJECT_COLORS as readonly unknown[]).includes(value);
}

export function isProjectIcon(value: unknown): value is ProjectIcon {
  return (PROJECT_ICON_IDS as readonly unknown[]).includes(value);
}

/** The color a new project takes: the one the fewest projects use, a tie going to the earlier in the order. */
export function nextProjectColor(used: readonly ProjectColor[]): ProjectColor {
  const counts = new Map<ProjectColor, number>(DEFAULT_COLOR_ORDER.map((color) => [color, 0]));
  for (const color of used) counts.set(color, (counts.get(color) ?? 0) + 1);
  let best: ProjectColor = DEFAULT_COLOR_ORDER[0] ?? 'blue';
  for (const color of DEFAULT_COLOR_ORDER) if ((counts.get(color) ?? 0) < (counts.get(best) ?? 0)) best = color;
  return best;
}
