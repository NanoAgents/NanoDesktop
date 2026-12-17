import type { CaseFactV1 } from '../../../../../contracts/case-fact-v1';

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function decimal(value: unknown): value is string {
  return text(value) && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value);
}

function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Project a new object at the bundle boundary. Ignore neither a missing field nor an extra capability. */
export function readCaseFact(value: unknown): CaseFactV1 {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const f = value as Record<string, unknown>;
    const exact = (...fields: string[]) => Object.keys(f).length === fields.length + 1
      && ['kind', ...fields].every(name => Object.hasOwn(f, name));
    const { kind } = f;
    switch (kind) {
      case 'result': {
        const { billed, verifiedBilled, expected, difference, currency, unresolved } = f;
        if (exact('billed', 'verifiedBilled', 'expected', 'difference', 'currency', 'unresolved')
          && decimal(billed) && decimal(verifiedBilled) && decimal(expected) && decimal(difference)
          && text(currency) && natural(unresolved)) {
          return { kind, billed, verifiedBilled, expected, difference, currency, unresolved };
        }
        break;
      }
      case 'source':
        if (exact('edition', 'clause') && text(f.edition) && text(f.clause)) return { kind, edition: f.edition, clause: f.clause };
        break;
      case 'file':
        if (exact('name', 'revision') && text(f.name) && natural(f.revision) && f.revision > 0) return { kind, name: f.name, revision: f.revision };
        break;
      case 'decision':
        if (exact('question') && text(f.question)) return { kind, question: f.question };
        break;
      case 'receipt':
        if (exact('receipt') && text(f.receipt)) return { kind, receipt: f.receipt };
        break;
      case 'cost':
        if (exact('credits') && (f.credits === null || decimal(f.credits))) return { kind, credits: f.credits };
        break;
    }
  }
  throw new Error('Invalid case fact.');
}

/** Keep the decimal string unchanged across IPC, even beyond Number.MAX_SAFE_INTEGER. */
export function caseMoney(value: string, currency: string, language: string): string {
  const [whole, fractional = ''] = value.split('.');
  const minor = fractional.padEnd(2, '0');
  if (language !== 'ru') return `${whole}.${minor} ${currency}`;
  const sign = whole.startsWith('-') ? '-' : '';
  const digits = whole.slice(sign.length);
  const groups = [];
  for (let end = digits.length; end > 0; end -= 3) {
    groups.push(digits.slice(Math.max(0, end - 3), end));
  }
  return `${sign}${groups.reverse().join('\u00a0')},${minor} ${currency === 'RUB' ? '₽' : currency}`;
}
