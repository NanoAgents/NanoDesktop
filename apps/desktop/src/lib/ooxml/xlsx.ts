import { OfficePackage } from './package';

export const MAX_SHEET_ROWS = 100_000;
export const MAX_SHEET_COLUMNS = 256;
const MAX_SHEET_BYTES = 24 * 1024 * 1024;

export interface SheetRef {
  name: string;
  path: string;
}
export interface Sheet {
  /** Sparse rows: index is the row number from 0, then the column. */
  rows: (string[] | undefined)[];
  rowCount: number;
  columnCount: number;
  truncated: boolean;
}
export interface Workbook {
  sheets: SheetRef[];
  sheet(index: number): Promise<Sheet>;
}

const local = (parent: Element | XMLDocument, name: string): Element[] => Array.from(parent.getElementsByTagNameNS('*', name));

/** The text of a shared or inline string; phonetic guides (rPh) are not part of it. */
const richText = (node: Element): string => local(node, 't').filter((text) => text.parentElement?.localName !== 'rPh').map((text) => text.textContent ?? '').join('');

export function columnName(index: number): string {
  let name = '';
  for (let at = index + 1; at > 0; at = Math.floor((at - 1) / 26)) name = String.fromCharCode(65 + ((at - 1) % 26)) + name;
  return name;
}

function columnIndex(reference: string): number {
  let value = 0;
  for (const character of reference) {
    const code = character.charCodeAt(0) - 64;
    if (code < 1 || code > 26) break;
    value = value * 26 + code;
    if (value > 100_000) break;
  }
  return value - 1;
}

type Format = 'number' | 'percent' | 'date';

/** What a number format code displays. Quoted text, escapes and bracketed parts carry no meaning. */
function formatKind(id: number, code: string | undefined): Format {
  if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return 'date';
  if (id === 9 || id === 10) return 'percent';
  if (code === undefined) return 'number';
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '').toLowerCase();
  if (bare.includes('%')) return 'percent';
  return /[ydhs]/.test(bare) ? 'date' : 'number';
}

function display(raw: string, format: Format, date1904: boolean): string {
  const number = Number(raw);
  if (raw === '' || !Number.isFinite(number)) return raw;
  if (format === 'percent') return `${Number((number * 100).toPrecision(12))}%`;
  if (format === 'date') {
    const date = new Date(Math.round((number - (date1904 ? 24_107 : 25_569)) * 86_400_000));
    if (Number.isNaN(date.getTime())) return raw;
    const iso = date.toISOString();
    if (number < 1) return iso.slice(11, 16);
    return number % 1 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
  }
  return String(Number(number.toPrecision(15)));
}

export async function readXlsx(bytes: Uint8Array): Promise<Workbook> {
  const office = OfficePackage.open(bytes);
  const main = await office.mainPart();
  const relations = await office.relationships(main);
  const workbook = await office.xml(main, MAX_SHEET_BYTES);
  if (!workbook) throw new Error('BROKEN_PACKAGE');
  const part = async (type: string): Promise<XMLDocument | undefined> => {
    const relation = relations.find((item) => item.type === type);
    return relation ? office.xml(relation.target, MAX_SHEET_BYTES) : undefined;
  };
  const strings = await part('sharedStrings');
  const shared = strings ? local(strings, 'si').map(richText) : [];
  const styles = await part('styles');
  const codes = new Map(styles ? local(styles, 'numFmt').map((node) => [Number(node.getAttribute('numFmtId')), node.getAttribute('formatCode') ?? '']) : []);
  const cellFormats = styles ? local(styles, 'cellXfs')[0] : undefined;
  const formats: Format[] = cellFormats ? local(cellFormats, 'xf').map((node) => {
    const id = Number(node.getAttribute('numFmtId'));
    return formatKind(id, codes.get(id));
  }) : [];
  const date1904 = ['1', 'true'].includes(local(workbook, 'workbookPr')[0]?.getAttribute('date1904') ?? '');

  const sheets: SheetRef[] = local(workbook, 'sheet').flatMap((node) => {
    const id = Array.from(node.attributes).find((item) => item.localName === 'id' && item.namespaceURI)?.value;
    const path = relations.find((relation) => relation.id === id && relation.type === 'worksheet')?.target;
    return path && node.getAttribute('state') !== 'veryHidden' ? [{ name: node.getAttribute('name') ?? '', path }] : [];
  });
  if (!sheets.length) throw new Error('BROKEN_PACKAGE');

  return {
    sheets,
    async sheet(index) {
      const xml = await office.xml(sheets[index]!.path, MAX_SHEET_BYTES);
      if (!xml) throw new Error('BROKEN_PACKAGE');
      const result: Sheet = { rows: [], rowCount: 0, columnCount: 0, truncated: false };
      let rowNumber = -1;
      for (const row of local(xml, 'row')) {
        const declared = Number(row.getAttribute('r'));
        rowNumber = declared > 0 ? declared - 1 : rowNumber + 1;
        if (rowNumber >= MAX_SHEET_ROWS) {
          result.truncated = true;
          continue;
        }
        let column = -1;
        const cells: string[] = [];
        for (const cell of row.children) {
          const reference = cell.getAttribute('r');
          column = reference ? columnIndex(reference) : column + 1;
          const type = cell.getAttribute('t');
          const raw = local(cell, 'v')[0]?.textContent ?? '';
          const formula = local(cell, 'f')[0]?.textContent ?? '';
          let text: string;
          if (type === 's') text = raw === '' ? '' : (shared[Number(raw)] ?? '');
          else if (type === 'inlineStr') text = richText(cell);
          else if (type === 'b') text = raw === '1' ? 'TRUE' : 'FALSE';
          else if (type === 'str' || type === 'e') text = raw;
          else text = display(raw, formats[Number(cell.getAttribute('s') ?? 0)] ?? 'number', date1904);
          // A workbook written by a program may carry formulas without cached values.
          if (text === '' && formula) text = `=${formula}`;
          if (text === '' || column < 0) continue;
          if (column >= MAX_SHEET_COLUMNS) {
            result.truncated = true;
            continue;
          }
          cells[column] = text;
          result.columnCount = Math.max(result.columnCount, column + 1);
        }
        if (cells.length) {
          result.rows[rowNumber] = cells;
          result.rowCount = Math.max(result.rowCount, rowNumber + 1);
        }
      }
      return result;
    },
  };
}
