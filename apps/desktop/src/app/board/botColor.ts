import { teammateColor } from '../team/TeammateAvatar.svelte';

const known = new Map<string, string>();

/** A teammate's colour as `#rrggbb`: the bots are painted outside CSS, where a theme token means nothing. */
export function solidColor(color: string): string {
  if (/^#[0-9a-f]{6}$/iu.test(color)) return color;
  const theme = document.documentElement.dataset.theme ?? '';
  const key = `${theme}|${color}`;
  const found = known.get(key);
  if (found) return found;
  const probe = document.createElement('span');
  probe.style.color = teammateColor(color);
  document.body.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
  if (!context) return '#8b938f';
  context.fillStyle = computed;
  context.fillRect(0, 0, 1, 1);
  const solid = `#${[...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  known.set(key, solid);
  return solid;
}
