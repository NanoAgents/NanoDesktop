import { botParts, type BotLook } from './bots';
import type { FigureMood, Point } from './stage';

/**
 * Draws the moving part of the stage on one canvas. A look (shape, colour, face,
 * turn) is drawn from its outline once and then only copied, so a hundred bots
 * cost a hundred copies of small pictures a frame. Nothing runs while nobody moves.
 */

export interface Actor extends Point {
  id: string;
  size: number;
  shape: string;
  color: string;
  role: BotLook['role'];
  mood: FigureMood;
  /** How bright it stands; by default its mood says it. */
  light?: number;
}
/** A quadratic curve with work flowing along it. */
export interface Stream { from: Point; bend: Point; to: Point }
interface Parcel { from: Point; to: Point; color: string; bad: boolean; lift: number; start: number; onLand: (() => void) | undefined }
interface Shown { actor: Actor; x: number; y: number; size: number; grown: number; light: number; joyUntil: number; seed: number }

const FPS = 24;
/** Turns from the left to the right; the middle one faces the reader. */
const TURNS = 9;
const FRONT = (TURNS - 1) / 2;
/** The outline box is 100 wide; a turned bot may reach a little over it. */
const MARGIN = 6;
const BOX = 100 + MARGIN * 2;
/** A picture is larger than the place it stands for, as a shape does not fill its box. */
const ROOM = 1.36;
/** Below the middle of a picture, where the feet are. */
const FEET = 0.34;
const EASE_MS = 120;
const JOY_MS = 4_200;
const FLIGHT_MS = 950;
/** Milliseconds a frame may spend on drawing new looks. */
const BUDGET_MS = 4;
const MAX_PICTURES = 300;
const LIGHT: Record<FigureMood, number> = { busy: 1, happy: 1, idle: 0.5, asleep: 0.32 };
const lightOf = (actor: Actor): number => actor.light ?? LIGHT[actor.mood];

export interface Pose { turn: number; shut: boolean; lift: number; sx: number; sy: number }
const STILL: Pose = { turn: FRONT, shut: false, lift: 0, sx: 1, sy: 1 };

const smooth = (value: number): number => {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
};
/** The same number from 0 to 1 for the same pair. */
function noise(seed: number, step: number): number {
  const value = Math.sin(seed * 127.1 + step * 311.7) * 43_758.5453;
  return value - Math.floor(value);
}

/** What a bot does `now` milliseconds in: it bobs over its work, looks around and blinks. */
export function poseAt(mood: FigureMood, seed: number, now: number, joy = false): Pose {
  if (mood === 'asleep') return { ...STILL, shut: true };
  if (mood === 'idle' || (mood === 'happy' && !joy)) return STILL;
  const time = now / 1000 + seed * 7;
  const beat = (time / (joy ? 0.6 : 0.74)) % 1;
  const air = 4 * beat * (1 - beat);
  const land = Math.max(0, 1 - Math.min(beat, 1 - beat) / 0.14);
  const slot = 1.5 + seed * 0.8;
  const step = Math.floor(time / slot);
  const aim = (index: number): number => noise(seed, index) * 2 - 1;
  const turn = aim(step - 1) + (aim(step) - aim(step - 1)) * smooth((time - step * slot) / 0.34);
  return {
    turn: Math.round(FRONT + turn * FRONT),
    shut: (time + seed * 3) % 4.1 < 0.13,
    lift: air * (joy ? 0.16 : 0.055),
    sx: 1 + 0.045 * land,
    sy: 1 - 0.055 * land,
  };
}

export class StagePainter {
  #canvas: HTMLCanvasElement;
  #context: CanvasRenderingContext2D | null;
  #still: () => boolean;
  #shown = new Map<string, Shown>();
  #streams: readonly Stream[] = [];
  #parcels: Parcel[] = [];
  #pictures = new Map<string, HTMLCanvasElement>();
  #width = 0;
  #height = 0;
  #scale = 1;
  #dots = '#888888';
  #asked = -1000;
  #last = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #request = 0;

  constructor(canvas: HTMLCanvasElement, still: () => boolean) {
    this.#canvas = canvas;
    this.#context = canvas.getContext('2d');
    this.#still = still;
  }

  /** The whole stage as it is to look from now on; what changed eases over. */
  show(actors: readonly Actor[], streams: readonly Stream[], width: number, height: number): void {
    const now = performance.now();
    const scale = Math.min(2, window.devicePixelRatio || 1);
    if (width !== this.#width || height !== this.#height || scale !== this.#scale) {
      [this.#width, this.#height, this.#scale] = [width, height, scale];
      this.#canvas.width = Math.round(width * scale);
      this.#canvas.height = Math.round(height * scale);
    }
    // Asking for a style makes the page work it out now, so not at every change of the run.
    if (streams.length && now - this.#asked > 1000) {
      this.#dots = getComputedStyle(this.#canvas).color;
      this.#asked = now;
    }
    this.#streams = streams;
    const first = this.#shown.size === 0;
    const next = new Map<string, Shown>();
    for (const actor of actors) {
      const old = this.#shown.get(actor.id);
      const joy = old && actor.mood === 'happy' && old.actor.mood !== 'happy';
      next.set(actor.id, {
        actor,
        x: old?.x ?? actor.x,
        y: old?.y ?? actor.y,
        size: old?.size ?? actor.size,
        grown: old?.grown ?? (first ? 1 : 0),
        light: old?.light ?? lightOf(actor),
        joyUntil: joy ? now + JOY_MS : (old?.joyUntil ?? 0),
        seed: old?.seed ?? noise(actor.id.length, [...actor.id].reduce((sum, character) => sum * 31 + character.charCodeAt(0), 7) % 9973),
      });
    }
    this.#shown = next;
    this.#wake();
  }

  fly(from: Point, to: Point, color: string | undefined, bad: boolean, index: number, onLand?: () => void): void {
    if (this.#still() || document.hidden) return;
    const lift = Math.min(46, Math.abs(to.x - from.x) * 0.16) * (index % 2 ? 1 : -1);
    this.#parcels.push({ from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, color: color ?? this.#dots, bad, lift, start: performance.now() + index * 45, onLand });
    this.#wake();
  }

  destroy(): void {
    clearTimeout(this.#timer);
    cancelAnimationFrame(this.#request);
    this.#timer = undefined;
    this.#request = 0;
    this.#pictures.clear();
  }

  #wake(): void {
    if (this.#request) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#request = requestAnimationFrame(this.#frame);
  }

  #frame = (now: number): void => {
    this.#request = 0;
    const more = this.#draw(now);
    this.#last = more ? now : 0;
    if (more) this.#timer = setTimeout(() => (this.#request = requestAnimationFrame(this.#frame)), 1000 / FPS - 6);
  };

  /** Draws one frame and says whether the next one would differ. */
  #draw(now: number): boolean {
    const context = this.#context;
    if (!context) return false;
    const still = this.#still();
    const scale = this.#scale;
    const eased = still ? 1 : 1 - Math.exp(-(this.#last ? Math.min(120, now - this.#last) : 1000 / FPS) / EASE_MS);
    const deadline = performance.now() + BUDGET_MS;
    let more = false;

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.clearRect(0, 0, this.#canvas.width, this.#canvas.height);

    if (!still && this.#streams.length) {
      more = true;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.fillStyle = this.#dots;
      for (const { from, bend, to } of this.#streams) {
        for (let dot = 0; dot < 3; dot += 1) {
          const t = (now / 1800 + dot / 3) % 1;
          const s = 1 - t;
          context.globalAlpha = Math.min(1, 5 * t * s);
          context.beginPath();
          context.arc(s * s * from.x + 2 * s * t * bend.x + t * t * to.x, s * s * from.y + 2 * s * t * bend.y + t * t * to.y, 2.1, 0, Math.PI * 2);
          context.fill();
        }
      }
    }

    for (const shown of this.#shown.values()) {
      const { actor } = shown;
      const ease = (value: number, goal: number, near: number): number => {
        if (Math.abs(goal - value) < near) return goal;
        more ||= !still;
        return value + (goal - value) * eased;
      };
      shown.x = ease(shown.x, actor.x, 0.3);
      shown.y = ease(shown.y, actor.y, 0.3);
      shown.size = ease(shown.size, actor.size, 0.2);
      shown.grown = ease(shown.grown, 1, 0.02);
      shown.light = ease(shown.light, lightOf(actor), 0.02);
      const joy = now < shown.joyUntil;
      const pose = still ? poseAt(actor.mood === 'busy' ? 'idle' : actor.mood, shown.seed, 0) : poseAt(actor.mood, shown.seed, now, joy);
      more ||= !still && (joy || actor.mood === 'busy');

      const picture = this.#picture(actor, pose, performance.now() < deadline);
      if (!picture) {
        more = true;
        continue;
      }
      const side = shown.size * ROOM * shown.grown;
      const feet = side * FEET;
      context.globalAlpha = shown.light;
      context.setTransform(scale * pose.sx, 0, 0, scale * pose.sy, shown.x * scale, (shown.y + feet - pose.lift * side) * scale);
      context.drawImage(picture, -side / 2, -side / 2 - feet, side, side);
    }

    if (this.#parcels.length) {
      more = true;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      this.#parcels = this.#parcels.filter((parcel) => {
        const t = (now - parcel.start) / FLIGHT_MS;
        if (t < 0) return true;
        if (t >= 1) {
          parcel.onLand?.();
          return false;
        }
        const along = smooth(t);
        const x = parcel.from.x + (parcel.to.x - parcel.from.x) * along;
        const y = parcel.from.y + (parcel.to.y - parcel.from.y) * along + parcel.lift * Math.sin(Math.PI * along);
        context.fillStyle = parcel.color;
        context.globalAlpha = 0.28 * Math.min(1, 8 * t, 5 * (1 - t));
        context.beginPath();
        context.arc(x, y, 8, 0, Math.PI * 2);
        context.fill();
        context.globalAlpha = Math.min(1, 8 * t, 5 * (1 - t));
        context.beginPath();
        context.arc(x, y, 5, 0, Math.PI * 2);
        context.fill();
        if (parcel.bad) {
          context.strokeStyle = '#e5484d';
          context.lineWidth = 2;
          context.stroke();
        }
        return true;
      });
    }
    return more;
  }

  /** The look from memory, or drawn now if time allows; else the plain one. */
  #picture(actor: Actor, pose: Pose, spare: boolean): HTMLCanvasElement | undefined {
    const pixels = Math.ceil((actor.size * ROOM * this.#scale) / 8) * 8;
    const face = pose.shut ? 'shut' : actor.mood === 'happy' ? 'happy' : 'open';
    const name = (turn: number, kind: string): string => `${actor.shape}|${actor.color}|${actor.role}|${pixels}|${kind}|${turn}`;
    const known = this.#pictures.get(name(pose.turn, face));
    if (known) return known;
    if (!spare) return this.#pictures.get(name(FRONT, face)) ?? this.#pictures.get(name(FRONT, 'open'));
    if (this.#pictures.size >= MAX_PICTURES) this.#pictures.clear();
    const drawn = drawBot({ shape: actor.shape, color: actor.color, role: actor.role, face, turn: (pose.turn - FRONT) / FRONT }, pixels);
    this.#pictures.set(name(pose.turn, face), drawn);
    return drawn;
  }
}

function drawBot(look: BotLook, pixels: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const context = canvas.getContext('2d');
  if (!context) return canvas;
  const zoom = pixels / BOX;
  context.lineCap = context.lineJoin = 'round';
  for (const part of botParts(look)) {
    context.setTransform(zoom, 0, 0, zoom, MARGIN * zoom, MARGIN * zoom);
    context.transform(...part.matrix);
    const path = new Path2D(part.d);
    if (part.fill) {
      context.fillStyle = part.fill;
      context.fill(path, part.evenOdd ? 'evenodd' : 'nonzero');
    }
    if (part.stroke) {
      context.strokeStyle = part.stroke;
      context.lineWidth = part.width ?? 1;
      context.stroke(path);
    }
  }
  return canvas;
}
