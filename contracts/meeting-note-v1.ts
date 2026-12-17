/** An optional local editor. Its only output is the explicitly selected plain text. */
export interface MeetingNoteOptionsV1 {
  readonly contractVersion: 1;
  readonly language: 'en' | 'ru';
  readonly append: (note: string) => boolean | Promise<boolean>;
}

export interface MeetingNoteHandleV1 {
  dispose(): void;
}
