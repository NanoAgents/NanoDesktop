import { avatarFrame, type AvatarStateDefinition } from 'open-bot-avatar';
import type { SwarmModelV2, SwarmRecipeV2, SwarmSpeakerV2 } from '../../../../../contracts/swarm-v2';
import { BOT_SHAPES } from './botShapes';
import { shapesFor } from './modelLooks';

/** The shape of a model: the same in every role, in the feed and on the stage. The colour is the harness. */
export type Cast = (harness: string, modelName: string | undefined) => string;

/** Two models of one swarm never share a shape while shapes last. */
export function castOf(recipe: SwarmRecipeV2): Cast {
  const key = (harness: string, modelName: string | undefined): string => modelName?.toLowerCase() ?? `:${harness}`;
  const shapes = new Map<string, string>();
  const rows: SwarmModelV2[] = [...(recipe.lead ? [recipe.lead] : []), ...recipe.work, ...recipe.strong, ...recipe.check];
  for (const row of rows) {
    const id = key(row.harness, row.model?.name);
    if (shapes.has(id)) continue;
    const taken = new Set(shapes.values());
    const fit = shapesFor(row.harness, row.model?.name);
    shapes.set(id, fit.find((shape) => !taken.has(shape)) ?? fit[0] ?? 'circle');
  }
  return (harness, modelName) => shapes.get(key(harness, modelName)) ?? shapesFor(harness, modelName)[0] ?? 'circle';
}

type Affine = readonly [number, number, number, number, number, number];

/** One stroke of a drawing, back to front, in a box of 100 by 100. */
export interface Part {
  d: string;
  matrix: Affine;
  fill?: string;
  evenOdd?: boolean;
  stroke?: string;
  width?: number;
}

export interface BotLook {
  shape: string;
  color: string;
  /** A lead wears a crown, a reviewer glasses. */
  role: SwarmSpeakerV2['role'];
  face: 'open' | 'shut' | 'happy';
  /** From -1, to the left, to 1. */
  turn: number;
}

const INK = '#151515';
const GOLD = '#ffc53d';
const TURN = 0.4;
/** The resting view of the library looks a little to the left. */
const AHEAD = 0.2;
const SHUT: AvatarStateDefinition = { id: 'shut', pose: (context) => ({ ...context.rest(), blink: 1 }) };
/** Makes room above the head for the crown. */
const CROWNED: Affine = [0.82, 0, 0, 0.82, 9, 17];

const after = (a: Affine, b: Affine): Affine => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
const round = (x: number, y: number, r: number): string => `M${x - r} ${y}A${r} ${r} 0 1 1 ${x + r} ${y}A${r} ${r} 0 1 1 ${x - r} ${y}Z`;

/** The strokes of a bot; empty for a shape nobody drew. */
export function botParts({ shape, color, role, face, turn }: BotLook): Part[] {
  const definition = BOT_SHAPES.get(shape);
  if (!definition) return [];
  const frame = avatarFrame(definition, {
    color,
    reducedMotion: true,
    view: { yaw: AHEAD + turn * TURN, pitch: 0 },
    gaze: { x: turn, y: 0.2, weight: 0.8 },
    ...(face === 'shut' ? { state: SHUT } : face === 'happy' ? { mood: 'happy' } : {}),
  });
  const root: Affine = role === 'lead' ? after(CROWNED, frame.root) : frame.root;
  const outlines = new Map(frame.paths.map((path) => [path.id, path]));
  const body: Part[] = [];
  const lenses: Part[] = [];
  const eyes: Part[] = [];
  let top = 100;
  for (const item of frame.shapes) {
    if (item.kind === 'ribbon') continue;
    const matrix = after(root, item.matrix);
    if (item.kind === 'slice') {
      const outline = outlines.get(item.path);
      if (!outline) continue;
      top = Math.min(top, matrix[3] * outline.box.y + matrix[5]);
      body.push({ d: outline.d, matrix, fill: color, evenOdd: outline.evenOdd });
      continue;
    }
    const { mark } = item;
    if (role === 'check') {
      // Glasses: wide white lenses with a small pupil, or a closed lid.
      const { x, y, spacing } = definition.eyes;
      const side = item.key === 'eye-0' ? -1 : 1;
      const middle = x + side * (spacing / 2 + 2.6);
      lenses.push({ d: `${round(middle, y, 10.4)}M${x} ${y}H${x + side * 3}`, matrix, fill: '#ffffff', stroke: INK, width: 2.6 });
      if (face === 'open') eyes.push({ d: round(middle + turn * 3, y + 1, 4.4), matrix, fill: INK });
      else eyes.push({ d: `M${middle - 5} ${y + 1.5}Q${middle} ${y + (face === 'happy' ? -6 : 5)} ${middle + 5} ${y + 1.5}`, matrix, stroke: INK, width: 3.4 });
    } else if (mark.shape === 'arc') eyes.push({ d: mark.d, matrix, stroke: INK, width: mark.strokeWidth });
    else if (mark.shape === 'pill') {
      const r = mark.radius;
      eyes.push({ d: `M${mark.x} ${mark.y + r}a${r} ${r} 0 0 1 ${2 * r} 0v${mark.height - 2 * r}a${r} ${r} 0 0 1 ${-2 * r} 0Z`, matrix, fill: INK });
    } else eyes.push({ d: mark.d, matrix, fill: INK });
  }
  return [...body, ...lenses, ...eyes, ...(role === 'lead' ? [crown(definition.eyes.x * 0.82 + 9 + turn * 3, top)] : [])];
}

function crown(x: number, top: number): Part {
  const y = Math.max(22, top + 4);
  return { d: 'M-17 0L-20 -19L-9.5 -10L0 -23L9.5 -10L20 -19L17 0Q0 4 -17 0Z', matrix: [1, 0, 0, 1, x, y], fill: GOLD, stroke: INK, width: 2.6 };
}

const portraits = new Map<string, string>();

/** A still picture as an address for `<img>`: one per look, however many rows show it. */
export function portrait(look: Omit<BotLook, 'turn'>): string {
  const key = `${look.shape}|${look.color}|${look.role}|${look.face}`;
  const known = portraits.get(key);
  if (known !== undefined) return known;
  const paint = (part: Part): string => [`fill="${part.fill ?? 'none'}"${part.evenOdd ? ' fill-rule="evenodd"' : ''}`, part.stroke ? `stroke="${part.stroke}" stroke-width="${part.width}" stroke-linecap="round" stroke-linejoin="round"` : ''].join(' ');
  const strokes = botParts({ ...look, turn: 0 }).map((part) => `<path d="${part.d}" transform="matrix(${part.matrix.join(' ')})" ${paint(part)}/>`).join('');
  const address = URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">${strokes}</svg>`], { type: 'image/svg+xml' }));
  portraits.set(key, address);
  return address;
}
