import type { Language } from '../features/locale/language';
import { parseTimestamp } from '../host-api/projectsClient';

const UNITS: Record<Language, { now: string; minute: string; hour: string; day: string }> = {
  en: { now: 'now', minute: 'm', hour: 'h', day: 'd' },
  ru: { now: 'сейчас', minute: ' мин', hour: ' ч', day: ' д' },
};

const two = (n: number) => String(n).padStart(2, '0');

function calendar(date: Date, language: Language, today: Date): string {
  const day = two(date.getDate());
  const month = two(date.getMonth() + 1);
  const year = date.getFullYear() === today.getFullYear() ? '' : date.getFullYear();
  if (language === 'ru') return `${day}.${month}${year ? `.${year}` : ''}`;
  return `${month}/${day}${year ? `/${year}` : ''}`;
}

export function messageDate(value: string | undefined, language: Language, today: Date) {
  const date = new Date(parseTimestamp(value));
  if (!Number.isFinite(date.getTime())) return undefined;
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}`;
  const iso = date.toISOString();
  if (date.toDateString() === today.toDateString()) return { iso, label: clock };
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const day = date.toDateString() === yesterday.toDateString()
    ? new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-1, 'day')
    : calendar(date, language, today);
  return { iso, label: `${day} ${clock}` };
}

export function chatActivityDate(value: string | undefined, language: Language, now: Date) {
  const date = new Date(parseTimestamp(value));
  if (!Number.isFinite(date.getTime())) return undefined;
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  const relative = new Intl.RelativeTimeFormat(language);
  const label = minutes < 1 ? UNITS[language].now
    : minutes < 60 ? relative.format(-minutes, 'minute')
    : minutes < 1440 ? relative.format(-Math.floor(minutes / 60), 'hour')
    : minutes < 7 * 1440 ? relative.format(-Math.floor(minutes / 1440), 'day')
    : minutes < 28 * 1440 ? relative.format(-Math.floor(minutes / (7 * 1440)), 'week')
    : calendar(date, language, now);
  return { iso: date.toISOString(), label };
}

/** Compact relative time for dense lists: "now", "5m", "3h", "2d", then a date. */
export function relativeTime(iso: string | undefined, language: Language, now = Date.now()): string {
  if (!iso) return '';
  const time = parseTimestamp(iso);
  if (!Number.isFinite(time)) return '';
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  const unit = UNITS[language];
  if (seconds < 60) return unit.now;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}${unit.minute}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}${unit.hour}`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}${unit.day}`;
  return new Date(time).toLocaleDateString(language === 'ru' ? 'ru-RU' : 'en-US', { month: 'short', day: 'numeric' });
}
