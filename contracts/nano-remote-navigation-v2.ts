/**
 * Parent ↔ paired viewer navigation, independent of the remote host protocol.
 * The embedding page adds one frameNonce to the URL fragment when the viewer
 * manifest declares navigationVersion 2. Do not put it into a network request.
 * The only supported event asks to focus the existing disconnect bar.
 */
export const FRAME_NAVIGATION_VERSION = 2 as const;
export const FRAME_NAVIGATION_NONCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export interface FocusBarV2 {
  readonly nanoRemote: typeof FRAME_NAVIGATION_VERSION;
  readonly type: 'focus-bar';
  readonly frameNonce: string;
}
