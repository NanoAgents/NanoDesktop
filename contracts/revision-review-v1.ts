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
