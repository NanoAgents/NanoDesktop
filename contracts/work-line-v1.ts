/**
 * Presentation only. No row id, prompt, path, command or server error belongs here.
 * Hosts supply localized visible text, retain their native actions and can render
 * the same labels if the optional web surface is unavailable.
 */
export type WorkLineV1 = {
  readonly contractVersion: 1;
  readonly title: string;
  readonly detail: string | null;
} & (
  | { readonly kind: 'skill'; readonly state: null; readonly previous: null }
  | { readonly kind: 'task'; readonly state: string; readonly previous: null }
  | { readonly kind: 'schedule'; readonly state: string; readonly previous: string | null }
);
