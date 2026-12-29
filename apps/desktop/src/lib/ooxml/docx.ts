import { OfficePackage, type Relationship } from './package';
import { resolveRoot } from './resolve';
import {
  attributeOf, childOf, collectGroups, mergeGroups, numberRevisions, readComments,
  type ChangeKind, type DocxComment, type RevisionGroup,
} from './revisions';
import { rewriteZip } from './zip';

const MAX_STORY_BYTES = 8 * 1024 * 1024;
const STORIES = new Set(['header', 'footer', 'footnotes', 'endnotes']);
const MAX_DEPTH = 40;
const IMAGE_TYPES: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

export interface Mark {
  key: string;
  kind: ChangeKind;
}

export type DocxInline =
  | {
      type: 'text'; text: string; bold: boolean; italic: boolean; underline: boolean; strike: boolean;
      vertical?: 'super' | 'sub'; change?: Mark; comment?: string;
    }
  | { type: 'image'; path: string; width?: number; alt: string; change?: Mark }
  | { type: 'box'; blocks: DocxBlock[] };

export interface DocxParagraph {
  type: 'p';
  heading: number;
  align?: 'center' | 'right' | 'justify';
  marker?: string;
  level: number;
  inlines: DocxInline[];
  /** The whole paragraph: an inserted or deleted paragraph mark, or a formatting change. */
  change?: Mark;
}
export interface DocxCell {
  span: number;
  blocks: DocxBlock[];
  change?: Mark;
}
export type DocxBlock = DocxParagraph | { type: 'table'; rows: { cells: DocxCell[]; change?: Mark }[]; change?: Mark };

export interface DocxChange extends Omit<RevisionGroup, 'places' | 'pieces'> {
  key: string;
  before: string;
  after: string;
  format: string;
  /** Kinds of the marks this decision covers. */
  kinds: ChangeKind[];
  /** The mark is a paragraph break: joined or split. */
  markKind?: ChangeKind;
}

export interface DocxDocument {
  sections: { name: 'header' | 'body' | 'footer' | 'notes'; blocks: DocxBlock[] }[];
  changes: DocxChange[];
  comments: DocxComment[];
  /** Verified raster images of the package, by entry name. */
  images: Map<string, { type: string; bytes: Uint8Array }>;
}

interface Story {
  path: string;
  type: string;
  xml: XMLDocument;
  original: string;
  relations: Relationship[];
}

const serialize = (xml: XMLDocument): string => new XMLSerializer().serializeToString(xml);

/** The main part first, then the linked stories by part name: the order revisions are numbered in. */
async function loadStories(office: OfficePackage): Promise<Story[]> {
  const main = await office.mainPart();
  const relations = await office.relationships(main);
  const linked = new Map(relations.filter((relation) => STORIES.has(relation.type) && office.entries.has(relation.target))
    .map((relation) => [relation.target, relation.type]));
  const stories: Story[] = [];
  for (const [path, type] of [[main, 'body'] as const, ...[...linked].sort(([a], [b]) => (a < b ? -1 : 1))]) {
    const xml = await office.xml(path, MAX_STORY_BYTES);
    if (!xml) throw new Error('BROKEN_PACKAGE');
    stories.push({ path, type, xml, original: serialize(xml), relations: path === main ? relations : await office.relationships(path) });
  }
  numberRevisions(stories.map((story) => story.xml.documentElement));
  return stories;
}

/** The package with the revisions `ids` (all for `null`) accepted or rejected. */
export async function decideDocx(bytes: Uint8Array, ids: readonly string[] | null, accept: boolean): Promise<Uint8Array> {
  const office = OfficePackage.open(bytes);
  const stories = await loadStories(office);
  const wanted = ids === null ? null : new Set(ids);
  const found = new Set(stories.flatMap((story) => resolveRoot(story.xml.documentElement, accept, wanted)));
  if (found.size === 0 || ids?.some((id) => !found.has(id))) throw new Error('REVISION_NOT_FOUND');
  const replaced = new Map<string, Uint8Array>();
  for (const story of stories) {
    const text = serialize(story.xml);
    if (text === story.original) continue;
    const declared = text.startsWith('<?xml') ? text : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${text}`;
    replaced.set(story.path, new TextEncoder().encode(declared));
  }
  return rewriteZip(office.entries, replaced);
}

interface Style {
  heading: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  list?: { num: string; level: number };
  basedOn?: string;
}

const value = (node: Element | null): string | null => (node ? attributeOf(node, 'val') : null);

function toggle(properties: Element | null, name: string): boolean | undefined {
  const node = childOf(properties, name);
  if (!node) return undefined;
  return !['0', 'false', 'off', 'none'].includes(value(node) ?? '');
}

function listOf(properties: Element | null): { num: string; level: number } | undefined {
  const list = childOf(properties, 'numPr');
  const num = value(childOf(list, 'numId'));
  return num && num !== '0' ? { num, level: Number(value(childOf(list, 'ilvl')) ?? 0) || 0 } : undefined;
}

function readStyles(xml: XMLDocument | undefined): Map<string, Style> {
  const styles = new Map<string, Style>();
  for (const node of xml?.documentElement.children ?? []) {
    if (node.localName !== 'style') continue;
    const paragraph = childOf(node, 'pPr');
    const run = childOf(node, 'rPr');
    const name = value(childOf(node, 'name'))?.toLowerCase() ?? '';
    const outline = value(childOf(paragraph, 'outlineLvl'));
    // Built-in heading names are fixed by the format in every language of Word.
    const named = name === 'title' ? 1 : name.startsWith('heading ') ? Number(name.slice(8)) : 0;
    styles.set(attributeOf(node, 'styleId') ?? '', {
      heading: named || (outline !== null && Number(outline) < 6 ? Number(outline) + 1 : 0),
      bold: toggle(run, 'b'),
      italic: toggle(run, 'i'),
      underline: toggle(run, 'u'),
      strike: toggle(run, 'strike'),
      list: listOf(paragraph),
      basedOn: value(childOf(node, 'basedOn')) ?? undefined,
    });
  }
  return styles;
}

function styleOf(styles: Map<string, Style>, id: string | null): Style {
  const merged: Style = { heading: 0 };
  for (let current = id, step = 0; current && step < 12; step += 1) {
    const style = styles.get(current);
    if (!style) break;
    merged.heading ||= style.heading;
    merged.bold ??= style.bold;
    merged.italic ??= style.italic;
    merged.underline ??= style.underline;
    merged.strike ??= style.strike;
    merged.list ??= style.list;
    current = style.basedOn ?? null;
  }
  return merged;
}

/** `numId:level` to whether the level is numbered (not a bullet). */
function readNumbering(xml: XMLDocument | undefined): Map<string, boolean> {
  const abstracts = new Map<string, Element>();
  const ordered = new Map<string, boolean>();
  for (const node of xml?.documentElement.children ?? []) {
    if (node.localName === 'abstractNum') abstracts.set(attributeOf(node, 'abstractNumId') ?? '', node);
  }
  for (const node of xml?.documentElement.children ?? []) {
    if (node.localName !== 'num') continue;
    for (const level of abstracts.get(value(childOf(node, 'abstractNumId')) ?? '')?.children ?? []) {
      if (level.localName !== 'lvl') continue;
      const format = value(childOf(level, 'numFmt'));
      ordered.set(`${attributeOf(node, 'numId')}:${attributeOf(level, 'ilvl')}`, format !== 'bullet' && format !== 'none');
    }
  }
  return ordered;
}

export async function readDocx(bytes: Uint8Array): Promise<DocxDocument> {
  const office = OfficePackage.open(bytes);
  const stories = await loadStories(office);
  const main = stories[0]!;
  const part = async (type: string): Promise<XMLDocument | undefined> => {
    const relation = main.relations.find((item) => item.type === type);
    return relation ? office.xml(relation.target, MAX_STORY_BYTES) : undefined;
  };
  const styles = readStyles(await part('styles'));
  const numbering = readNumbering(await part('numbering'));
  const comments = readComments(await part('comments'), await part('commentsExtended'));

  const marks = new Map<Element, Mark>();
  const changes: DocxChange[] = mergeGroups(stories.flatMap((story) => collectGroups(story.xml.documentElement))).map((group) => {
    const ids = [...new Set(group.ids)];
    const key = `r${ids[0]}`;
    for (const place of group.places) marks.set(place.node, { key, kind: place.kind });
    const text = (kind: ChangeKind): string => group.pieces.filter((piece) => piece.kind === kind).map((piece) => piece.text)
      .join(group.unit === 'table' || group.unit === 'move' ? '\n' : kind === 'format' ? ' ' : '');
    return {
      key, ids, author: group.author, date: group.date, unit: group.unit, move: group.move, picture: group.picture,
      before: text('delete'), after: text('insert'), format: text('format'),
      kinds: [...new Set(group.places.map((place) => place.kind))],
      markKind: group.unit === 'mark' ? group.places[0]?.kind : undefined,
    };
  });

  const images = new Map<string, { type: string; bytes: Uint8Array }>();
  const counters = new Map<string, number[]>();
  const openComments = new Set<string>();
  let story = main;
  const pending: { path: string; type: string }[] = [];

  const marker = (list: { num: string; level: number }): string => {
    const level = Math.min(Math.max(list.level, 0), 8);
    if (!numbering.get(`${list.num}:${level}`)) return '•';
    const counts = counters.get(list.num) ?? [];
    counts.length = level + 1;
    counts[level] = (counts[level] ?? 0) + 1;
    counters.set(list.num, counts);
    return `${counts[level]}.`;
  };

  const image = (node: Element, change: Mark | undefined): DocxInline | undefined => {
    const all = Array.from(node.getElementsByTagName('*'));
    const blip = all.find((item) => item.localName === 'blip' || item.localName === 'imagedata');
    const id = blip && Array.from(blip.attributes).find((item) => item.localName === 'embed' || item.localName === 'id')?.value;
    const path = story.relations.find((relation) => relation.id === id && relation.type === 'image')?.target;
    if (!path) return undefined;
    const type = IMAGE_TYPES[path.split('.').pop()?.toLowerCase() ?? ''];
    const alt = all.find((item) => item.localName === 'docPr')?.getAttribute('descr') ?? '';
    const emu = Number(all.find((item) => item.localName === 'extent')?.getAttribute('cx'));
    if (type) pending.push({ path, type });
    return { type: 'image', path, alt, change, width: emu > 0 ? Math.round(emu / 9525) : undefined };
  };

  const run = (node: Element, inlines: DocxInline[], base: Style, change: Mark | undefined, depth: number): void => {
    const properties = childOf(node, 'rPr');
    const own = styleOf(styles, value(childOf(properties, 'rStyle')));
    const vertical = value(childOf(properties, 'vertAlign'));
    const mark = marks.get(node) ?? change;
    const push = (text: string): void => {
      inlines.push({
        type: 'text', text, change: mark, comment: [...openComments].at(-1),
        bold: toggle(properties, 'b') ?? own.bold ?? base.bold ?? false,
        italic: toggle(properties, 'i') ?? own.italic ?? base.italic ?? false,
        underline: toggle(properties, 'u') ?? own.underline ?? base.underline ?? false,
        strike: toggle(properties, 'strike') ?? own.strike ?? base.strike ?? false,
        vertical: vertical === 'superscript' ? 'super' : vertical === 'subscript' ? 'sub' : undefined,
      });
    };
    const content = (parent: Element): void => {
      for (const child of parent.children) {
        switch (child.localName) {
          case 't':
          case 'delText': push(child.textContent ?? ''); break;
          case 'tab':
          case 'ptab': push('\t'); break;
          case 'br':
          case 'cr': push('\n'); break;
          case 'noBreakHyphen': push('-'); break;
          case 'footnoteReference':
          case 'endnoteReference': push(`[${attributeOf(child, 'id')}]`); break;
          case 'commentReference': {
            // A comment without a range still needs a place to point at.
            const id = attributeOf(child, 'id') ?? '';
            if (!inlines.some((item) => item.type === 'text' && item.comment === id)) {
              push('\u{1F5E8}');
              const last = inlines.at(-1);
              if (last?.type === 'text') last.comment = id;
            }
            break;
          }
          case 'AlternateContent': {
            const choice = childOf(child, 'Choice') ?? childOf(child, 'Fallback');
            if (choice) content(choice);
            break;
          }
          case 'drawing':
          case 'pict':
          case 'object': {
            const boxes = Array.from(child.getElementsByTagName('*')).filter((item) => item.localName === 'txbxContent');
            if (boxes.length) for (const box of boxes) inlines.push({ type: 'box', blocks: blocks(box, depth + 1) });
            else {
              const found = image(child, mark);
              if (found) inlines.push(found);
            }
            break;
          }
        }
      }
    };
    content(node);
  };

  const inline = (parent: Element, inlines: DocxInline[], base: Style, change: Mark | undefined, depth: number): void => {
    if (depth > MAX_DEPTH) throw new Error('TOO_DEEP');
    for (const child of parent.children) {
      switch (child.localName) {
        case 'pPr':
        case 'rPr': break;
        case 'r': run(child, inlines, base, change, depth); break;
        case 'commentRangeStart': openComments.add(attributeOf(child, 'id') ?? ''); break;
        case 'commentRangeEnd': openComments.delete(attributeOf(child, 'id') ?? ''); break;
        case 'AlternateContent': {
          const choice = childOf(child, 'Choice') ?? childOf(child, 'Fallback');
          if (choice) inline(choice, inlines, base, change, depth + 1);
          break;
        }
        // Revisions, links, fields, content controls and formulas: their text is read in place.
        default:
          if (child.localName === 't') inlines.push({ type: 'text', text: child.textContent ?? '', bold: false, italic: false, underline: false, strike: false, change });
          else inline(child, inlines, base, marks.get(child) ?? change, depth + 1);
      }
    }
  };

  const paragraph = (node: Element, depth: number): DocxParagraph => {
    const properties = childOf(node, 'pPr');
    const style = styleOf(styles, value(childOf(properties, 'pStyle')));
    const list = listOf(properties) ?? style.list;
    const align = value(childOf(properties, 'jc'));
    const inlines: DocxInline[] = [];
    inline(node, inlines, style, undefined, depth);
    return {
      type: 'p', inlines, heading: Math.min(style.heading, 6), change: marks.get(node),
      marker: list && !style.heading ? marker(list) : undefined,
      level: list?.level ?? 0,
      align: align === 'center' ? 'center' : align === 'right' || align === 'end' ? 'right' : align === 'both' ? 'justify' : undefined,
    };
  };

  const blocks = (parent: Element, depth: number): DocxBlock[] => {
    if (depth > MAX_DEPTH) throw new Error('TOO_DEEP');
    const result: DocxBlock[] = [];
    for (const child of parent.children) {
      if (child.localName === 'p') result.push(paragraph(child, depth));
      else if (child.localName === 'tbl') {
        result.push({
          type: 'table', change: marks.get(child),
          rows: rowsOf(child, 'tr').map((row) => ({
            change: marks.get(row),
            cells: rowsOf(row, 'tc').map((cell) => ({
              span: Math.min(Number(value(childOf(childOf(cell, 'tcPr'), 'gridSpan')) ?? 1) || 1, 64),
              change: marks.get(cell),
              blocks: blocks(cell, depth + 1),
            })),
          })),
        });
      } else if (child.localName === 'footnote' || child.localName === 'endnote') {
        if (!attributeOf(child, 'type')) result.push(...blocks(child, depth + 1));
      } else if (child.localName !== 'sectPr') result.push(...blocks(child, depth + 1));
    }
    return result;
  };

  const rowsOf = (parent: Element, name: 'tr' | 'tc'): Element[] => Array.from(parent.children).flatMap((child) => {
    if (child.localName === name) return [child];
    return ['sdt', 'sdtContent', 'customXml'].includes(child.localName) ? rowsOf(child, name) : [];
  });

  const sections: DocxDocument['sections'] = [];
  const order = [['header', 'header'], ['body', 'body'], ['footnotes', 'notes'], ['endnotes', 'notes'], ['footer', 'footer']] as const;
  for (const [type, name] of order) {
    for (const item of stories.filter((candidate) => candidate.type === type)) {
      story = item;
      openComments.clear();
      const root = item.xml.documentElement;
      const found = blocks(type === 'body' ? childOf(root, 'body') ?? root : root, 0);
      if (name === 'body' || found.some((block) => block.type === 'table' || block.inlines.length > 0 || block.change)) sections.push({ name, blocks: found });
    }
  }
  for (const { path, type } of pending) {
    const data = images.has(path) ? undefined : await office.bytes(path);
    if (data) images.set(path, { type, bytes: data });
  }
  return { sections, changes, images, comments: [...comments.values()].filter((comment) => !comment.hidden) };
}
