import { describe, expect, it } from 'vitest';
import { caseMoney, readCaseFact } from './caseFact';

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
