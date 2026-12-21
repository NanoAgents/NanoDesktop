/**
 * Composer dictation, the pure rules (ADR-047, ADR-066: a clip is sent to the
 * chosen source; one that could not be sent is kept locally until it is sent,
 * saved or deleted; ADR-100: a recording is cut into segments and has no
 * length limit). The recording itself lives in `dictationSession.svelte.ts`.
 */

/** The recording format the host sends on as is; WAV (Web Audio) only where MediaRecorder records none of the others. */
export const DICTATION_MIME_PREFERENCE: readonly string[] = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/wav'];
/**
 * A recording has no length limit. It is cut into segments, each a complete
 * clip of its own, and a closed segment is transcribed while the next one is
 * recorded (ADR-100). A segment is closed after this long, or earlier when it
 * nears the size the source accepts.
 */
export const DICTATION_SEGMENT_MS = 300_000;
/** A segment past its length waits this long for a pause in speech, so a word is not cut in half. */
export const DICTATION_SEGMENT_GRACE_MS = 15_000;
/** Esc keeps a recording that is at least this long as a pending one; a shorter one is dropped. */
export const DICTATION_KEEP_ON_ESCAPE_MS = 5_000;
/** From then on, a recording in progress is saved to the pending store this often, so an app that dies mid-speech loses little. */
export const DICTATION_CHECKPOINT_MS = 5_000;
/** Speech needs little: 32 kbps keeps a five minute segment near 1.2 MB. */
export const DICTATION_BITS_PER_SECOND = 32_000;
/** Chunks arrive this often, so the size of a segment is checked while recording. */
export const DICTATION_TIMESLICE_MS = 1_000;
/** Used when the server did not say how large a clip may be (20 MiB, as the Nano web app). */
export const DICTATION_DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

/** The level meter is read this often. */
export const DICTATION_LEVEL_INTERVAL_MS = 80;
/** Bars of the level wave; the newest is on the right. */
export const DICTATION_LEVEL_BARS = 20;
/** Below this root-mean-square the microphone delivers silence, not quiet speech. */
export const DICTATION_SILENCE_RMS = 0.003;
/** This long in silence, the person is told the microphone hears nothing. */
export const DICTATION_SILENCE_MS = 3_000;
/** Below this root-mean-square the person is not speaking: a good place to end a segment. */
export const DICTATION_PAUSE_RMS = 0.01;
/** Root-mean-square at which a bar is full. */
const DICTATION_FULL_RMS = 0.12;
/** The wave moves in this many steps, so an unchanged level costs no update. */
const DICTATION_LEVEL_STEPS = 16;
/** Meter readings that make a pause: 0.4 s at the reading rate. */
const DICTATION_PAUSE_READINGS = 5;

export type DictationErrorKind = 'unsupported' | 'denied' | 'no-device' | 'failed' | 'too-large' | 'empty';

/** English source strings of the locale catalog: what a recording says besides an error. */
export const DICTATION_NOTICE_COPY = {
  'previous-recording': 'Send, save or delete the previous recording first.',
} as const;
export type DictationNotice = keyof typeof DICTATION_NOTICE_COPY;

/** English source string of the locale catalog: shown beside the level wave in a silent stretch. */
export const DICTATION_SILENCE_COPY = 'Microphone hears no sound.';

/** English source strings of the locale catalog. */
export const DICTATION_ERROR_COPY: Readonly<Record<DictationErrorKind, string>> = {
  unsupported: 'Dictation is not available in this window.',
  denied: 'Allow microphone access to dictate.',
  'no-device': 'No microphone was found.',
  failed: 'Could not record. Try again.',
  'too-large': 'The recording was too large to send.',
  empty: 'No speech was recognized. Try again.',
};

/** The first preferred format the recorder supports, or undefined when none is. */
export function pickDictationMime(isSupported: (mime: string) => boolean): string | undefined {
  return DICTATION_MIME_PREFERENCE.find((mime) => {
    try {
      return isSupported(mime);
    } catch {
      return false;
    }
  });
}

/** The size limit that applies: the entitlement's, else the default; never less than one byte. */
export function dictationByteLimit(maxBytes: number | undefined): number {
  return maxBytes !== undefined && Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DICTATION_DEFAULT_MAX_BYTES;
}

/** True when a segment is too large to take more audio: it must be closed now. */
export function dictationSegmentFull(bytes: number, maxBytes: number | undefined): boolean {
  // Close a slice early: the chunk that is still being recorded must fit as well.
  const limit = dictationByteLimit(maxBytes);
  return bytes >= limit - bytesPerSlice(limit);
}

/**
 * True when the segment being recorded should be closed. A full segment is
 * closed at once. One that reached its length waits for a pause in speech, but
 * only for the grace period; without a level meter (`paused` undefined) it
 * does not wait.
 */
export function dictationSegmentDue(segmentMs: number, bytes: number, maxBytes: number | undefined, paused: boolean | undefined): boolean {
  if (dictationSegmentFull(bytes, maxBytes)) return true;
  if (segmentMs < DICTATION_SEGMENT_MS) return false;
  return paused !== false || segmentMs >= DICTATION_SEGMENT_MS + DICTATION_SEGMENT_GRACE_MS;
}

/** Room kept below the byte limit for the chunk still in flight: an eighth of the limit, at most 256 KiB. */
function bytesPerSlice(limit: number): number {
  return Math.min(256 * 1024, Math.ceil(limit / 8));
}

/** A finished clip may be sent: it holds audio and fits the limit. */
export function dictationClipError(size: number, maxBytes: number | undefined): DictationErrorKind | undefined {
  if (size <= 0) return 'failed';
  return size > dictationByteLimit(maxBytes) ? 'too-large' : undefined;
}

/** Maps what `getUserMedia` or a recorder threw to the error to show. */
export function dictationFailure(cause: unknown): DictationErrorKind {
  const name = typeof cause === 'object' && cause !== null && 'name' in cause ? String((cause as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'no-device';
  return 'failed';
}

/** Whether this window can record at all. */
export function canRecordAudio(environment: { readonly mediaDevices?: { readonly getUserMedia?: unknown } | undefined; readonly recorder?: unknown }): boolean {
  return typeof environment.mediaDevices?.getUserMedia === 'function' && typeof environment.recorder === 'function';
}

/**
 * Puts dictated text into a message at the caret. The caret clamps into the
 * text; a space keeps the words apart when the neighbours are not blanks.
 * Returns the new text and the caret after the inserted words.
 */
export function insertAtCaret(text: string, caret: number, inserted: string): { text: string; caret: number } {
  const words = inserted.trim();
  const at = Math.min(Math.max(0, Number.isFinite(caret) ? Math.floor(caret) : text.length), text.length);
  if (words === '') return { text, caret: at };
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : '';
  const tail = after !== '' && !/^\s/.test(after) ? ' ' : '';
  const next = `${before}${lead}${words}${tail}${after}`;
  // The caret lands after the separating blank, whether added or already there.
  const gap = tail !== '' || /^[ \t]/.test(after) ? 1 : 0;
  return { text: next, caret: before.length + lead.length + words.length + gap };
}

/** `m:ss` of a recording's running time; `h:mm:ss` from one hour on. */
export function dictationClock(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const two = (value: number): string => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  if (hours > 0) return `${hours}:${two(Math.floor((seconds % 3600) / 60))}:${two(seconds % 60)}`;
  return `${Math.floor(seconds / 60)}:${two(seconds % 60)}`;
}

/** Root-mean-square of float samples in -1..1. */
export function dictationRms(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index] ?? 0;
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
}

/** Root-mean-square of unsigned 8-bit samples centred on 128, as `getByteTimeDomainData` returns them. */
export function dictationRmsFromBytes(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = ((samples[index] ?? 128) - 128) / 128;
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
}

/** A wave bar from a root-mean-square: 0 in silence, 1 at a loud voice, in 16 steps. */
export function dictationLevel(rms: number): number {
  if (!Number.isFinite(rms) || rms < DICTATION_SILENCE_RMS) return 0;
  const level = Math.min(1, Math.sqrt((rms - DICTATION_SILENCE_RMS) / (DICTATION_FULL_RMS - DICTATION_SILENCE_RMS)));
  return Math.round(level * DICTATION_LEVEL_STEPS) / DICTATION_LEVEL_STEPS;
}

/** The wave after a new reading: the oldest bar leaves. The same array when nothing would change. */
export function pushLevel(levels: readonly number[], level: number, size: number = DICTATION_LEVEL_BARS): readonly number[] {
  if (levels.length === size && levels.every((value) => value === level)) return levels;
  return [...levels.slice(Math.max(0, levels.length - size + 1)), level];
}

/** True once the microphone has delivered silence for the whole time that counts. */
export function dictationSilent(silentSince: number | undefined, now: number): boolean {
  return silentSince !== undefined && now - silentSince >= DICTATION_SILENCE_MS;
}

/** Whether the person is pausing now: true, false, or undefined when nothing was read yet. */
export function dictationPaused(recent: readonly number[]): boolean | undefined {
  if (recent.length === 0) return undefined;
  return recent.length >= DICTATION_PAUSE_READINGS && recent.slice(-DICTATION_PAUSE_READINGS).every((rms) => rms < DICTATION_PAUSE_RMS);
}

/** Standard base64 of a clip; chunked, so a long recording never overflows the call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let start = 0; start < bytes.length; start += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(start, start + CHUNK));
  }
  return btoa(binary);
}
