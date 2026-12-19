import { mount, unmount } from 'svelte';
import RevisionReview from '../../../apps/desktop/src/shared/catalog/RevisionReview.svelte';
import { unsafeCueText } from '../../../apps/desktop/src/shared/catalog/timedCues';
import type { RevisionReviewOptionsV1, RevisionReviewHandleV1, RevisionReadOptionsV1, RevisionReadHandleV1 } from '../../../contracts/revision-review-v1';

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

const published = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && !unsafeCueText(value);
const label = (value: unknown): value is string => published(value) && value.length <= 80 && !/[\r\n]/.test(value);

/** View only. The same component without editing, decisions or a hand-off. A callback in the options is refused. */
export function mountRevisionRead(target: HTMLElement, options: RevisionReadOptionsV1): RevisionReadHandleV1 {
  if (!target?.isConnected || target.childNodes.length || options?.contractVersion !== 1
    || !['ru', 'en'].includes(options.language) || !published(options.earlier) || !published(options.later)
    || !label(options.earlierLabel) || !label(options.laterLabel) || 'apply' in options) {
    throw new Error('Invalid revision read.');
  }
  let live = true;
  const component = mount(RevisionReview, { target, props: {
    language: options.language, original: options.earlier, revision: options.later,
    read: { earlier: options.earlierLabel.trim(), later: options.laterLabel.trim() },
    // Never reached: the view-only mode renders no final text and no hand-off.
    apply: () => false,
  } });
  return {
    focus() {
      if (live) component.focus();
    },
    dispose() {
      if (!live) return;
      live = false;
      void unmount(component);
    },
  };
}
