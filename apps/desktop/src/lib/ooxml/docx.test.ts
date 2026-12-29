// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { demoDocx, demoXlsx, docxFixture } from './fixtures';
import { decideDocx, readDocx, type DocxBlock, type DocxDocument, type DocxInline } from './docx';
import { OfficePackage } from './package';
import { readXlsx } from './xlsx';

const inlines = (blocks: DocxBlock[]): DocxInline[] => blocks.flatMap((block) => (block.type === 'p'
  ? block.inlines
  : block.rows.flatMap((row) => row.cells.flatMap((cell) => inlines(cell.blocks)))));

function paragraphs(document: DocxDocument): string[] {
  const body = document.sections.find((section) => section.name === 'body')!;
  return body.blocks.map((block) => inlines([block]).map((item) => (item.type === 'text' ? item.text : '')).join('').replace('\u{1F5E8}', ''));
}

const byAuthor = async (bytes: Uint8Array, author: string): Promise<string[]> =>
  (await readDocx(bytes)).changes.find((change) => change.author === author)!.ids;

describe('tracked changes of a docx', () => {
  it('numbers every revision like the runtime: a shared id gets a new number', async () => {
    const document = await readDocx(demoDocx());
    expect(document.changes.map((change) => [change.author, change.ids])).toEqual([
      ['Анна', ['1', '2']],
      ['Борис', ['4', '6']],
      ['Вера', ['7']],
      ['Глеб', ['9']],
      ['Дина', ['8']],
    ]);
    expect(document.changes[0]).toMatchObject({ before: '30', after: '45' });
    expect(document.changes[1]).toMatchObject({ unit: 'move' });
    expect(document.comments.map((comment) => comment.text)).toEqual(['Уточните срок']);
  });

  it('shows moved text and revisions inside links', async () => {
    const text = paragraphs(await readDocx(demoDocx()));
    expect(text[2]).toBe('Переносимый пункт.');
    expect(text[3]).toBe('Итог: Переносимый пункт');
    expect(text[5]).toBe('См. сайт компании');
  });

  it.each([
    [true, 'Срок 45 дней'],
    [false, 'Срок 30 дней'],
  ])('decides a replacement alone (accept: %s)', async (accept, line) => {
    const source = demoDocx();
    const next = await decideDocx(source, await byAuthor(source, 'Анна'), accept);
    expect(paragraphs(await readDocx(next))[1]).toBe(line);
    expect((await readDocx(next)).changes.map((change) => change.author)).toEqual(['Борис', 'Вера', 'Глеб', 'Дина']);
  });

  it.each([
    [true, ['.', 'Итог: Переносимый пункт']],
    [false, ['Переносимый пункт.', 'Итог: ']],
  ])('decides both sides of a move at once (accept: %s)', async (accept, lines) => {
    const source = demoDocx();
    const next = await decideDocx(source, await byAuthor(source, 'Борис'), accept);
    expect(paragraphs(await readDocx(next)).slice(2, 4)).toEqual(lines);
    const xml = new TextDecoder().decode(await OfficePackage.open(next).bytes('word/document.xml'));
    expect(xml).not.toMatch(/moveFrom|moveTo/);
  });

  it('decides only its own side of an id two authors shared', async () => {
    const source = demoDocx();
    const next = await decideDocx(source, await byAuthor(source, 'Глеб'), true);
    expect(paragraphs(await readDocx(next))[4]).toBe('Новое условие. Текст. ');
    expect((await readDocx(next)).changes.map((change) => change.author)).toContain('Вера');
  });

  it('rejects an insertion inside a link', async () => {
    const source = demoDocx();
    const next = await decideDocx(source, await byAuthor(source, 'Дина'), false);
    expect(paragraphs(await readDocx(next))[5]).toBe('См. сайт');
  });

  it.each([true, false])('decides everything at once and keeps the other parts (accept: %s)', async (accept) => {
    const source = demoDocx();
    const next = await decideDocx(source, null, accept);
    const document = await readDocx(next);
    expect(document.changes).toEqual([]);
    expect(document.comments).toHaveLength(1);
    expect(paragraphs(document)[4]).toBe(accept ? 'Новое условие. Текст. ' : 'Текст. Старое условие.');
  });

  it('joins paragraphs when a paragraph mark is removed', async () => {
    const source = docxFixture('<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="А"/></w:rPr></w:pPr><w:r><w:t>Один </w:t></w:r></w:p><w:p><w:r><w:t>два</w:t></w:r></w:p>');
    expect(paragraphs(await readDocx(await decideDocx(source, ['1'], true)))).toEqual(['Один два']);
    expect(paragraphs(await readDocx(await decideDocx(source, ['1'], false)))).toEqual(['Один ', 'два']);
  });

  it('refuses a stale id, a broken archive and a document type declaration', async () => {
    await expect(decideDocx(demoDocx(), ['999'], true)).rejects.toThrow('REVISION_NOT_FOUND');
    await expect(readDocx(new TextEncoder().encode('PK not a zip'))).rejects.toThrow();
    await expect(readDocx(docxFixture('', { 'word/document.xml': '<!DOCTYPE x [<!ENTITY a "a">]><x/>' }))).rejects.toThrow('BROKEN_XML');
  });
});

describe('xlsx', () => {
  it('reads sheets on demand and shows a formula without a cached value', async () => {
    const book = await readXlsx(demoXlsx(3));
    expect(book.sheets.map((sheet) => sheet.name)).toEqual(['Смета', 'Итоги']);
    expect((await book.sheet(0)).rows[2]).toEqual(['Позиция 3', '30']);
    expect((await book.sheet(1)).rows[0]).toEqual(['Всего', '=SUM(Смета!B:B)']);
  });
});
