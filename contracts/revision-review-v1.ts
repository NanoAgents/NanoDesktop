/** A short-lived local editor. The owner is responsible for context, permission and consent. */
export interface RevisionReviewOptionsV1 {
  readonly contractVersion: 1;
  readonly language: 'en' | 'ru';
  readonly original: string;
  readonly revision: string;
  /** Explicit hand-off after the final preview. Both strings stay in the current form. Only reviewed may replace the draft. */
  readonly apply: (reviewed: string, original: string) => boolean | Promise<boolean>;
}

export interface RevisionReviewHandleV1 {
  dispose(): void;
}

/**
 * A separate view-only entry (`mountRevisionRead`) over the same comparison. It
 * leaves `RevisionReviewOptionsV1` unchanged and accepts no callback: nothing
 * can be edited, decided or handed off. Each line of `earlier` and `later` is
 * one published fragment, not a source file. Labels are short plain text that
 * names each side, for example "Ред. 1". A host whose artifact lacks this entry
 * must report the comparison as unavailable rather than open the editor.
 */
export interface RevisionReadOptionsV1 {
  readonly contractVersion: 1;
  readonly language: 'en' | 'ru';
  readonly earlier: string;
  readonly later: string;
  readonly earlierLabel: string;
  readonly laterLabel: string;
}

export interface RevisionReadHandleV1 {
  /** Moves focus to the comparison summary. Call it only after the person's explicit request. */
  focus(): void;
  /** Removes the comparison and both texts from the page. */
  dispose(): void;
}
