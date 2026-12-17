/**
 * Timestamps from the host are ISO strings, but some host paths write epoch
 * milliseconds as a string. Accept both; unknown values sort last.
 */
export function parseTimestamp(value: string | undefined): number {
  if (!value) return Number.NaN;
  if (/^\d{10,}$/.test(value)) return Number(value);
  return Date.parse(value);
}
