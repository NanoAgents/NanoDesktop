import { FRAME_NAVIGATION_VERSION, type FocusBarV2 } from '../../../../contracts/nano-remote-navigation-v2';

/**
 * Escape belongs to the shell: it closes menus, dialogs and the drawer, so a single press must never
 * end the remote session. Pressing it twice in quick succession asks the host page, which owns the
 * Disconnect bar, to move keyboard focus there. The page does the rest (Enter or Escape on the bar
 * disconnects). V2 echoes the navigation nonce for this frame. Neither version
 * carries a command, address, device id or pairing credential.
 */
export const FOCUS_BAR_MESSAGE = Object.freeze({ nanoRemote: 1, type: 'focus-bar' });

export const ESCAPE_CHORD_MS = 800;

interface KeyLike {
  readonly key: string;
  readonly repeat: boolean;
  readonly timeStamp: number;
}

/** Returns a function that says whether this key press completes the double-Escape chord. */
export function createEscapeChord(windowMs: number = ESCAPE_CHORD_MS): (event: KeyLike) => boolean {
  let last: number | undefined;
  return (event) => {
    if (event.key !== 'Escape') {
      last = undefined;
      return false;
    }
    if (event.repeat) return false;
    if (last !== undefined && event.timeStamp - last <= windowMs && event.timeStamp >= last) {
      last = undefined;
      return true;
    }
    last = event.timeStamp;
    return false;
  };
}

/** Posts the chord to the embedding page. Does nothing when the page is not in a frame. */
export function installEscapeChord(target: Window, frameNonce?: string): void {
  const chord = createEscapeChord();
  const message: typeof FOCUS_BAR_MESSAGE | FocusBarV2 = frameNonce === undefined ? FOCUS_BAR_MESSAGE
    : { nanoRemote: FRAME_NAVIGATION_VERSION, type: 'focus-bar', frameNonce };
  target.addEventListener('keydown', (event) => {
    if (!chord(event)) return;
    if (target.parent === target) return;
    if (target.location.origin === 'null') return;
    target.parent.postMessage(message, target.location.origin);
  });
}
