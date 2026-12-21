import type { SettingsSection } from '../workspaceStore.svelte';
import { catalogFilter } from '../../shared/catalog/workCatalog';

/** Bilingual search terms for Settings navigation filtering. */
export const SETTINGS_SEARCH_KEYWORDS: Readonly<Record<SettingsSection, readonly string[]>> = {
  general: [
    'language', 'theme', 'style', 'visual', 'interface', 'simple', 'full', 'density', 'motion', 'font', 'width',
    'interactive', 'linked chats', 'язык', 'тема', 'стиль', 'интерфейс', 'плотность', 'анимация', 'шрифт',
    'размер', 'ширина', 'интерактивные', 'связанные чаты',
  ],
  nano: [
    'nano', 'account', 'sign in', 'login', 'plan', 'credits', 'modes', 'remote access', 'devices', 'avatar',
    'receive work', 'нано', 'аккаунт', 'вход', 'тариф', 'кредиты', 'режимы', 'удалённый доступ', 'устройства',
    'аватар', 'приём работы',
  ],
  company: [
    'company', 'server', 'сервер', 'organization', 'corporate', 'workspace', 'business', 'work request', 'work text', 'practice',
    'counters', 'subscriptions', 'codex limit', 'cases', 'employees', 'usage', 'costs', 'audit', 'forms',
    'department', 'компания', 'организация', 'корпоративный', 'рабочее пространство', 'рабочий запрос',
    'практика', 'счётчики', 'подписки', 'лимит codex', 'дела', 'сотрудники', 'расходы', 'журнал', 'бланки',
    'отдел', 'устройства',
  ],
  harnesses: [
    'harnesses', 'agents', 'codex', 'claude', 'pi', 'prime', 'acp', 'providers', 'chatgpt', 'api',
    'агенты', 'провайдеры', 'модели',
  ],
  extensions: ['extensions', 'pi', 'расширения'],
  plugins: ['plugins', 'themes', 'плагины', 'темы'],
  projects: ['projects', 'folders', 'trust', 'проекты', 'папки', 'доверие'],
  worktrees: ['worktrees', 'git', 'branches', 'рабочие деревья', 'ветки'],
  background: ['background', 'tray', 'startup', 'login', 'automations', 'фон', 'трей', 'автозапуск', 'автоматизации'],
  notifications: ['notifications', 'sound', 'badge', 'attention', 'уведомления', 'звук'],
  macros: ['macros', 'prompts', 'slash', 'макросы', 'промпты'],
  dictation: ['dictation', 'voice', 'speech', 'microphone', 'openai', 'groq', 'диктовка', 'голос', 'речь', 'микрофон'],
  shortcuts: ['shortcuts', 'keyboard', 'hotkeys', 'keys', 'горячие клавиши', 'клавиатура', 'сочетания'],
  about: ['about', 'version', 'updates', 'safe mode', 'о программе', 'версия', 'обновления', 'безопасный режим'],
};

/** Filters visible settings sections by localized title, English title, and curated keywords. */
export function filterSettingsSections<T extends { readonly id: SettingsSection; readonly label: string }>(
  sections: readonly T[],
  query: string,
  translate: (key: string) => string,
): readonly T[] {
  const trimmed = query.trim();
  if (!trimmed) return sections;
  const matches = catalogFilter(trimmed);
  return sections.filter((item) => {
    const haystack = [item.label, translate(item.label), ...(SETTINGS_SEARCH_KEYWORDS[item.id] ?? [])].join(' ');
    return matches(haystack);
  });
}
