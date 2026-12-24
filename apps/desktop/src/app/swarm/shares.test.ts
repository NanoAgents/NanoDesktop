import { describe, expect, it } from 'vitest';
import { addRow, removeRow, setShare, type Shared } from './shares';

const make = (shares: number[]): Shared[] => shares.map((share, index) => ({ id: `r${index}`, share }));
const sum = (rows: readonly Shared[]): number => rows.reduce((total, row) => total + row.share, 0);
const sane = (rows: readonly Shared[]): void => {
  expect(rows.every((row) => Number.isInteger(row.share) && row.share >= 0 && row.share <= 100)).toBe(true);
  expect(sum(rows)).toBe(rows.length ? 100 : 0);
};

describe('swarm shares', () => {
  for (const size of [1, 2, 7, 40]) {
    it(`keeps 100 through additions, moves and removals of ${size} rows`, () => {
      let rows: Shared[] = [];
      for (let index = 0; index < size; index += 1) {
        rows = addRow(rows, { id: `r${index}`, share: 0 });
        sane(rows);
      }
      const order = rows.map((row) => row.id);
      for (const value of [0, 1, 33, 99, 100, 0, 50]) {
        for (const id of order) {
          const before = structuredClone(rows);
          const next = setShare(rows, id, value);
          expect(rows).toEqual(before);
          sane(next);
          expect(next.map((row) => row.id)).toEqual(order);
          expect(next.find((row) => row.id === id)?.share).toBe(size === 1 ? 100 : value);
          rows = next;
        }
      }
      while (rows.length) {
        rows = removeRow(rows, rows[0]?.id ?? '');
        sane(rows);
      }
    });
  }

  it('keeps the ratio of the other rows', () => {
    expect(setShare(make([50, 30, 20]), 'r0', 0).map((row) => row.share)).toEqual([0, 60, 40]);
    expect(addRow(make([60, 40]), { id: 'n', share: 0 }).map((row) => row.share)).toEqual([40, 27, 33]);
  });

  it('splits evenly when the rest are zero', () => {
    expect(setShare(make([100, 0, 0]), 'r0', 50).map((row) => row.share)).toEqual([50, 25, 25]);
    expect(removeRow(make([100, 0, 0]), 'r0').map((row) => row.share)).toEqual([50, 50]);
  });

  it('leaves spare rows spare', () => {
    expect(addRow(make([100, 0]), { id: 'n', share: 0 }).map((row) => row.share)).toEqual([67, 0, 33]);
  });
});
