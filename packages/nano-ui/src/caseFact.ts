import { mount, unmount } from 'svelte';
import { CASE_FACT_CONTRACT, type CaseFactHandleV1, type CaseFactOptionsV1 } from '../../../contracts/case-fact-v1';
import { TRANSLATION_CONTEXT } from '../../../apps/desktop/src/features/locale/context';
import CaseFact from '../../../apps/desktop/src/shared/work/CaseFact.svelte';
import { readCaseFact } from '../../../apps/desktop/src/shared/work/caseFact';
import { createConversationTranslation } from './conversationLocale';

/** The owner removes the complete mount when the case, its revision or its visibility changes. */
export function mountCaseFact(target: HTMLElement, options: CaseFactOptionsV1): CaseFactHandleV1 {
  if (options.contractVersion !== CASE_FACT_CONTRACT || !['en', 'ru'].includes(options.language)
    || target.childNodes.length) throw new Error('Invalid case fact host.');
  const fact = readCaseFact(options.fact);
  const component = mount(CaseFact, {
    target,
    props: { fact, language: options.language },
    context: new Map([[TRANSLATION_CONTEXT, createConversationTranslation(options.language)]]),
  });
  let disposed = false;
  return {
    async dispose() {
      if (disposed) return;
      disposed = true;
      await unmount(component);
    },
  };
}
