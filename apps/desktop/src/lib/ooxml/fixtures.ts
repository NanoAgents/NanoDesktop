/** Synthetic Office files of the UI Lab and the tests. */
import { packStored } from './zip';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships';

const relationships = (items: readonly [string, string, string, boolean?][]): string =>
  `<Relationships xmlns="${PACKAGE}">${items.map(([id, type, target, external]) =>
    `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;

export function docxFixture(body: string, parts: Readonly<Record<string, string>> = {}): Uint8Array {
  return packStored({
    '_rels/.rels': relationships([['rId1', 'officeDocument', 'word/document.xml']]),
    'word/_rels/document.xml.rels': relationships([['rId2', 'comments', 'comments.xml'], ['rId3', 'hyperlink', 'https://example.com/', true]]),
    'word/document.xml': `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`,
    'word/comments.xml': `<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="Мария"><w:p><w:r><w:t>Уточните срок</w:t></w:r></w:p></w:comment></w:comments>`,
    ...parts,
  });
}

const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const gone = (text: string): string => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;

/** A replacement, a move, one id shared by two authors and a revision inside a link. */
export const DEMO_DOCX_BODY = [
  `<w:p>${run('Договор')}</w:p>`,
  `<w:p>${run('Срок ')}<w:del w:id="1" w:author="Анна">${gone('30')}</w:del><w:ins w:id="2" w:author="Анна">${run('45')}</w:ins>`
    + `<w:commentRangeStart w:id="0"/>${run(' дней')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
  `<w:p><w:moveFromRangeStart w:id="3" w:name="move1"/><w:moveFrom w:id="4" w:author="Борис">${run('Переносимый пункт')}</w:moveFrom><w:moveFromRangeEnd w:id="3"/>${run('.')}</w:p>`,
  `<w:p>${run('Итог: ')}<w:moveToRangeStart w:id="5" w:name="move1"/><w:moveTo w:id="6" w:author="Борис">${run('Переносимый пункт')}</w:moveTo><w:moveToRangeEnd w:id="5"/></w:p>`,
  `<w:p><w:ins w:id="7" w:author="Вера">${run('Новое условие. ')}</w:ins>${run('Текст. ')}<w:del w:id="7" w:author="Глеб">${gone('Старое условие.')}</w:del></w:p>`,
  `<w:p>${run('См. ')}<w:hyperlink r:id="rId3">${run('сайт')}<w:ins w:id="8" w:author="Дина">${run(' компании')}</w:ins></w:hyperlink></w:p>`,
].join('');

export const demoDocx = (): Uint8Array => docxFixture(DEMO_DOCX_BODY);

export function demoXlsx(rows = 2_000): Uint8Array {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const cell = (ref: string, text: string): string => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const sheet = (content: string): string => `<worksheet xmlns="${main}"><sheetData>${content}</sheetData></worksheet>`;
  return packStored({
    '_rels/.rels': relationships([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/_rels/workbook.xml.rels': relationships([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'worksheet', 'worksheets/sheet2.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${R}"><sheets><sheet name="Смета" sheetId="1" r:id="rId1"/><sheet name="Итоги" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/worksheets/sheet1.xml': sheet(Array.from({ length: rows }, (_, index) =>
      `<row r="${index + 1}">${cell(`A${index + 1}`, `Позиция ${index + 1}`)}<c r="B${index + 1}"><v>${(index + 1) * 10}</v></c></row>`).join('')),
    'xl/worksheets/sheet2.xml': sheet(`<row r="1">${cell('A1', 'Всего')}<c r="B1"><f>SUM(Смета!B:B)</f></c></row>`),
  });
}
