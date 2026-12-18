import { mount, unmount } from 'svelte';
import RevisionReview from '../../../apps/desktop/src/shared/catalog/RevisionReview.svelte';
import type { RevisionReviewOptionsV1, RevisionReviewHandleV1 } from '../../../contracts/revision-review-v1';

export function mountRevisionReview(target: HTMLElement, options: RevisionReviewOptionsV1): RevisionReviewHandleV1 {
  if (!target.isConnected || target.childNodes.length || options?.contractVersion !== 1
    || !['ru', 'en'].includes(options.language) || typeof options.original !== 'string'
    || typeof options.revision !== 'string' || typeof options.apply !== 'function') {
    throw new Error('Invalid revision review.');
  }
  let live = true;
  const component = mount(RevisionReview, { target, props: {
    language: options.language, original: options.original, revision: options.revision,
    apply: (text: string, original: string) => live && target.isConnected && options.apply(text, original),
  } });
  return {
    dispose() {
      if (!live) return;
      live = false;
      void unmount(component);
    },
  };
}
