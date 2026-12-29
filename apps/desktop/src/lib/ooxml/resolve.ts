// Принятие и отклонение правок: перенос resolve_root из office_docx_track.py рантайма Нано.
import { CELL_CHANGES, MOVE_RANGES, REVISIONS, childOf } from './revisions';

const PROPERTY_CHANGES = new Set(['rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'tblPrExChange', 'trPrChange', 'tcPrChange', 'tblGridChange']);
const ADDED = new Set(['ins', 'moveTo']);
const REMOVED = new Set(['del', 'moveFrom']);
const MARKS = new Set([...ADDED, ...REMOVED]);

function elements(root: Element, names: (name: string) => boolean): Element[] {
  return Array.from(root.getElementsByTagNameNS(root.namespaceURI, '*')).filter((node) => names(node.localName));
}

function attached(node: Element, root: Element): boolean {
  for (let current: Element | null = node; current; current = current.parentElement) if (current === root) return true;
  return false;
}

const w = (node: Element, name: string): string | null => node.getAttributeNS(node.namespaceURI, name);

function create(like: Element, name: string): Element {
  return like.ownerDocument.createElementNS(like.namespaceURI, (like.prefix ? `${like.prefix}:` : '') + name);
}

/** Start to end of the move ranges that still hold an undecided moveFrom/moveTo. */
function movedRanges(root: Element): Map<Element, Element> {
  const opened = new Map<string, { side: string; start: Element; inside: number }>();
  const found = new Map<Element, Element>();
  for (const node of elements(root, (name) => name === 'moveFrom' || name === 'moveTo' || MOVE_RANGES.has(name))) {
    const side = node.localName.includes('moveFrom') ? 'From' : 'To';
    const key = `${side}:${w(node, 'id')}`;
    if (node.localName === 'moveFrom' || node.localName === 'moveTo') {
      for (const range of opened.values()) if (range.side === side) range.inside += 1;
    } else if (node.localName.endsWith('Start')) opened.set(key, { side, start: node, inside: 0 });
    else {
      const range = opened.get(key);
      opened.delete(key);
      if (range?.inside) found.set(range.start, node);
    }
  }
  return found;
}

function restoreProperties(change: Element): void {
  const properties = change.parentElement!;
  const previous = Array.from(change.firstElementChild?.children ?? []);
  const keep = Array.from(properties.children).filter((child) => child !== change
    && (MARKS.has(child.localName) || CELL_CHANGES.has(child.localName) || ['rPr', 'sectPr', 'headerReference', 'footerReference'].includes(child.localName)));
  // By the schema marks and header references lead in rPr and sectPr and trail elsewhere.
  const leading = properties.localName === 'rPr' || properties.localName === 'sectPr' ? keep : [];
  properties.replaceChildren(...leading, ...previous, ...keep.filter((child) => !leading.includes(child)));
}

function unwrap(node: Element): void {
  node.before(...Array.from(node.childNodes));
  node.remove();
}

/** Removes a paragraph mark: what is left joins the following paragraph, as in Word. */
function dropParagraph(paragraph: Element): void {
  if (childOf(childOf(paragraph, 'pPr'), 'sectPr')) return;
  const parent = paragraph.parentElement!;
  let following = paragraph.nextElementSibling;
  while (following && following.localName !== 'p' && following.localName !== 'tbl') following = following.nextElementSibling;
  const content = Array.from(paragraph.children).filter((child) => child.localName !== 'pPr');
  if (following?.localName === 'p') {
    const properties = childOf(following, 'pPr');
    const at = properties ? properties.nextSibling : following.firstChild;
    for (const child of content) following.insertBefore(child, at);
  } else {
    const hasContent = Array.from(paragraph.getElementsByTagName('*')).some((node) => ['r', 'fldSimple', 'oMath', 'oMathPara'].includes(node.localName));
    if (hasContent || (parent.localName === 'tc' && Array.from(parent.children).filter((child) => child.localName === 'p').length === 1)) return;
    const previous = paragraph.previousElementSibling;
    if (previous?.localName === 'p') previous.append(...content);
  }
  paragraph.remove();
}

function mergeState(node: Element, accept: boolean): void {
  const properties = node.parentElement!;
  const state = w(node, accept ? 'vMerge' : 'vMergeOrig');
  node.remove();
  childOf(properties, 'vMerge')?.remove();
  if (!state) return;
  const merge = create(properties, 'vMerge');
  merge.setAttributeNS(properties.namespaceURI, `${properties.prefix ? `${properties.prefix}:` : ''}val`, state === 'rest' ? 'restart' : 'continue');
  const before = Array.from(properties.children).find((child) => !['cnfStyle', 'tcW', 'gridSpan', 'hMerge'].includes(child.localName));
  properties.insertBefore(merge, before ?? null);
}

/** Accepts or rejects the revisions `ids` (all of them for `null`) of one story. Returns the ids it met. */
export function resolveRoot(root: Element, accept: boolean, ids: ReadonlySet<string> | null): string[] {
  const nodes = elements(root, (name) => REVISIONS.has(name)).filter((node) => ids === null || ids.has(w(node, 'id') ?? ''));
  const moved = nodes.length ? movedRanges(root) : new Map<Element, Element>();
  const paragraphs: Element[] = [];
  const rows: Element[] = [];
  const found: string[] = [];
  for (const node of nodes) {
    found.push(w(node, 'id') ?? '');
    if (!attached(node, root)) continue;
    const parent = node.parentElement!;
    const name = node.localName;
    if (PROPERTY_CHANGES.has(name)) {
      if (accept) node.remove();
      else restoreProperties(node);
    } else if (CELL_CHANGES.has(name)) {
      const cell = parent.parentElement!;
      if (name === 'cellMerge') mergeState(node, accept);
      else {
        node.remove();
        if (name === (accept ? 'cellDel' : 'cellIns')) cell.remove();
      }
    } else {
      const drop = (accept ? REMOVED : ADDED).has(name);
      if (parent.localName === 'trPr') {
        node.remove();
        if (drop) rows.push(parent.parentElement!);
      } else if (parent.localName === 'rPr' && parent.parentElement?.localName === 'pPr') {
        node.remove();
        if (drop) paragraphs.push(parent.parentElement.parentElement!);
      } else if (drop) node.remove();
      else {
        // Nested deletions that are still undecided stay deletions.
        if (REMOVED.has(name)) {
          for (const item of elements(node, (child) => child === 'delText' || child === 'delInstrText')) {
            let owner = item.parentElement;
            while (owner && !REMOVED.has(owner.localName)) owner = owner.parentElement;
            if (owner !== node) continue;
            const restored = create(item, item.localName === 'delText' ? 't' : 'instrText');
            for (const attribute of Array.from(item.attributes)) restored.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
            restored.append(...Array.from(item.childNodes));
            item.replaceWith(restored);
          }
        }
        unwrap(node);
      }
    }
  }
  for (const row of rows) {
    let table = row.parentElement!;
    while (table.localName !== 'tbl' && table.parentElement) table = table.parentElement;
    row.remove();
    if (!Array.from(table.getElementsByTagNameNS(table.namespaceURI, 'tr')).length) {
      const owner = table.parentElement!;
      table.remove();
      if (owner.localName === 'tc' && !childOf(owner, 'p')) owner.append(create(owner, 'p'));
    }
  }
  for (const paragraph of paragraphs.reverse()) if (attached(paragraph, root)) dropParagraph(paragraph);
  const movesLeft = elements(root, (name) => name === 'moveFrom' || name === 'moveTo').length > 0;
  if (ids === null || (nodes.length && !movesLeft)) {
    for (const node of elements(root, (name) => MOVE_RANGES.has(name))) node.remove();
  } else {
    const left = movedRanges(root);
    for (const [start, end] of moved) {
      if (left.has(start)) continue;
      for (const node of [start, end]) if (attached(node, root)) node.remove();
    }
  }
  return found;
}
