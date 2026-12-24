/** Shares of one swarm level: whole percent points, summing to 100 whenever there is a row. */
export interface Shared {
  id: string;
  share: number;
}

/** Splits `total` in proportion to `weights` by largest remainder; all zeros split evenly. */
export function apportion(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const basis = sum > 0 ? weights : weights.map(() => 1);
  const whole = sum > 0 ? sum : weights.length;
  const parts = basis.map((weight) => Math.floor((weight * total) / whole));
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = basis.map((weight, index) => ({ index, rest: (weight * total) % whole })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    parts[index] = (parts[index] ?? 0) + 1;
    left -= 1;
  }
  return parts;
}

function spread<T extends Shared>(rows: readonly T[], total: number): T[] {
  const parts = apportion(rows.map((row) => row.share), total);
  return rows.map((row, index) => ({ ...row, share: parts[index] ?? 0 }));
}

export function setShare<T extends Shared>(rows: readonly T[], id: string, value: number): T[] {
  const own = rows.find((row) => row.id === id);
  if (!own) return [...rows];
  if (rows.length === 1) return [{ ...own, share: 100 }];
  const next = Math.min(100, Math.max(0, Math.round(value) || 0));
  const others = spread(rows.filter((row) => row.id !== id), 100 - next);
  let index = 0;
  return rows.map((row) => (row.id === id ? { ...row, share: next } : (others[index++] as T)));
}

export function addRow<T extends Shared>(rows: readonly T[], row: T): T[] {
  const share = Math.round(100 / (rows.length + 1));
  return [...spread(rows, 100 - share), { ...row, share }];
}

export function removeRow<T extends Shared>(rows: readonly T[], id: string): T[] {
  return spread(rows.filter((row) => row.id !== id), 100);
}
