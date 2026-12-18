import { describe, expect, it } from 'vitest';
import { caseCredits, caseMoney, readCaseFact } from './caseFact';

describe('owner-projected case facts', () => {
  const summary = { kind: 'result', billed: '1050', verifiedBilled: '880.00', expected: '800', difference: '80', currency: 'RUB', unresolved: 1 };
  it('shows only the confirmed summary and keeps decimals exact', () => {
    expect(readCaseFact(summary)).toEqual(summary);
    expect(caseMoney('9007199254740993.01', 'RUB', 'ru')).toEqual('9\u00a0007\u00a0199\u00a0254\u00a0740\u00a0993,01 ₽');
    expect(caseMoney('1.5', 'RUB', 'en')).toEqual('1.50 RUB');
    expect(caseMoney('-1000', 'RUB', 'ru')).toEqual('-1\u00a0000,00 ₽');
    expect(caseMoney('-1.50', 'RUB', 'en')).toEqual('-1.50 RUB');
    expect(caseMoney('0', 'RUB', 'ru')).toEqual('0,00 ₽');
    expect(readCaseFact({ kind: 'cost', credits: null })).toEqual({ kind: 'cost', credits: null });
  });

  it('groups cost credits like money but keeps every stated digit of the string', () => {
    expect(readCaseFact({ kind: 'cost', credits: '1234567.125' })).toEqual({ kind: 'cost', credits: '1234567.125' });
    expect(caseCredits('1234567.125', 'ru')).toEqual('1 234 567,125');
    expect(caseCredits('1234567.125', 'en')).toEqual('1,234,567.125');
    // Beyond Number.MAX_SAFE_INTEGER and beyond 15 significant digits: never rounded through a Number.
    expect(caseCredits('9007199254740993.0000000000000001', 'ru')).toEqual('9 007 199 254 740 993,0000000000000001');
    // A stated scale stays; nothing is padded, rounded or invented.
    expect(caseCredits('1.50', 'ru')).toEqual('1,50');
    expect(caseCredits('0', 'ru')).toEqual('0');
    expect(caseCredits('0.125', 'en')).toEqual('0.125');
    expect(caseCredits('999', 'ru')).toEqual('999');
    expect(caseCredits('-1000.5', 'en')).toEqual('-1,000.5');
    expect(caseCredits('2.5', 'not a language tag')).toEqual('2.5');
    // The same figure reads the same as in a pipeline summary, which formats a server Number in the panel language.
    for (const language of ['ru', 'en']) {
      for (const value of ['0', '0.125', '1234567.5', '100000']) {
        expect(caseCredits(value, language)).toEqual(new Intl.NumberFormat(language, { maximumSignificantDigits: 15 }).format(Number(value)));
      }
    }
  });

  it('preserves file, source and decision identity without accepting actions', () => {
    for (const fact of [
      { kind: 'file', name: 'report.xlsx', revision: 2 },
      { kind: 'source', edition: 'April', clause: '1.2' },
      { kind: 'decision', question: 'Use this revision?' },
      { kind: 'receipt', receipt: 'receipt-1' },
    ]) {
      expect(readCaseFact(fact)).toEqual(fact);
      expect(() => readCaseFact({ ...fact, target: 'https://example.invalid/' })).toThrow();
    }
    expect(() => readCaseFact({ kind: 'file', name: 'file', revision: 1, fileKey: 'private' })).toThrow();
    expect(() => readCaseFact({ kind: 'decision', question: '?', approve: true })).toThrow();
    expect(() => readCaseFact({ ...summary, billed: 1050 })).toThrow();
    expect(() => readCaseFact({ ...summary, unresolved: -1 })).toThrow();
    expect(() => readCaseFact({ kind: 'cost', credits: '' })).toThrow();
  });
});
