/** Plain-text, line-addressed review. All input stays in this component's memory. */
interface Paragraph {
  readonly line: number;
  readonly text: string;
  readonly gap: string;
}

interface Document {
  readonly head: string;
  readonly rows: Paragraph[];
  readonly tail: string;
}

export type ChangeKind = 'added' | 'removed' | 'edited' | 'moved' | 'movedEdited' | 'spacing';
export interface RevisionChange {
  readonly kind: ChangeKind;
  readonly before?: Paragraph;
  readonly after?: Paragraph;
  readonly gapChanged?: boolean;
}
export type Decision = 'keep' | 'take';
export interface RevisionReview {
  readonly changes: readonly RevisionChange[];
  /** Never produce a final draft from undecided changes. */
  finish(choices: readonly (Decision | undefined)[]): string | undefined;
}

// Keep indentation, blank lines and line endings. An empty gap means the first paragraph.
function document(text: string): Document {
  const rows: Paragraph[] = [];
  let head = '';
  let gap = '';
  let line = 0;
  for (const match of text.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)) {
    line++;
    if (!match[1].trim()) {
      gap += match[0];
      continue;
    }
    if (!rows.length) { head = gap; gap = ''; }
    rows.push({ line, text: match[1], gap });
    gap = match[2];
  }
  return { head, rows, tail: gap };
}

// Treat a section number as a useful hint, never as stronger evidence
// than an exact paragraph body under a new number.
function clause(text: string) {
  if (/^\s*\d{1,2}\.\d{1,2}\.\d{4}(?:\s|$)/u.test(text)) return;
  const match = /^\s*((?:(?:статья|пункт|приложение|раздел|article|section|annex)\s+(?:№\s*)?|§\s*)\d+(?:\.\d+)*[.)]?|\d+(?:\.\d+)*[.)]|\d+(?:\.\d+)+|\p{L}\))(?=\s|$)/iu.exec(text);
  if (match) return {
    id: match[1].toLowerCase().replace(/\s+/g, ' '),
    body: text.slice(match[0].length).trim(),
  };
}

function align(left: Paragraph[], right: Paragraph[]): (number | undefined)[] {
  const matches: (number | undefined)[] = Array(right.length).fill(undefined);
  const used = new Set<number>();
  function pair(from: number, to: number) {
    matches[to] = from;
    used.add(from);
  }

  // A key must point at just one unmatched row on both sides. Conflicting
  // clues explicitly leave an addition and a deletion for separate review.
  function byKeys(keys: (text: string) => readonly string[]) {
    function index(rows: Paragraph[], taken: (i: number) => boolean) {
      const ids = new Map<string, number>();
      rows.forEach((row, i) => {
        if (taken(i)) return;
        for (const key of new Set(keys(row.text))) {
          if (key) ids.set(key, ids.has(key) ? -1 : i);
        }
      });
      return ids;
    }
    const old = index(left, i => used.has(i));
    const next = index(right, i => matches[i] !== undefined);
    const proposed = new Map<number, number>();
    const reverse = new Map<number, number>();
    for (const [key, to] of next) {
      const from = old.get(key);
      if (from === undefined || from < 0 || to < 0) continue;
      proposed.set(to, (proposed.get(to) ?? from) === from ? from : -1);
      reverse.set(from, (reverse.get(from) ?? to) === to ? to : -1);
    }
    for (const [to, from] of proposed) if (reverse.get(from) === to) pair(from, to);
  }

  byKeys(text => [text]);
  // Preserve repeated headings and totals near their known neighbours.
  // An unqualified FIFO across the whole document would move the final
  // total into a new section when another total is inserted above it.
  function exact(a: number, until: number, b: number, end: number) {
    const groups = new Map<string, number[]>();
    for (let i = until - 1; i >= a; i--) {
      if (used.has(i)) continue;
      const key = left[i].text;
      const list = groups.get(key) ?? [];
      list.push(i);
      groups.set(key, list);
    }
    for (let i = b; i < end; i++) {
      if (matches[i] !== undefined) continue;
      const from = groups.get(right[i].text)?.pop();
      if (from !== undefined) pair(from, i);
    }
  }
  let a = 0;
  let b = 0;
  for (const end of [...anchors(matches), right.length]) {
    const until = matches[end] ?? left.length;
    exact(a, until, b, end);
    a = until + 1;
    b = end + 1;
  }
  exact(0, left.length, 0, right.length);
  byKeys(text => [clause(text)?.body ?? text.trim()]);
  // The entire ordered word sequence, not a single common preposition,
  // can identify a renumbered clause whose amounts also changed.
  byKeys(text => {
    const words = (clause(text)?.body ?? text).toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
    const connector = /^(?:до|с|со|по|в|во|на|от|к|за|и|не|при|для|без|из|под|через|или|to|at|on|by|for|of|from|in|and|or|up|until)$/u;
    return words.some(word => !connector.test(word)) ? [words.join(' ')] : [];
  });
  byKeys(text => [clause(text)?.id ?? '']);
  byKeys(text => [/^\s*([^:=]+)[:=]/u.exec(text)?.[1]?.trim().toLowerCase() ?? '']);
  if (left.length === 1 && right.length === 1) pair(0, 0);
  return matches;
}

// A longest increasing subsequence keeps the largest set of matches in place.
// A simple insertion therefore never counts as moving all subsequent clauses.
function anchors(matches: (number | undefined)[]): number[] {
  const ends: number[] = [];
  const previous: number[] = [];
  matches.forEach((old, index) => {
    if (old === undefined) return;
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (matches[ends[mid]]! < old) low = mid + 1;
      else high = mid;
    }
    previous[index] = ends[low - 1] ?? -1;
    ends[low] = index;
  });
  const fixed: number[] = [];
  for (let i = ends.at(-1) ?? -1; i >= 0; i = previous[i]) fixed.push(i);
  return fixed.reverse();
}

function spacing(doc: Document): Paragraph {
  return { line: 0, text: visibleSpace(doc.head) + ' […] ' + visibleSpace(doc.tail), gap: '' };
}

export function visibleSpace(text: string): string {
  return text.replaceAll('\r', '␍').replaceAll('\n', '↵').replaceAll('\t', '⇥').replaceAll(' ', '·').replaceAll('\u00a0', '⍽');
}

export function compareRevisions(original: string, revision: string): RevisionReview {
  const first = document(original);
  const second = document(revision);
  const matches = align(first.rows, second.rows);
  const stable = new Set(anchors(matches));
  const changes: RevisionChange[] = [];
  const byOld = new Map<number, number>();
  const byNew = new Map<number, number>();
  const linked = new Set(matches);
  const layout: { keep?: Paragraph; take?: Paragraph; choice?: number }[] = [];
  matches.forEach((from, to) => {
    const before = from === undefined ? undefined : first.rows[from];
    const after = second.rows[to];
    const gapChanged = !!before?.gap && !!after.gap && before.gap !== after.gap;
    const edited = before?.text !== after.text || gapChanged;
    if (stable.has(to) && !edited) return;
    byNew.set(to, changes.length);
    if (from !== undefined) byOld.set(from, changes.length);
    const kind = !before ? 'added' : stable.has(to) ? 'edited' : edited ? 'movedEdited' : 'moved';
    changes.push({ kind, before, after, gapChanged });
  });
  first.rows.forEach((before, index) => {
    if (!linked.has(index)) {
      byOld.set(index, changes.length);
      changes.push({ kind: 'removed', before });
    }
  });

  // Place kept originals, then accepted arrivals in each gap. A move has
  // one decision for both positions and can never duplicate a paragraph.
  let a = 0;
  let b = 0;
  for (let end = 0; end <= matches.length; end++) {
    if (end < matches.length && !stable.has(end)) continue;
    const until = matches[end] ?? first.rows.length;
    while (a < until) layout.push({ choice: byOld.get(a), keep: first.rows[a++] });
    while (b < end) layout.push({ choice: byNew.get(b), take: second.rows[b++] });
    if (end < matches.length) {
      layout.push({ choice: byNew.get(end), keep: first.rows[a++], take: second.rows[b++] });
    }
  }
  const newline = /\r\n?|\n/.exec(original)?.[0] ?? /\r\n?|\n/.exec(revision)?.[0] ?? '\n';
  const edge = changes.length;
  if (first.head !== second.head || first.tail !== second.tail) {
    changes.push({ kind: 'spacing', before: spacing(first), after: spacing(second) });
  }

  return {
    changes,
    finish(choices) {
      if (changes.some((_, i) => choices[i] !== 'take' && choices[i] !== 'keep')) return;
      const edges = choices[edge] === 'take' ? second : first;
      const lines: string[] = [];
      for (const { choice, keep, take } of layout) {
        const row = choice !== undefined && choices[choice] === 'take' ? take : keep;
        if (!row) continue;
        if (lines.length) lines.push(row.gap || take?.gap || keep?.gap || newline);
        lines.push(row.text);
      }
      return edges.head + lines.join('') + edges.tail;
    },
  };
}

export function highlight(text: string, other: string): [string, string, string] {
  if (text === other) return [text, '', ''];
  // Never split a UTF-16 surrogate pair while highlighting an inline edit.
  const from = Array.from(text);
  const to = Array.from(other);
  let start = 0;
  let count = 0;
  while (start < from.length && from[start] === to[start]) start++;
  while (count < Math.min(from.length, to.length) - start
    && from[from.length - 1 - count] === to[to.length - 1 - count]) count++;
  // Highlight the entire word or amount when the shared letters are
  // inside the changed token (e.g. Иванов / Петров or 15 / 17).
  const word = (letter: string | undefined) => !!letter && /[\p{L}\p{M}\p{N}]/u.test(letter);
  while (start && word(from[start - 1]) && (word(from[start]) || word(to[start]))) start--;
  while (count && word(from[from.length - count])
    && (word(from[from.length - count - 1]) || word(to[to.length - count - 1]))) count--;
  const end = from.length - count;
  return [from.slice(0, start).join(''), from.slice(start, end).join(''), from.slice(end).join('')];
}

// These are local hints for manual checking. A user may also list literal
// spellings, one per line, e.g. a surname, account code or contract number.
function facts(text: string, marked: string[]) {
  const date = /(?<!\d)\d+\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|January|February|March|April|May|June|July|August|September|October|November|December)(?:\s+\d+)?/giu;
  const dates: string[] = text.match(date) ?? [];
  const values: string[] = text.replace(date, '…').match(/(?:[$€₽]\s*)?[+\-−]?\d+(?:[ .,\u00a0\u202f:/-]\d+)*(?:\s*\([^()]*\))?(?:\s*[%₽$€]|\s*(?:(?:тыс\.?|млн|млрд)\s+)?\p{L}+\.?)?/giu) ?? [];
  const names: string[] = text.match(/«[^«»]+»|“[^“”]+”|\p{Lu}[\p{L}\p{M}]*(?:[-’']\p{Lu}[\p{L}\p{M}]*)?\.?/gu) ?? [];
  const field = /^\s*(?:[\p{L}][\p{L}\p{N} ./_-]*[:=]|(?:ИНН|КПП|ОГРН|БИК|р\/с|к\/с|ФИО|№)\s*)/iu.test(text);
  return {
    marked: marked.flatMap(term => {
      let count = 0;
      for (let i = text.indexOf(term); i !== -1; i = text.indexOf(term, i + term.length)) count++;
      return count ? [count === 1 ? term : term + ' × ' + count] : [];
    }),
    numbers: [...dates, ...values],
    names,
    field: field ? [text] : [],
  };
}

export type Detail = keyof ReturnType<typeof facts>;

function removed(from: string[], to: string[]): string[] {
  const counts = new Map<string, number>();
  for (const text of to) counts.set(text, (counts.get(text) ?? 0) + 1);
  return from.filter(text => {
    const left = counts.get(text) ?? 0;
    if (!left) return true;
    counts.set(text, left - 1);
    return false;
  });
}

export function reviewDetails(change: RevisionChange, terms: string) {
  if (change.kind === 'spacing') return [];
  const marked = [...new Set(terms.split(/\r\n?|\n/).map(term => term.trim()).filter(Boolean))];
  const first = facts(change.before?.text ?? '', marked);
  const second = facts(change.after?.text ?? '', marked);
  const details = (Object.keys(first) as Detail[]).flatMap<{ key: Detail; old: string[]; next: string[] }>(key => {
    if (key === 'marked') {
      // Show user marks even when they have only moved with their clause.
      return first[key].length || second[key].length ? [{ key, old: first[key], next: second[key] }] : [];
    }
    const old = removed(first[key], second[key]);
    const next = removed(second[key], first[key]);
    if (old.length || next.length) return [{ key, old, next }];
    return first[key].some((value, i) => value !== second[key][i])
      ? [{ key, old: first[key], next: second[key] }] : [];
  });
  // A hand-marked name or account number should appear only once.
  const seen = new Set<string>();
  return details.filter(item => {
    const pair = JSON.stringify([item.old, item.next]);
    if (seen.has(pair)) return false;
    seen.add(pair);
    return true;
  });
}
