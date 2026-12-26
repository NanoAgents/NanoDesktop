import type { TimelineBlock } from '../../host-api/types';

type Translate = (key: string, values?: (string | number)[]) => string;

/** Where an answer to the swarm starts (`crates/piui-swarm/src/prompt.rs`), with the fence around it. */
const START = /(?:```(?:json)?\s*)?\{\s*"(?:tasks|reply|pass)"\s*:/u;

interface Parsed {
  value: Record<string, unknown>;
  /** Index after the object; the text's end while it is still arriving. */
  end: number;
}

function record(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The object at the start of `text`. One that is still arriving is closed after its last whole string or bracket. */
function parseObject(text: string): Parsed | undefined {
  const open: string[] = [];
  /** Ends of the parts read so far with the brackets open there, the newest last. */
  const stops: { at: number; close: string }[] = [];
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '\\') index += 1;
      else if (char === '"') quoted = false;
      if (quoted || char !== '"') continue;
    } else if (char === '"') {
      quoted = true;
      continue;
    } else if (char === '{' || char === '[') {
      open.push(char === '{' ? '}' : ']');
    } else if (char === '}' || char === ']') {
      if (open.pop() !== char) return undefined;
      if (open.length === 0) {
        const value = record(text.slice(0, index + 1));
        return value && { value, end: index + 1 };
      }
    } else continue;
    stops.push({ at: index + 1, close: [...open].reverse().join('') });
    if (stops.length > 4) stops.shift();
  }
  // The reply reads as it is written, so its open string is closed first.
  if (quoted) {
    const value = record(`${text.replace(/\\(?:u[0-9a-f]{0,3})?$/iu, '')}"${[...open].reverse().join('')}`);
    if (value) return { value, end: text.length };
  }
  for (const stop of stops.reverse()) {
    const value = record(text.slice(0, stop.at) + stop.close);
    if (value) return { value, end: text.length };
  }
  return undefined;
}

/** A title is one line of plain text, whatever marks it holds. */
const plain = (text: string): string => text.replace(/\s+/gu, ' ').trim().replace(/[\\`*_[\]<>#|~]/gu, '\\$&');

function taskTitles(tasks: unknown): string[] {
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((task: unknown) => {
    if (typeof task !== 'object' || task === null) return [];
    const { title, items } = task as { title?: unknown; items?: unknown };
    if (typeof title !== 'string' || !title.trim()) return [];
    const each = Array.isArray(items) ? items.filter((item): item is string => typeof item === 'string') : [];
    return each.length ? each.map((item) => title.replaceAll('{item}', item)) : [title];
  });
}

/**
 * What an agent of a swarm says, without the JSON the swarm reads it by: the
 * lead's words and the names of the tasks it gives out (a task opens with its
 * whole assignment), a reviewer's decision. Anything else is shown as written.
 */
export function readableAnswer(text: string, t: Translate): string {
  const start = START.exec(text);
  if (!start) return text;
  const from = text.indexOf('{', start.index);
  const parsed = parseObject(text.slice(from));
  if (!parsed) return text;
  const { reply, tasks, pass, reason } = parsed.value;
  const said: string[] = [];
  if (typeof reply === 'string') said.push(reply.trim());
  const titles = taskTitles(tasks);
  if (titles.length) said.push(titles.map((title, index) => `${index + 1}. ${plain(title)}`).join('\n'));
  if (pass === true) said.push(t('Accepted'));
  if (pass === false && typeof reason === 'string') said.push(reason.trim());
  const after = text.slice(from + parsed.end).replace(/^\s*```/u, '');
  return [text.slice(0, start.index).trim(), ...said, after.trim()].filter(Boolean).join('\n\n');
}

const read = new WeakMap<TimelineBlock, { t: Translate; block: TimelineBlock }>();

/** The blocks of a swarm agent's chat with readable answers. An unchanged block keeps its object. */
export function readableBlocks(blocks: readonly TimelineBlock[], t: Translate): TimelineBlock[] {
  return blocks.map((block) => {
    if (block.kind !== 'assistant' || !block.text) return block;
    const known = read.get(block);
    if (known?.t === t) return known.block;
    const text = readableAnswer(block.text, t);
    const shown = text === block.text ? block : { ...block, text };
    read.set(block, { t, block: shown });
    return shown;
  });
}
