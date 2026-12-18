import { describe, expect, it } from 'vitest';
import { compareRevisions, highlight, reviewDetails } from './revisionReview';

describe('local revision review', () => {
  it('leaves every choice undecided, including sparse holes', () => {
    const result = compareRevisions('a\nb', 'b\nc');
    expect(result.changes.map(c => c.kind)).toEqual(['added', 'removed']);
    expect(result.finish([])).toBeUndefined();
    expect(result.finish([, 'take'])).toBeUndefined();
    expect(result.finish(['keep', 'take'])).toBe('b');
    expect(result.finish(['take', 'keep'])).toBe('a\nb\nc');
  });

  it('inserting a paragraph does not relocate every following clause', () => {
    expect(compareRevisions('A\nB\nC', 'X\nA\nB\nC').changes.map(c => c.kind)).toEqual(['added']);
  });

  it('one choice owns both ends of a moved and edited clause', () => {
    const result = compareRevisions('1. a\n2. b\n3. c', '3. d\n1. a\n2. b');
    expect(result.changes).toMatchObject([{ kind: 'movedEdited', before: { line: 3 }, after: { line: 1 } }]);
    expect(result.finish(['take'])).toBe('3. d\n1. a\n2. b');
    expect(result.finish(['keep'])).toBe('1. a\n2. b\n3. c');
  });

  it('mixes annex relocation, changed clauses and unchanged duplicates without losing text', () => {
    const result = compareRevisions('Преамбула\nПриложение № 1\nА\nА\n2. Дата\n3. Срок', 'Преамбула\nА\nА\n2. Год\n3. Срок\nПриложение № 1');
    expect(result.changes.map(c => c.kind)).toEqual(['edited', 'moved']);
    expect(result.finish(['keep', 'take'])).toBe('Преамбула\nА\nА\n2. Дата\n3. Срок\nПриложение № 1');
    expect(result.finish(['take', 'keep'])).toBe('Преамбула\nПриложение № 1\nА\nА\n2. Год\n3. Срок');
  });

  it('reports number, date, probable name, marked spelling and explicit field differences', () => {
    const review = compareRevisions('ФИО: Петров П.П. · 12 мая · 2 300,00 ₽', 'ФИО: Сидоров П.П. · 12 июня · 2 390,00 ₽');
    const hints = reviewDetails(review.changes[0], 'Петров\nПетров\n');
    expect(hints.map(row => row.key)).toEqual(['marked', 'numbers', 'names', 'field']);
    expect(hints[0]).toMatchObject({ old: ['Петров'], next: [] });
    expect(hints[1]).toMatchObject({ old: ['12 мая', '2 300,00 ₽'], next: ['12 июня', '2 390,00 ₽'] });
    expect(hints[2]).toMatchObject({ old: ['Петров'], next: ['Сидоров'] });
  });

  it('preserves the identity of clauses after inserting and renumbering', () => {
    const result = compareRevisions('1. A\n2. B\n3. C', '1. A\n2. N\n3. B\n4. C');
    expect(result.changes.map(c => c.kind)).toEqual(['added', 'edited', 'edited']);
    expect(result.finish(['take', 'keep', 'take'])).toBe('1. A\n2. N\n2. B\n4. C');
  });

  it('keeps repeated labels near their anchors and avoids fictitious moves', () => {
    expect(compareRevisions('X\nA\nX', 'A\nX').changes).toMatchObject([{ kind: 'removed', before: { line: 1 } }]);
    expect(compareRevisions('A\nB\nИтого', 'A\nИтого\nB\nИтого').changes)
      .toMatchObject([{ kind: 'added', after: { line: 2 } }]);
    const result = compareRevisions('A\nB\nC\nD', 'A\nC2\nNEW\nD');
    expect(result.changes.map(c => c.kind)).toEqual(['edited', 'added', 'removed']);
    expect(result.finish(['take', 'take', 'keep'])).toBe('A\nB\nC2\nNEW\nD');
  });

  it('reports changes of units and the number of marked occurrences', () => {
    const [change] = compareRevisions('акт акт 5 дней', 'акт 5 месяцев').changes;
    expect(reviewDetails(change, 'акт')).toMatchObject([
      { key: 'marked', old: ['акт × 2'], next: ['акт'] },
      { key: 'numbers', old: ['5 дней'], next: ['5 месяцев'] },
    ]);
  });

  it('never matches unrelated clauses by one common word', () => {
    const result = compareRevisions('Оплата в рублях\nA\nB', 'A\nB\nШтраф в размере 10 %');
    expect(result.changes.map(row => row.kind)).toEqual(['added', 'removed']);
    expect(result.finish(['take', 'keep'])).toBe('Оплата в рублях\nA\nB\nШтраф в размере 10 %');
    const changed = compareRevisions('1. A\n2. Срок 5 дней\n3. C', '1. A\n2. Новый пункт\n3. Срок 7 дней\n4. C');
    expect(changed.changes[1]).toMatchObject({ before: { text: '2. Срок 5 дней' }, after: { text: '3. Срок 7 дней' } });
  });

  it('keeps a date and a sum with only a shared preposition independent', () => {
    const result = compareRevisions('до 31.12.2027\nA\nB', 'A\nB\nдо 5 000 ₽');
    expect(result.changes.map(row => row.kind)).toEqual(['added', 'removed']);
    expect(result.finish(['keep', 'keep'])).toBe('до 31.12.2027\nA\nB');
    expect(result.finish(['take', 'keep'])).toBe('до 31.12.2027\nA\nB\nдо 5 000 ₽');
    expect(compareRevisions('ИНН 1000\nA\nB', 'A\nB\nИНН 2000').changes.map(row => row.kind)).toEqual(['movedEdited']);
    expect(compareRevisions('Статья 2. Дата\nA\nB', 'A\nB\nСтатья 2. Срок').changes.map(row => row.kind)).toEqual(['movedEdited']);
  });

  it('flags currency, long-form amounts and units without double-reporting dates', () => {
    for (const [a, b] of [['100руб', '100долл'], ['$100', '€100'], ['5 (пяти) дней', '5 (пяти) месяцев'],
      ['10 000 (десять тысяч) рублей', '10 000 (десять тысяч) долларов'], ['15 мая 2027', '17 июня 2027']]) {
      expect(reviewDetails(compareRevisions(a, b).changes[0], '')[0]).toEqual({ key: 'numbers', old: [a], next: [b] });
    }
    expect(highlight('Срок 15 мая', 'Срок 17 июня')).toEqual(['Срок ', '15 мая', '']);
  });

  it('keeps a reordering of two amounts visible even when their sum is unchanged', () => {
    const [change] = compareRevisions('А 15, Б 20', 'А 20, Б 15').changes;
    expect(reviewDetails(change, '')).toContainEqual({ key: 'numbers', old: ['15', '20'], next: ['20', '15'] });
  });

  it('retains exact separators and indentation when all decisions choose the same side', () => {
    const examples = ['  a \n', 'a', 'a\r\nb', 'a\n\nb\n\nc', '\r\n \t\nc\r a \n\n\nb \n', 'b\nb\na\na', 'a\nc\na', '🙂\n🙂\n🙂'];
    for (const first of examples) for (const next of examples) {
      const result = compareRevisions(first, next);
      expect(result.finish(result.changes.map(() => 'keep'))).toBe(first);
      expect(result.finish(result.changes.map(() => 'take'))).toBe(next);
      expect(result.changes.length === 0).toBe(first === next);
    }
    expect(compareRevisions('a\nb', 'a\n\nb').changes[0].gapChanged).toBe(true);
  });

  it('highlights only the changed middle without splitting a surrogate pair', () => {
    expect(highlight('А🙂 Б', 'А🙃 Б')).toEqual(['А', '🙂', ' Б']);
    expect(highlight('«исходник»', '«иная версия»').join('')).toBe('«исходник»');
  });
});
