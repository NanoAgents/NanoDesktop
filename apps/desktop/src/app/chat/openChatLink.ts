import { get } from 'svelte/store';
import { language } from '../../features/locale/language';
import { isChatLink, openChatLink, openSiteBrowserLink } from '../../host-api/chatLinkClient';
import type { ChatLinkTarget } from '../../shared/conversation/context';

/** Only default activation can fall back from an unsupported embedded browser. */
export async function openLinkInHost(url: string, target?: ChatLinkTarget): Promise<boolean> {
  if (!isChatLink(url)) return false;
  const hint = get(language) === 'ru' ? 'ru' : 'en';
  try {
    if (target === 'external') return await openChatLink(url, hint);
    const opened = await openSiteBrowserLink({ url, language: hint });
    if (target === 'embedded') return opened === true;
    // Only an unsupported OS can use the separate, confirmed system-browser route.
    return opened === false ? openChatLink(url, hint) : opened === true;
  } catch {
    return false;
  }
}
