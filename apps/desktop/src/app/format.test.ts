import { describe, expect, it } from 'vitest';
import { chatActivityDate, messageDate } from './format';

const now = new Date(2026, 11, 16, 15, 30);
const yesterday = new Date(2026, 11, 15, 14, 5);

describe('conversation timestamps', () => {
  it('shows the clock today and adds only the necessary calendar fields for history', () => {
    expect(messageDate(String(now.getTime()), 'ru', now)?.label).toBe('15:30');
    expect(messageDate(yesterday.toISOString(), 'ru', now)?.label).toBe('вчера 14:05');
    expect(messageDate(new Date(2026, 11, 14, 14, 5).toISOString(), 'ru', now)?.label).toBe('14.12 14:05');
    expect(messageDate(new Date(2025, 11, 15, 8, 3).toISOString(), 'ru', now)?.label).toBe('15.12.2025 08:03');
    expect(messageDate(yesterday.toISOString(), 'en', now)?.label).toBe('yesterday 14:05');
    const midnight = new Date(2027, 0, 1, 0, 1);
    expect(messageDate(new Date(2026, 11, 31, 23, 59).toISOString(), 'ru', midnight)?.label).toBe('вчера 23:59');
  });
  it('shows elapsed time or a numeric date, never both', () => {
    const ago = (hours: number) => chatActivityDate(String(now.getTime() - hours * 3600000), 'ru', now)?.label;
    expect(ago(1)).toBe('1 час назад');
    expect(ago(24)).toBe('1 день назад');
    expect(ago(7 * 24)).toBe('1 неделю назад');
    expect(ago(28 * 24)).toBe('18.11');
    expect(chatActivityDate(new Date(2025, 1, 2).toISOString(), 'ru', now)?.label).toBe('02.02.2025');
  });
  it.each([undefined, 'bad', '99999999999999999'])('omits unsupported timestamps: %s', value => {
    expect(messageDate(value, 'ru', now)).toBeUndefined();
    expect(chatActivityDate(value, 'en', now)).toBeUndefined();
  });
});
