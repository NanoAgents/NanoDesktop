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

interface CreditSigns { readonly group: string; readonly decimal: string; readonly minus: string; readonly grouped: number }

/** The group, decimal and minus signs of the language, as `Intl.NumberFormat` writes them; English if it is not a tag. */
function creditSigns(language: string): CreditSigns {
  let format: Intl.NumberFormat;
  try {
    format = new Intl.NumberFormat(language);
  } catch {
    format = new Intl.NumberFormat('en');
  }
  const parts = format.formatToParts(-12345.5);
  const sign = (type: Intl.NumberFormatPartTypes, fallback: string) => parts.find(part => part.type === type)?.value ?? fallback;
  // Some languages leave a four-digit whole part ungrouped (minimum grouping digits 2).
  const grouped = format.formatToParts(1234).some(part => part.type === 'group') ? 4 : 5;
  return { group: sign('group', ''), decimal: sign('decimal', '.'), minus: sign('minusSign', '-'), grouped };
}

/**
 * Credits of a cost card exactly as the owner stated them. The decimal string is never read as a Number, so no digit
 * is rounded, dropped or added, even beyond Number.MAX_SAFE_INTEGER, and a stated scale (`1.50`) stays. Only the
 * digit groups and the decimal sign follow the language, the same signs `formatCredits` uses for a run's credits,
 * so one figure reads the same on a card and in a pipeline summary. Three-digit groups only.
 */
export function caseCredits(value: string, language: string): string {
  const [whole = '', fraction] = value.split('.');
  const negative = whole.startsWith('-');
  const digits = negative ? whole.slice(1) : whole;
  const signs = creditSigns(language);
  const groups: string[] = [];
  if (digits.length < signs.grouped) groups.push(digits);
  else for (let end = digits.length; end > 0; end -= 3) groups.unshift(digits.slice(Math.max(0, end - 3), end));
  return `${negative ? signs.minus : ''}${groups.join(signs.group)}${fraction === undefined ? '' : signs.decimal + fraction}`;
}
