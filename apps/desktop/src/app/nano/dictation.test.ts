import { describe, expect, it, vi } from 'vitest';
import {
  DICTATION_CHECKPOINT_MS,
  DICTATION_DEFAULT_MAX_BYTES,
  DICTATION_ERROR_COPY,
  DICTATION_KEEP_ON_ESCAPE_MS,
  DICTATION_LEVEL_BARS,
  DICTATION_NOTICE_COPY,
  DICTATION_SEGMENT_GRACE_MS,
  DICTATION_SEGMENT_MS,
  DICTATION_SILENCE_COPY,
  DICTATION_SILENCE_MS,
  bytesToBase64,
  canRecordAudio,
  dictationByteLimit,
  dictationClipError,
  dictationClock,
  dictationFailure,
  dictationLevel,
  dictationPaused,
  dictationRms,
  dictationRmsFromBytes,
  dictationSegmentDue,
  dictationSegmentFull,
  dictationSilent,
  insertAtCaret,
  pickDictationMime,
  pushLevel,
} from './dictation';
import type { LevelMeter } from './dictationLevelMeter';
import { PendingRecordings, partOf, pendingRowKey, type PendingRecording, type PendingStorage } from './dictationPendingStore.svelte';
import { Dictation, browserDictationEnvironment, type DictationEnvironment, type RecorderLike } from './dictationSession.svelte';
import { retryRecording } from './dictationTransport';
import { DictationSource, whenKeyChanges } from './dictationSource.svelte';
import { WAV_MIME, WavRecorder } from './wavRecorder';

describe('dictation guards', () => {
  it('prefers webm with opus and skips formats the recorder lacks', () => {
    expect(pickDictationMime(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickDictationMime((mime) => mime === 'audio/webm')).toBe('audio/webm');
    expect(pickDictationMime((mime) => mime.startsWith('audio/ogg'))).toBe('audio/ogg;codecs=opus');
    expect(pickDictationMime(() => false)).toBeUndefined();
    expect(pickDictationMime(() => {
      throw new Error('probe failed');
    })).toBeUndefined();
  });

  it('chooses WAV on native Linux even when MediaRecorder claims it can produce MP4', () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64', mediaDevices: { getUserMedia: vi.fn() } });
    vi.stubGlobal('AudioContext', class {});
    vi.stubGlobal('MediaRecorder', { isTypeSupported: (mime: string) => mime === 'audio/mp4' });
    try {
      expect(pickDictationMime(browserDictationEnvironment(true).isTypeSupported)).toBe('audio/wav');
      expect(pickDictationMime(browserDictationEnvironment(false).isTypeSupported)).toBe('audio/mp4');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes the size limit from the plan, else the 20 MiB default', () => {
    expect(dictationByteLimit(5_000_000)).toBe(5_000_000);
    expect(dictationByteLimit(1234.9)).toBe(1234);
    for (const missing of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(dictationByteLimit(missing)).toBe(DICTATION_DEFAULT_MAX_BYTES);
    }
  });

  it('has no time limit: a segment closes at five minutes, or just below the size limit', () => {
    expect(DICTATION_SEGMENT_MS).toBe(300_000);
    expect(dictationSegmentDue(299_999, 0, undefined, undefined)).toBe(false);
    expect(dictationSegmentDue(300_000, 0, undefined, undefined)).toBe(true);
    // Hours of speech are only more segments: no elapsed time stops a recording.
    expect(dictationSegmentDue(1_000, 10_000, 1_000_000, undefined)).toBe(false);
    // Room for the chunk in flight (an eighth of the limit, at most 256 KiB) stays below the limit.
    expect(dictationSegmentFull(1_000_000 - 70_000, 1_000_000)).toBe(true);
    expect(dictationSegmentFull(900, 1_000)).toBe(true);
    expect(dictationSegmentFull(100, 1_000)).toBe(false);
    expect(dictationSegmentDue(1_000, 900, 1_000, false)).toBe(true);
  });

  it('waits for a pause in speech past five minutes, but only for the grace period', () => {
    expect(dictationSegmentDue(DICTATION_SEGMENT_MS, 0, undefined, false)).toBe(false);
    expect(dictationSegmentDue(DICTATION_SEGMENT_MS, 0, undefined, true)).toBe(true);
    expect(dictationSegmentDue(DICTATION_SEGMENT_MS + DICTATION_SEGMENT_GRACE_MS - 1, 0, undefined, false)).toBe(false);
    expect(dictationSegmentDue(DICTATION_SEGMENT_MS + DICTATION_SEGMENT_GRACE_MS, 0, undefined, false)).toBe(true);
    // A segment near its size limit does not wait for anyone.
    expect(dictationSegmentDue(1_000, 900, 1_000, false)).toBe(true);
  });

  it('refuses an empty or oversized clip', () => {
    expect(dictationClipError(0, 100)).toBe('failed');
    expect(dictationClipError(101, 100)).toBe('too-large');
    expect(dictationClipError(100, 100)).toBeUndefined();
    expect(dictationClipError(5, undefined)).toBeUndefined();
  });

  it('maps microphone failures to the copy to show', () => {
    expect(dictationFailure({ name: 'NotAllowedError' })).toBe('denied');
    expect(dictationFailure({ name: 'SecurityError' })).toBe('denied');
    expect(dictationFailure({ name: 'NotFoundError' })).toBe('no-device');
    expect(dictationFailure({ name: 'DictationMicrophoneUnavailable' })).toBe('selected-device-unavailable');
    expect(dictationFailure(new Error('boom'))).toBe('failed');
    expect(dictationFailure(undefined)).toBe('failed');
    for (const copy of Object.values(DICTATION_ERROR_COPY)) expect(copy.length).toBeGreaterThan(10);
  });

  it('records only where the window has a microphone API and a recorder', () => {
    expect(canRecordAudio({ mediaDevices: { getUserMedia: () => undefined }, recorder: class {} })).toBe(true);
    expect(canRecordAudio({ mediaDevices: undefined, recorder: class {} })).toBe(false);
    expect(canRecordAudio({ mediaDevices: { getUserMedia: () => undefined }, recorder: undefined })).toBe(false);
    expect(canRecordAudio({ mediaDevices: {}, recorder: class {} })).toBe(false);
  });

  it('formats the running clock, with hours from one hour on', () => {
    expect([0, 999, 7_400, 61_000, 120_000].map(dictationClock)).toEqual(['0:00', '0:00', '0:07', '1:01', '2:00']);
    expect(dictationClock(-5)).toBe('0:00');
    expect(dictationClock(59 * 60_000 + 59_000)).toBe('59:59');
    expect(dictationClock(3_600_000)).toBe('1:00:00');
    expect(dictationClock(3_723_000)).toBe('1:02:03');
    expect(dictationClock(12 * 3_600_000 + 34 * 60_000 + 5_000)).toBe('12:34:05');
    expect(Object.values(DICTATION_NOTICE_COPY).every((copy) => copy.length > 10)).toBe(true);
  });

  it('reads the loudness of float and byte samples', () => {
    expect(dictationRms([])).toBe(0);
    expect(dictationRms([0, 0, 0])).toBe(0);
    expect(dictationRms([0.5, -0.5, 0.5, -0.5])).toBeCloseTo(0.5, 6);
    expect(dictationRmsFromBytes([])).toBe(0);
    expect(dictationRmsFromBytes([128, 128, 128])).toBe(0);
    expect(dictationRmsFromBytes([192, 64, 192, 64])).toBeCloseTo(0.5, 6);
  });

  it('keeps a still wave at the floor and lets a voice raise it', () => {
    expect(dictationLevel(0)).toBe(0);
    expect(dictationLevel(0.0029)).toBe(0);
    expect(dictationLevel(Number.NaN)).toBe(0);
    expect(dictationLevel(0.05)).toBeGreaterThan(0.4);
    expect(dictationLevel(0.5)).toBe(1);
    // A louder voice is never a lower bar.
    const steps = [0.004, 0.01, 0.03, 0.08, 0.2].map(dictationLevel);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
  });

  it('moves the wave one bar at a time and leaves a still wave alone', () => {
    const still = Array.from({ length: DICTATION_LEVEL_BARS }, () => 0);
    expect(pushLevel(still, 0)).toBe(still);
    const moved = pushLevel(still, 0.5);
    expect(moved).toHaveLength(DICTATION_LEVEL_BARS);
    expect(moved.at(-1)).toBe(0.5);
    expect(moved[0]).toBe(0);
    expect(pushLevel([], 0.25, 3)).toEqual([0.25]);
    expect(pushLevel([0.1, 0.2, 0.3], 0.4, 3)).toEqual([0.2, 0.3, 0.4]);
  });

  it('calls it silence only after three seconds without sound', () => {
    expect(DICTATION_SILENCE_MS).toBe(3_000);
    expect(dictationSilent(undefined, 10_000)).toBe(false);
    expect(dictationSilent(7_001, 10_000)).toBe(false);
    expect(dictationSilent(7_000, 10_000)).toBe(true);
    expect(DICTATION_SILENCE_COPY).toBe('Microphone hears no sound.');
  });

  it('knows a pause in speech from the last readings', () => {
    expect(dictationPaused([])).toBeUndefined();
    expect(dictationPaused([0, 0, 0])).toBe(false);
    expect(dictationPaused([0.2, 0.002, 0.002, 0.002, 0.002, 0.002])).toBe(true);
    expect(dictationPaused([0.002, 0.002, 0.002, 0.002, 0.2])).toBe(false);
  });

  it('encodes a long clip to base64 without overflowing the stack', () => {
    expect(bytesToBase64(new Uint8Array([0, 1, 2]))).toBe('AAEC');
    const long = new Uint8Array(200_000).map((_, index) => index % 251);
    expect(Buffer.from(bytesToBase64(long), 'base64').equals(Buffer.from(long))).toBe(true);
  });
});

describe('insertAtCaret', () => {
  it('inserts at the caret and keeps the words apart', () => {
    expect(insertAtCaret('', 0, 'hello')).toEqual({ text: 'hello', caret: 5 });
    expect(insertAtCaret('fix the', 7, 'tests')).toEqual({ text: 'fix the tests', caret: 13 });
    expect(insertAtCaret('fix the ', 8, 'tests')).toEqual({ text: 'fix the tests', caret: 13 });
    expect(insertAtCaret('fix tests', 3, 'the')).toEqual({ text: 'fix the tests', caret: 8 });
    expect(insertAtCaret('line one\n', 9, 'two')).toEqual({ text: 'line one\ntwo', caret: 12 });
  });

  it('trims the words and ignores empty ones', () => {
    expect(insertAtCaret('a', 1, '  b  \n')).toEqual({ text: 'a b', caret: 3 });
    expect(insertAtCaret('abc', 1, '   ')).toEqual({ text: 'abc', caret: 1 });
  });

  it('clamps a caret outside the text', () => {
    expect(insertAtCaret('abc', 99, 'd')).toEqual({ text: 'abc d', caret: 5 });
    expect(insertAtCaret('abc', -4, 'x')).toEqual({ text: 'x abc', caret: 2 });
    expect(insertAtCaret('abc', Number.NaN, 'd')).toEqual({ text: 'abc d', caret: 5 });
  });
});

// ---- the recording session, over fake browser seams ------------------------

class FakeRecorder implements RecorderLike {
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  slice = 0;
  stops = 0;
  /** What the final `dataavailable` of `stop()` delivers. */
  last = new Blob([new Uint8Array([9])]);
  start(timesliceMs: number): void {
    this.slice = timesliceMs;
  }
  /** When true, `stop()` waits: a test calls `finish()` later, so recorders can report in any order. */
  defer = false;
  stop(): void {
    this.stops += 1;
    if (!this.defer) this.finish();
  }
  /** The last chunk and the stop event of a recorder that was asked to stop. */
  finish(): void {
    this.ondataavailable?.({ data: this.last });
    this.onstop?.();
  }
  emit(bytes: number): void {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
}

const SCOPE = 'chat:session-1';
/** The fake clock of the recording environment; stores under test read the same time. */
const CLOCK_START = 1_000_000;

function rig(options: { available?: boolean; denied?: unknown; supported?: string[]; errorCopy?: (cause: unknown) => string; pending?: PendingRecordings; scope?: () => string; meter?: boolean } = {}) {
  /** The first recorder exists before the recording starts, so a test can prepare it; later ones are made as segments rotate. */
  const recorder = new FakeRecorder();
  const recorders: FakeRecorder[] = [];
  const pending = options.pending ?? new PendingRecordings(undefined, () => CLOCK_START);
  const track = { stop: vi.fn() };
  let clock = CLOCK_START;
  const intervals = new Map<number, () => void>();
  let nextHandle = 1;
  const requests: string[] = [];
  const level: { rms: number | undefined; closed: number } = { rms: 0, closed: 0 };
  /** While `hold` is set, the microphone request waits for `grant()`, as it does with the permission prompt open. */
  const microphone = { hold: false, grant: (): void => undefined };
  const meter: LevelMeter = { read: () => level.rms, close: () => void (level.closed += 1) };
  const environment: DictationEnvironment = {
    available: options.available ?? true,
    isTypeSupported: (mime) => (options.supported ?? ['audio/webm;codecs=opus']).includes(mime),
    requestMicrophone: async () => {
      requests.push('microphone');
      if (microphone.hold) await new Promise<void>((resolve) => (microphone.grant = resolve));
      if (options.denied !== undefined) throw options.denied;
      return { getTracks: () => [track] } as unknown as MediaStream;
    },
    createRecorder: (_stream, mimeType) => {
      requests.push(`recorder ${mimeType}`);
      const next = recorders.length === 0 ? recorder : new FakeRecorder();
      recorders.push(next);
      return next;
    },
    ...(options.meter ? { createLevelMeter: () => meter } : {}),
    now: () => clock,
    setInterval: (callback) => {
      intervals.set(nextHandle, callback);
      return nextHandle++;
    },
    clearInterval: (handle) => void intervals.delete(handle as number),
  };
  const sent: { audioBase64: string; mimeType: string }[] = [];
  const texts: string[] = [];
  /** Whether each delivery of words was the last of its recording. */
  const finals: boolean[] = [];
  let answer: (request: { audioBase64: string; mimeType: string }) => Promise<{ text: string }> = async (request) => {
    sent.push(request);
    return { text: ' hello there ' };
  };
  let maxBytes: number | undefined;
  const session = new Dictation(
    { dictate: (request) => answer(request) },
    {
      maxBytes: () => maxBytes,
      onText: (text, _scope, final) => {
        texts.push(text);
        finals.push(final);
      },
      scope: options.scope ?? (() => SCOPE),
      pending,
      ...(options.errorCopy ? { errorCopy: options.errorCopy } : {}),
    },
    environment,
  );
  return {
    session,
    pending,
    recorder,
    recorders,
    /** The recorder that is recording now. */
    get live(): FakeRecorder {
      return recorders[recorders.length - 1] ?? recorder;
    },
    track,
    sent,
    texts,
    finals,
    requests,
    intervals,
    level,
    microphone,
    advance(ms: number) {
      clock += ms;
      for (const callback of [...intervals.values()]) callback();
    },
    setAnswer(next: typeof answer) {
      answer = next;
    },
    setMaxBytes(value: number | undefined) {
      maxBytes = value;
    },
  };
}

/** Lets promise chains and Blob reads finish (a Blob read takes a real turn). */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

describe('dictation session', () => {
  it('uses WAV on native Linux without probing or constructing the advertised MP4 recorder', () => {
    const probe = vi.fn((mime: string) => mime === 'audio/mp4');
    const constructed = vi.fn();
    class AdvertisedRecorder {
      static isTypeSupported = probe;
      constructor() {
        constructed();
      }
    }
    vi.stubGlobal('MediaRecorder', AdvertisedRecorder);
    vi.stubGlobal('AudioContext', class {});
    const stream = {} as MediaStream;
    try {
      vi.stubGlobal('navigator', { platform: 'Linux x86_64', mediaDevices: { getUserMedia: vi.fn() } });
      const linux = browserDictationEnvironment(true);
      expect(linux.available).toBe(true);
      expect(pickDictationMime(linux.isTypeSupported)).toBe(WAV_MIME);
      expect(linux.createRecorder(stream, WAV_MIME)).toBeInstanceOf(WavRecorder);
      expect(probe).not.toHaveBeenCalled();
      expect(constructed).not.toHaveBeenCalled();
      expect(pickDictationMime(browserDictationEnvironment(false).isTypeSupported)).toBe('audio/mp4');

      for (const platform of ['Win32', 'MacIntel']) {
        vi.stubGlobal('navigator', { platform, mediaDevices: { getUserMedia: vi.fn() } });
        expect(pickDictationMime(browserDictationEnvironment(true).isTypeSupported)).toBe('audio/mp4');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['audio/mp4', WAV_MIME])('reports missing %s recording bytes as capture failure, without uploading', async (mime) => {
    const test = rig({ supported: [mime] });
    test.recorder.last = new Blob();
    await test.session.start();
    test.session.stop();
    await settle();
    expect(test.session.error).toBe(DICTATION_ERROR_COPY.failed);
    expect(test.session.phase).toBe('idle');
    expect(test.sent).toEqual([]);
    expect(test.pending.get(SCOPE)).toBeUndefined();
  });

  it('records, sends one clip and hands back the trimmed words', async () => {
    const test = rig();
    await test.session.toggle();
    expect(test.session.phase).toBe('recording');
    expect(test.requests).toEqual(['microphone', 'recorder audio/webm;codecs=opus']);
    expect(test.recorder.slice).toBe(1_000);
    test.recorder.emit(3);
    test.advance(2_500);
    expect(test.session.elapsedMs).toBe(2_500);
    await test.session.toggle();
    await settle();
    expect(test.sent).toHaveLength(1);
    expect(test.sent[0]!.mimeType).toBe('audio/webm;codecs=opus');
    expect(Buffer.from(test.sent[0]!.audioBase64, 'base64')).toEqual(Buffer.from([0, 0, 0, 9]));
    expect(test.texts).toEqual(['hello there']);
    expect(test.session.phase).toBe('idle');
    expect(test.session.error).toBeUndefined();
    // No audio is kept: the microphone is released and the recorder forgets its handlers.
    expect(test.track.stop).toHaveBeenCalledTimes(1);
    expect(test.recorder.ondataavailable).toBeNull();
    expect(test.intervals.size).toBe(0);
  });

  it('settles only once when the recording completion callback is repeated', async () => {
    const test = rig();
    await test.session.start();
    const finish = test.recorder.onstop!;
    test.session.stop();
    finish();
    await settle();
    expect(test.sent).toHaveLength(1);
    expect(test.texts).toEqual(['hello there']);
    expect(test.session.error).toBeUndefined();
  });

  it('keeps recognized audio in its origin when the composer changes scope before delivery', async () => {
    let scope = 'new:a';
    const test = rig({ scope: () => scope });
    let complete!: (result: { text: string }) => void;
    test.setAnswer(() => new Promise((resolve) => { complete = resolve; }));
    await test.session.start();
    test.session.stop();
    await settle();
    scope = 'new:b';
    complete({ text: 'only for the first workspace' });
    await settle();
    expect(test.texts).toEqual([]);
    expect(test.pending.visible('new:a')?.reason).toBe('unsent');
    expect(test.pending.visible('new:b')).toBeUndefined();
  });

  it('says so and records nothing when the window cannot record', async () => {
    const none = rig({ available: false });
    await none.session.start();
    expect([none.session.phase, none.session.error, none.requests]).toEqual(['idle', DICTATION_ERROR_COPY.unsupported, []]);
    const noFormat = rig({ supported: [] });
    await noFormat.session.start();
    expect(noFormat.session.error).toBe(DICTATION_ERROR_COPY.unsupported);
    expect(noFormat.requests).toEqual([]);
  });

  it('explains a refused or missing microphone', async () => {
    const denied = rig({ denied: { name: 'NotAllowedError' } });
    await denied.session.start();
    expect([denied.session.phase, denied.session.error]).toEqual(['idle', DICTATION_ERROR_COPY.denied]);
    const missing = rig({ denied: { name: 'NotFoundError' } });
    await missing.session.start();
    expect(missing.session.error).toBe(DICTATION_ERROR_COPY['no-device']);
  });

  it('cancels without sending and releases the microphone', async () => {
    const test = rig();
    await test.session.start();
    test.recorder.emit(100);
    test.session.cancel();
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.session.error).toBeUndefined();
    expect(test.sent).toEqual([]);
    expect(test.texts).toEqual([]);
    expect(test.track.stop).toHaveBeenCalledTimes(1);
    expect(test.intervals.size).toBe(0);
  });

  it('drops a late answer after cancel', async () => {
    const test = rig();
    let release: (value: { text: string }) => void = () => undefined;
    test.setAnswer(() => new Promise((resolve) => (release = resolve)));
    await test.session.start();
    test.recorder.emit(4);
    await test.session.toggle();
    await settle();
    expect(test.session.phase).toBe('sending');
    test.session.cancel();
    release({ text: 'too late' });
    await settle();
    expect(test.texts).toEqual([]);
    expect(test.session.phase).toBe('idle');
  });

  it('uploads nothing when the clip is cancelled while it is still being read', async () => {
    const test = rig();
    await test.session.start();
    test.recorder.emit(4);
    // `stop()` ends the recording and `finish()` waits for the Blob read; no turn passes before the cancel.
    test.session.stop();
    expect(test.session.phase).toBe('sending');
    test.session.cancel();
    await settle();
    expect(test.sent).toEqual([]);
    expect(test.texts).toEqual([]);
    expect(test.session.phase).toBe('idle');
    expect(test.session.error).toBeUndefined();
  });

  it('refuses a clip over the limit without sending it', async () => {
    const test = rig();
    test.setMaxBytes(10);
    test.recorder.last = new Blob([new Uint8Array(100)]);
    await test.session.start();
    await test.session.toggle();
    await settle();
    expect(test.sent).toEqual([]);
    expect(test.session.error).toBe(DICTATION_ERROR_COPY['too-large']);
    expect(test.track.stop).toHaveBeenCalledTimes(1);
  });

  it('reports no recognized speech as an error, not as empty text', async () => {
    const test = rig();
    test.setAnswer(async () => ({ text: '   ' }));
    await test.session.start();
    await test.session.toggle();
    await settle();
    expect(test.texts).toEqual([]);
    expect(test.session.error).toBe(DICTATION_ERROR_COPY.empty);
  });

  it('reports an account failure as fixed copy', async () => {
    const test = rig();
    test.setAnswer(async () => {
      throw { code: 'credits-exhausted', message: 'raw server text' };
    });
    await test.session.start();
    await test.session.toggle();
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.session.error).toBe('You are out of Nano credits.');
    test.session.clearError();
    expect(test.session.error).toBeUndefined();
  });

  it('reports a provider failure with the given copy', async () => {
    const copy = 'The speech service refused the API key. Check it in Settings.';
    const test = rig({ errorCopy: (cause) => (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'invalid-key' ? copy : 'other') });
    test.setAnswer(async () => {
      throw { code: 'invalid-key' };
    });
    await test.session.start();
    await test.session.toggle();
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.session.error).toBe(copy);
    expect(test.texts).toEqual([]);
  });

  it('ignores a second start while busy and can record again afterwards', async () => {
    const test = rig();
    await test.session.start();
    await test.session.start();
    expect(test.requests.filter((request) => request === 'microphone')).toHaveLength(1);
    await test.session.toggle();
    await settle();
    expect(test.texts).toHaveLength(1);
    await test.session.start();
    expect(test.session.phase).toBe('recording');
  });

  it('abandons a recording whose recorder fails', async () => {
    const test = rig();
    await test.session.start();
    test.recorder.onerror?.(new Error('device lost'));
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.session.error).toBe(DICTATION_ERROR_COPY.failed);
    expect(test.sent).toEqual([]);
    expect(test.track.stop).toHaveBeenCalledTimes(1);
  });
});

describe('a recording and the source it started with', () => {
  /** A Nano source over an account whose whole status can be replaced, as a token refresh does. */
  function nanoRig() {
    let status = { revision: 1, dictation: true };
    const account = {
      get canDictate(): boolean {
        return status.dictation;
      },
      dictationMaxBytes: 5_000_000,
    };
    const source = new DictationSource({ settings: () => Promise.reject(new Error('not read')) }, account);
    const test = rig();
    // What the dictation button wires: the guard runs whenever the effect re-runs.
    const guard = whenKeyChanges(source.key, () => test.session.cancel('teardown'));
    return {
      test,
      source,
      refresh(next: Partial<typeof status> = {}) {
        status = { ...status, revision: status.revision + 1, ...next };
        guard(source.key);
      },
    };
  }

  /** Records one clip and leaves it uploading until `release` is called. */
  async function upload(test: ReturnType<typeof rig>): Promise<(text: string) => void> {
    let release: (value: { text: string }) => void = () => undefined;
    test.setAnswer(() => new Promise((resolve) => (release = resolve)));
    await test.session.start();
    test.recorder.emit(4);
    await test.session.toggle();
    await settle();
    expect(test.session.phase).toBe('sending');
    return (text) => release({ text });
  }

  it('keeps a clip that is uploading when the account status is only refreshed', async () => {
    const { test, source, refresh } = nanoRig();
    expect(source.active).toBe('nano');
    const finish = await upload(test);
    refresh();
    refresh();
    expect(source.active).toBe('nano');
    expect(test.session.phase).toBe('sending');
    finish('kept words');
    await settle();
    expect(test.texts).toEqual(['kept words']);
    expect(test.session.error).toBeUndefined();
  });

  it('keeps the clip as unsent when the source stops being available', async () => {
    const { test, source, refresh } = nanoRig();
    const finish = await upload(test);
    refresh({ dictation: false });
    expect(source.active).toBeUndefined();
    expect(test.session.phase).toBe('idle');
    finish('too late');
    await settle();
    // The late words are dropped; the audio is not.
    expect(test.texts).toEqual([]);
    expect(test.pending.get(SCOPE)?.reason).toBe('unsent');
  });

  it('keeps a recording whose source changes while it runs', async () => {
    const { test, refresh } = nanoRig();
    await test.session.start();
    test.recorder.emit(6);
    refresh({ dictation: false });
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.sent).toEqual([]);
    expect(test.pending.get(SCOPE)?.reason).toBe('unsent');
    expect(test.pending.get(SCOPE)?.blob.size).toBe(7);
  });
});

describe('a recording is never lost', () => {
  const kept = (test: ReturnType<typeof rig>) => test.pending.get(SCOPE);

  it('keeps the clip when transcription fails, with the error copy', async () => {
    const test = rig();
    test.setAnswer(async () => {
      throw { code: 'credits-exhausted' };
    });
    await test.session.start();
    test.recorder.emit(3);
    test.advance(2_500);
    await test.session.toggle();
    await settle();
    expect(test.session.error).toBe('You are out of Nano credits.');
    const pending = kept(test);
    expect(pending).toMatchObject({ scope: SCOPE, reason: 'failed', mimeType: 'audio/webm;codecs=opus', durationMs: 2_500, error: 'You are out of Nano credits.' });
    expect(pending?.blob.size).toBe(4);
  });

  it('keeps the clip when no speech was recognized', async () => {
    const test = rig();
    test.setAnswer(async () => ({ text: '  ' }));
    await test.session.start();
    await test.session.toggle();
    await settle();
    expect(kept(test)?.reason).toBe('empty');
    expect(test.texts).toEqual([]);
  });

  it('keeps a clip that is too large to send', async () => {
    const test = rig();
    test.setMaxBytes(10);
    test.recorder.last = new Blob([new Uint8Array(100)]);
    await test.session.start();
    await test.session.toggle();
    await settle();
    expect(test.sent).toEqual([]);
    expect(kept(test)?.reason).toBe('too-large');
  });

  it('leaves nothing behind after a success', async () => {
    const test = rig();
    await test.session.start();
    await test.session.toggle();
    await settle();
    expect(test.texts).toEqual(['hello there']);
    expect(kept(test)).toBeUndefined();
  });

  it('retries a kept clip with the source active now and reports the new error', async () => {
    const test = rig();
    test.setAnswer(async () => {
      throw { code: 'credits-exhausted' };
    });
    await test.session.start();
    test.recorder.emit(3);
    await test.session.toggle();
    await settle();
    const clip = kept(test);
    expect(clip).toBeDefined();
    const failing = await retryRecording(clip!, { dictate: async () => Promise.reject({ code: 'credits-exhausted' }) }, undefined);
    expect(failing).toEqual({ ok: false, reason: 'failed', error: 'You are out of Nano credits.' });
    expect(await retryRecording(clip!, { dictate: async () => ({ text: '  ' }) }, undefined)).toMatchObject({ ok: false, reason: 'empty' });
    expect(await retryRecording(clip!, { dictate: async () => ({ text: 'x' }) }, 1)).toMatchObject({ ok: false, reason: 'too-large' });
    const sent: string[] = [];
    const invalid = await retryRecording(
      { blob: new Blob(), mimeType: clip!.mimeType },
      {
        dictate: async () => {
          sent.push('invalid');
          return { text: 'x' };
        },
      },
      undefined,
    );
    expect(invalid).toMatchObject({ ok: false, reason: 'failed' });
    const retried = await retryRecording(
      clip!,
      {
        dictate: async (request) => {
          sent.push(request.mimeType);
          return { text: ' recovered ' };
        },
      },
      undefined,
    );
    expect(retried).toEqual({ ok: true, text: 'recovered' });
    expect(sent).toEqual(['audio/webm;codecs=opus']);
    // Success is the caller's cue to delete the clip.
    await test.pending.remove(SCOPE, clip!.id);
    expect(kept(test)).toBeUndefined();
  });

  it('drops a recording that Esc ends before five seconds', async () => {
    const test = rig();
    await test.session.start();
    test.recorder.emit(100);
    test.advance(DICTATION_KEEP_ON_ESCAPE_MS - 1);
    test.session.cancel();
    await settle();
    expect(kept(test)).toBeUndefined();
    expect(test.sent).toEqual([]);
    expect(test.session.phase).toBe('idle');
  });

  it('keeps a recording that Esc ends after five seconds, unsent', async () => {
    const test = rig();
    await test.session.start();
    test.recorder.emit(100);
    test.advance(DICTATION_KEEP_ON_ESCAPE_MS);
    test.session.cancel();
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.sent).toEqual([]);
    expect(test.texts).toEqual([]);
    expect(kept(test)).toMatchObject({ reason: 'unsent', durationMs: DICTATION_KEEP_ON_ESCAPE_MS });
    expect(kept(test)?.blob.size).toBe(101);
    expect(test.track.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps a recording when the composer is destroyed, however short', async () => {
    const test = rig();
    await test.session.start();
    test.recorder.emit(8);
    test.session.cancel('teardown');
    await settle();
    expect(test.sent).toEqual([]);
    expect(kept(test)?.reason).toBe('unsent');
    expect(test.session.phase).toBe('idle');
  });

  it('keeps what was said when the recorder fails mid-speech', async () => {
    const test = rig();
    await test.session.start();
    test.recorder.emit(7);
    test.advance(3_000);
    test.recorder.onerror?.(new Error('device lost'));
    await settle();
    expect(test.session.error).toBe(DICTATION_ERROR_COPY.failed);
    expect(kept(test)).toMatchObject({ reason: 'failed', durationMs: 3_000, error: DICTATION_ERROR_COPY.failed });
    expect(kept(test)?.blob.size).toBe(7);
    expect(test.sent).toEqual([]);
  });

  it('refuses a new recording while one is waiting in the scope', async () => {
    const test = rig();
    test.setAnswer(async () => {
      throw { code: 'credits-exhausted' };
    });
    await test.session.start();
    await test.session.toggle();
    await settle();
    test.requests.length = 0;
    await test.session.start();
    expect(test.session.phase).toBe('idle');
    expect(test.session.notice).toBe('previous-recording');
    expect(test.requests).toEqual([]);
    await test.pending.remove(SCOPE);
    await test.session.start();
    expect(test.session.phase).toBe('recording');
  });
});

// ---- written before sending, checkpoints, the scope fixed at start ---------

/** A storage over a map, to see what a fresh window would load. */
function rowsStorage() {
  const rows = new Map<string, PendingRecording>();
  const storage: PendingStorage = {
    load: async () => [...rows.values()],
    put: async (item) => void rows.set(pendingRowKey(item.scope, partOf(item)), item),
    delete: async (scope, part) => {
      for (const [key, row] of [...rows]) if (row.scope === scope && (part === undefined || partOf(row) === part)) rows.delete(key);
    },
  };
  return { rows, storage };
}

describe('a recording survives a closed or dead app', () => {
  it('has the clip in the storage before the upload starts and nothing after a success', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    const seen: (string | undefined)[] = [];
    test.setAnswer(async () => {
      seen.push(rows.get(SCOPE)?.reason);
      return { text: 'done' };
    });
    await test.session.start();
    test.recorder.emit(3);
    await test.session.toggle();
    await settle();
    expect(seen).toEqual(['unsent']);
    expect(test.texts).toEqual(['done']);
    expect(rows.size).toBe(0);
  });

  it('leaves an unsent clip that a fresh store loads when the app dies during the upload', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    test.recorder.emit(3);
    test.advance(2_000);
    await test.session.toggle();
    await settle();
    expect(test.session.phase).toBe('sending');
    expect(rows.get(SCOPE)).toMatchObject({ reason: 'unsent', durationMs: 2_000 });
    const reopened = new PendingRecordings(storage, () => CLOCK_START);
    await reopened.load();
    expect(reopened.get(SCOPE)).toMatchObject({ reason: 'unsent', mimeType: 'audio/webm;codecs=opus' });
    expect(reopened.get(SCOPE)?.blob.size).toBe(4);
  });

  it('saves a checkpoint after five seconds of recording and not before, then every five seconds', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    await test.session.start();
    test.recorder.emit(10);
    test.advance(DICTATION_CHECKPOINT_MS - 1);
    await settle();
    expect(rows.size).toBe(0);
    test.advance(1);
    await settle();
    expect(rows.get(SCOPE)).toMatchObject({ reason: 'unsent', durationMs: DICTATION_CHECKPOINT_MS });
    expect(rows.get(SCOPE)?.blob.size).toBe(10);
    test.recorder.emit(5);
    test.advance(DICTATION_CHECKPOINT_MS - 1);
    await settle();
    expect(rows.get(SCOPE)?.blob.size).toBe(10);
    test.advance(1);
    await settle();
    expect(rows.get(SCOPE)?.blob.size).toBe(15);
    expect(rows.get(SCOPE)?.durationMs).toBe(2 * DICTATION_CHECKPOINT_MS);
  });

  it('keeps the checkpoint as the clip when the app comes back, and does not offer it while recording', async () => {
    const { storage } = rowsStorage();
    const pending = new PendingRecordings(storage, () => CLOCK_START);
    const test = rig({ pending });
    await test.session.start();
    test.recorder.emit(10);
    test.advance(DICTATION_CHECKPOINT_MS);
    await settle();
    expect(pending.get(SCOPE)).toBeDefined();
    expect(pending.visible(SCOPE)).toBeUndefined();
    const reopened = new PendingRecordings(storage, () => CLOCK_START);
    await reopened.load();
    expect(reopened.visible(SCOPE)?.reason).toBe('unsent');
  });

  it('leaves nothing when Esc ends a recording, or an upload of a clip, shorter than five seconds', async () => {
    const { rows, storage } = rowsStorage();
    const pending = new PendingRecordings(storage, () => CLOCK_START);
    const test = rig({ pending });
    await test.session.start();
    test.recorder.emit(10);
    test.advance(1_000);
    test.session.cancel();
    await settle();
    expect(rows.size).toBe(0);
    expect(pending.get(SCOPE)).toBeUndefined();

    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    test.recorder.emit(10);
    test.advance(2_000);
    await test.session.toggle();
    await settle();
    expect(rows.get(SCOPE)?.reason).toBe('unsent');
    test.session.cancel();
    await settle();
    expect(rows.size).toBe(0);
    expect(pending.get(SCOPE)).toBeUndefined();
    expect(test.session.phase).toBe('idle');
  });

  it('keeps an upload that Esc ends after five seconds', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    test.recorder.emit(10);
    test.advance(DICTATION_KEEP_ON_ESCAPE_MS);
    await test.session.toggle();
    await settle();
    test.session.cancel();
    await settle();
    expect(rows.get(SCOPE)?.reason).toBe('unsent');
  });

  it('keeps the clip under the scope the recording started in when the composer moves on', async () => {
    const { rows, storage } = rowsStorage();
    let scope = 'chat:a';
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START), scope: () => scope });
    test.setAnswer(async () => {
      throw { code: 'credits-exhausted' };
    });
    await test.session.start();
    test.recorder.emit(10);
    test.advance(DICTATION_CHECKPOINT_MS);
    scope = 'chat:b';
    await test.session.toggle();
    await settle();
    expect(rows.get('chat:a')).toMatchObject({ reason: 'failed' });
    expect(rows.has('chat:b')).toBe(false);
    expect(test.pending.get('chat:b')).toBeUndefined();
  });

  it('holds the clip while it records or sends and lets go when idle again', async () => {
    const test = rig();
    test.setAnswer(async () => {
      throw { code: 'credits-exhausted' };
    });
    await test.session.start();
    test.recorder.emit(10);
    test.advance(DICTATION_CHECKPOINT_MS);
    expect(test.pending.visible(SCOPE)).toBeUndefined();
    await test.session.toggle();
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.pending.visible(SCOPE)?.reason).toBe('failed');
  });

  it('keeps what was recorded under the same id when the recorder fails', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    await test.session.start();
    test.recorder.emit(10);
    test.advance(DICTATION_CHECKPOINT_MS);
    await settle();
    const checkpoint = rows.get(SCOPE);
    test.recorder.onerror?.(new Error('device lost'));
    await settle();
    expect(rows.get(SCOPE)).toMatchObject({ id: checkpoint?.id, reason: 'failed' });
  });
});

// ---- a recording of any length: segments, background transcription, order --

/** One more segment: some audio, then the clock moves to the next cut. */
async function pass(test: ReturnType<typeof rig>, ms: number = DICTATION_SEGMENT_MS): Promise<void> {
  test.live.emit(10);
  test.advance(ms);
  await settle();
  await settle();
}

describe('a recording of any length', () => {
  it('goes on past ten minutes and cuts a segment every five, each sent in the background', async () => {
    const test = rig();
    let inFlight = 0;
    let peak = 0;
    test.setAnswer(async (request) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      test.sent.push(request);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
      return { text: `part ${test.sent.length}` };
    });
    await test.session.start();
    for (let segment = 1; segment <= 12; segment += 1) {
      await pass(test);
      expect(test.session.phase).toBe('recording');
    }
    // An hour in: still recording, no limit notice, twelve segments sent while the thirteenth runs.
    expect(test.session.elapsedMs).toBe(12 * DICTATION_SEGMENT_MS);
    expect(test.recorders).toHaveLength(13);
    expect(test.recorders.slice(0, 12).every((recorder) => recorder.stops === 1)).toBe(true);
    expect(test.live.stops).toBe(0);
    expect(test.session.notice).toBeUndefined();
    expect(test.session.error).toBeUndefined();
    expect(test.texts).toEqual(Array.from({ length: 12 }, (_, index) => `part ${index + 1}`));
    expect(test.finals.every((final) => !final)).toBe(true);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    await settle();
    expect(test.texts).toHaveLength(13);
    expect(test.finals.at(-1)).toBe(true);
    expect(peak).toBe(1);
    expect(test.session.phase).toBe('idle');
    expect(test.pending.get(SCOPE)).toBeUndefined();
    expect(test.track.stop).toHaveBeenCalledTimes(1);
    expect(test.intervals.size).toBe(0);
  });

  it('starts the next recorder on the same stream before the old one stops', async () => {
    const test = rig();
    const order: string[] = [];
    await test.session.start();
    const first = test.recorder;
    const originalStop = first.stop.bind(first);
    first.stop = () => {
      order.push(`stop first (recorders: ${test.recorders.length})`);
      originalStop();
    };
    test.live.emit(10);
    test.advance(DICTATION_SEGMENT_MS);
    expect(order).toEqual(['stop first (recorders: 2)']);
    expect(test.requests.filter((request) => request === 'microphone')).toHaveLength(1);
    expect(test.recorders[1]?.slice).toBe(1_000);
    expect(test.track.stop).not.toHaveBeenCalled();
    await settle();
  });

  it('transcribes one segment at a time and puts the words in in order', async () => {
    const test = rig();
    const waiting: ((value: { text: string }) => void)[] = [];
    let inFlight = 0;
    let peak = 0;
    test.setAnswer(
      () =>
        new Promise((resolve) => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          waiting.push((value) => {
            inFlight -= 1;
            resolve(value);
          });
        }),
    );
    await test.session.start();
    for (let segment = 0; segment < 3; segment += 1) await pass(test);
    // Three segments are closed, one request is out.
    expect(waiting).toHaveLength(1);
    expect(test.texts).toEqual([]);
    waiting[0]?.({ text: 'one' });
    await settle();
    expect(waiting).toHaveLength(2);
    expect(test.texts).toEqual(['one']);
    waiting[1]?.({ text: 'two' });
    await settle();
    waiting[2]?.({ text: 'three' });
    await settle();
    expect(test.texts).toEqual(['one', 'two', 'three']);
    expect(peak).toBe(1);
    expect(test.session.phase).toBe('recording');
  });

  it('puts the words that come after the stop in together, as the last delivery', async () => {
    const test = rig();
    const waiting: ((value: { text: string }) => void)[] = [];
    test.setAnswer(() => new Promise((resolve) => waiting.push(resolve)));
    await test.session.start();
    await pass(test);
    await pass(test);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    expect(test.session.phase).toBe('sending');
    for (const [index, words] of ['one', 'two', 'three'].entries()) {
      waiting[index]?.({ text: words });
      await settle();
    }
    expect(test.texts).toEqual(['one two three']);
    expect(test.finals).toEqual([true]);
    expect(test.session.phase).toBe('idle');
    expect(test.pending.get(SCOPE)).toBeUndefined();
  });

  it('keeps the earlier words in the field and the send for the last delivery', async () => {
    const test = rig();
    let calls = 0;
    test.setAnswer(async () => ({ text: ++calls === 1 ? 'first part' : 'last part' }));
    await test.session.start();
    await pass(test);
    expect(test.texts).toEqual(['first part']);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    expect(test.texts).toEqual(['first part', 'last part']);
    expect(test.finals).toEqual([false, true]);
  });

  it('still finishes the send when the last stretch had nothing to add', async () => {
    const test = rig();
    let calls = 0;
    test.setAnswer(async () => ({ text: ++calls === 1 ? 'all of it' : '  ' }));
    await test.session.start();
    await pass(test);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    expect(test.texts).toEqual(['all of it', '']);
    expect(test.finals).toEqual([false, true]);
    expect(test.session.error).toBeUndefined();
    expect(test.pending.get(SCOPE)).toBeUndefined();
  });

  it('treats a silent stretch in the middle as silence, not as a failure', async () => {
    const test = rig();
    const answers = ['', 'middle', 'end'];
    test.setAnswer(async () => ({ text: answers.shift() ?? '' }));
    await test.session.start();
    await pass(test);
    await pass(test);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    expect(test.texts).toEqual(['middle', 'end']);
    expect(test.session.error).toBeUndefined();
    expect(test.pending.get(SCOPE)).toBeUndefined();
  });

  it('reports a recording that was silent from start to end', async () => {
    const test = rig();
    test.setAnswer(async () => ({ text: '' }));
    await test.session.start();
    await pass(test);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    expect(test.texts).toEqual([]);
    expect(test.session.error).toBe(DICTATION_ERROR_COPY.empty);
    expect(test.pending.segments(SCOPE).map((item) => item.reason)).toEqual(['empty', 'empty']);
  });

  it('closes a segment that nears the plan size limit and goes on recording', async () => {
    const test = rig();
    test.setMaxBytes(1_000);
    await test.session.start();
    test.recorder.emit(500);
    expect(test.recorders).toHaveLength(1);
    test.recorder.emit(450);
    await settle();
    await settle();
    expect(test.recorders).toHaveLength(2);
    expect(test.recorder.stops).toBe(1);
    expect(test.session.phase).toBe('recording');
    expect(test.sent).toHaveLength(1);
    expect(test.texts).toEqual(['hello there']);
    expect(test.session.notice).toBeUndefined();
  });

  it('keeps a failed segment and every later one, goes on recording and keeps the order', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    let calls = 0;
    test.setAnswer(async (request) => {
      calls += 1;
      test.sent.push(request);
      if (calls === 2) throw { code: 'credits-exhausted' };
      return { text: `part ${calls}` };
    });
    await test.session.start();
    for (let segment = 0; segment < 3; segment += 1) await pass(test);
    expect(test.texts).toEqual(['part 1']);
    expect(test.session.error).toBe('You are out of Nano credits.');
    // The recording is not interrupted and nothing after the failed segment is sent.
    expect(test.session.phase).toBe('recording');
    expect(test.recorders).toHaveLength(4);
    expect(test.sent).toHaveLength(2);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    await settle();
    expect(test.sent).toHaveLength(2);
    expect(test.texts).toEqual(['part 1']);
    expect(test.session.phase).toBe('idle');
    const waiting = test.pending.segments(SCOPE);
    expect(waiting.map(partOf)).toEqual([1, 2, 3]);
    expect(waiting.map((item) => item.reason)).toEqual(['failed', 'unsent', 'unsent']);
    expect(waiting[0]?.error).toBe('You are out of Nano credits.');
    expect(new Set(waiting.map((item) => item.id)).size).toBe(1);
    expect(rows.size).toBe(3);
    expect(test.pending.visible(SCOPE)?.id).toBe(waiting[0]?.id);
    // The failed segment and the one after it ran five minutes each; the last one was stopped at once.
    expect(test.pending.durationMs(SCOPE)).toBe(2 * DICTATION_SEGMENT_MS);
  });

  it('does not put words into a composer the recording did not start in, and keeps their segment', async () => {
    let scope = 'chat:a';
    const test = rig({ scope: () => scope });
    await test.session.start();
    scope = 'chat:b';
    await pass(test);
    expect(test.texts).toEqual([]);
    expect(test.pending.get('chat:a')?.reason).toBe('unsent');
    expect(test.session.phase).toBe('recording');
  });

  it('keeps every segment when the composer is torn down mid-recording', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    await pass(test);
    await pass(test);
    test.live.emit(10);
    test.session.cancel('teardown');
    await settle();
    expect(test.session.phase).toBe('idle');
    expect(test.texts).toEqual([]);
    expect([...rows.values()].map(partOf).sort()).toEqual([0, 1, 2]);
    expect(test.pending.segments(SCOPE).every((item) => item.reason === 'unsent')).toBe(true);
    expect(test.track.stop).toHaveBeenCalledTimes(1);
  });

  it('saves a checkpoint of the running segment and every closed one on an hour-long recording', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    for (let segment = 0; segment < 12; segment += 1) await pass(test);
    test.live.emit(10);
    test.advance(DICTATION_CHECKPOINT_MS);
    await settle();
    expect(test.session.elapsedMs).toBe(12 * DICTATION_SEGMENT_MS + DICTATION_CHECKPOINT_MS);
    expect([...rows.values()].map(partOf).sort((a, b) => a - b)).toEqual(Array.from({ length: 13 }, (_, index) => index));
    expect(rows.get(pendingRowKey(SCOPE, 12))).toMatchObject({ reason: 'unsent', durationMs: DICTATION_CHECKPOINT_MS });
    // What a restarted app would find: the whole hour, in order, as one recording.
    const reopened = new PendingRecordings(storage, () => CLOCK_START);
    await reopened.load();
    expect(reopened.segments(SCOPE).map(partOf)).toEqual(Array.from({ length: 13 }, (_, index) => index));
    expect(new Set(reopened.segments(SCOPE).map((item) => item.id)).size).toBe(1);
    expect(reopened.durationMs(SCOPE)).toBe(12 * DICTATION_SEGMENT_MS + DICTATION_CHECKPOINT_MS);
  });
});

describe('the level of the recorded stream', () => {
  it('has no wave where nothing can be read, and records all the same', async () => {
    const test = rig();
    await test.session.start();
    test.advance(5_000);
    expect(test.session.levels).toEqual([]);
    expect(test.session.silent).toBe(false);
    expect(test.session.phase).toBe('recording');
  });

  it('moves the wave with the voice, holds it still in silence and clears it after the stop', async () => {
    const test = rig({ meter: true });
    await test.session.start();
    // The wave appears with the first reading of the meter.
    expect(test.session.levels).toEqual([]);
    test.advance(80);
    expect(test.session.levels).toHaveLength(DICTATION_LEVEL_BARS);
    expect(test.session.levels.every((level) => level === 0)).toBe(true);
    const still = test.session.levels;
    test.advance(80);
    test.advance(80);
    // The same array: a still wave costs the view nothing.
    expect(test.session.levels).toBe(still);
    test.level.rms = 0.08;
    test.advance(80);
    expect(test.session.levels.at(-1)).toBeGreaterThan(0.5);
    test.level.rms = 0;
    test.advance(80);
    expect(test.session.levels.at(-1)).toBe(0);
    expect(test.session.levels.at(-2)).toBeGreaterThan(0.5);
    await test.session.toggle();
    await settle();
    expect(test.session.levels).toEqual([]);
    expect(test.session.silent).toBe(false);
    expect(test.level.closed).toBe(1);
    expect(test.intervals.size).toBe(0);
  });

  it('says the microphone hears nothing after three seconds of silence, and stops saying it at the first sound', async () => {
    const test = rig({ meter: true });
    await test.session.start();
    test.advance(80);
    test.advance(2_000);
    expect(test.session.silent).toBe(false);
    test.advance(1_000);
    expect(test.session.silent).toBe(true);
    test.level.rms = 0.05;
    test.advance(80);
    expect(test.session.silent).toBe(false);
    // Quiet speech or room noise is not silence.
    test.level.rms = 0.004;
    for (let second = 0; second < 10; second += 1) test.advance(1_000);
    expect(test.session.silent).toBe(false);
  });

  it('counts silence again from the start after the meter stopped reading for a while', async () => {
    const test = rig({ meter: true });
    await test.session.start();
    test.advance(80);
    test.advance(2_000);
    // The audio context is suspended (a device switch, sleep): no readings at all.
    test.level.rms = undefined;
    test.advance(5_000);
    test.level.rms = 0;
    test.advance(80);
    expect(test.session.silent).toBe(false);
    test.advance(3_000);
    expect(test.session.silent).toBe(true);
  });

  it('lets go of the audio context when the recording is cancelled', async () => {
    const test = rig({ meter: true });
    await test.session.start();
    test.session.cancel();
    expect(test.level.closed).toBe(1);
    expect(test.session.levels).toEqual([]);
    expect(test.intervals.size).toBe(0);
  });

  it('waits for a pause in speech past five minutes before it cuts', async () => {
    const test = rig({ meter: true });
    await test.session.start();
    test.level.rms = 0.1;
    test.advance(80);
    test.advance(DICTATION_SEGMENT_MS);
    expect(test.recorders).toHaveLength(1);
    test.level.rms = 0.002;
    // The cut looks at the readings before this one: it takes five quiet ones in a row.
    for (let reading = 0; reading < 5; reading += 1) test.advance(80);
    expect(test.recorders).toHaveLength(1);
    test.advance(80);
    expect(test.recorders).toHaveLength(2);
    await settle();
  });

  it('cuts anyway when the person never pauses', async () => {
    const test = rig({ meter: true });
    await test.session.start();
    test.level.rms = 0.1;
    test.advance(80);
    test.advance(DICTATION_SEGMENT_MS);
    test.advance(DICTATION_SEGMENT_GRACE_MS - 1_000);
    expect(test.recorders).toHaveLength(1);
    test.advance(1_000);
    expect(test.recorders).toHaveLength(2);
    await settle();
  });
});

describe('the end of a recording, in any order of events', () => {
  it('goes idle only when every recorder has reported, and keeps the tail of the one that reported last', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    // The first recorder is slow to report its stop.
    test.recorder.defer = true;
    test.live.emit(10);
    test.advance(DICTATION_SEGMENT_MS);
    await settle();
    expect(test.recorders).toHaveLength(2);
    test.live.emit(4);
    test.session.cancel('teardown');
    await settle();
    // The new segment reported first; the old one has not: the recording is not over and is not offered yet.
    expect(test.session.phase).toBe('recording');
    expect(test.pending.visible(SCOPE)).toBeUndefined();
    test.recorder.finish();
    await settle();
    expect(test.session.phase).toBe('idle');
    // The old segment kept its last chunk (10 and the one the recorder delivers on stop); the new one its own.
    expect(rows.get(SCOPE)?.blob.size).toBe(11);
    expect(rows.get(pendingRowKey(SCOPE, 1))?.blob.size).toBe(5);
    expect(test.pending.visible(SCOPE)).toBeDefined();
    expect(test.texts).toEqual([]);
  });

  it('lets a second Esc end a recording whose recorder never reports', async () => {
    const test = rig();
    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    test.recorder.defer = true;
    test.live.emit(10);
    test.advance(DICTATION_SEGMENT_MS);
    await settle();
    test.session.cancel();
    await settle();
    expect(test.session.phase).toBe('recording');
    test.session.cancel();
    expect(test.session.phase).toBe('idle');
    expect(test.pending.get(SCOPE)).toBeDefined();
  });

  it('does not delete another composer\'s short recording when Esc ends the wait for the microphone', async () => {
    let scope = 'chat:a';
    const test = rig({ scope: () => scope });
    test.setAnswer(async () => {
      throw { code: 'credits-exhausted' };
    });
    await test.session.start();
    test.recorder.emit(3);
    // Shorter than five seconds: an Esc on this recording would have dropped it.
    test.advance(3_000);
    await test.session.toggle();
    await settle();
    expect(test.pending.get('chat:a')?.reason).toBe('failed');
    scope = 'chat:b';
    test.microphone.hold = true;
    const starting = test.session.start();
    await settle();
    expect(test.session.phase).toBe('requesting');
    test.session.cancel();
    expect(test.session.phase).toBe('idle');
    expect(test.pending.get('chat:a')?.reason).toBe('failed');
    test.microphone.grant();
    await starting;
    expect(test.session.phase).toBe('idle');
    expect(test.track.stop).toHaveBeenCalledTimes(2);
    expect(test.pending.get('chat:a')).toBeDefined();
  });
});

describe('silent stretches of a long recording', () => {
  it('drops a silent stretch that comes after words at once', async () => {
    const test = rig();
    const answers = ['words', ''];
    test.setAnswer(async () => ({ text: answers.shift() ?? '' }));
    await test.session.start();
    await pass(test);
    await pass(test);
    expect(test.texts).toEqual(['words']);
    expect(test.pending.get(SCOPE)).toBeUndefined();
    expect(test.session.phase).toBe('recording');
  });

  it('does not keep a silent stretch behind the words that followed it when a later segment fails', async () => {
    const { rows, storage } = rowsStorage();
    const test = rig({ pending: new PendingRecordings(storage, () => CLOCK_START) });
    const answers: (string | Error)[] = ['', 'words', new Error('down')];
    test.setAnswer(async () => {
      const next = answers.shift() ?? '';
      if (next instanceof Error) throw { code: 'credits-exhausted' };
      return { text: next };
    });
    await test.session.start();
    for (let segment = 0; segment < 3; segment += 1) await pass(test);
    expect(test.texts).toEqual(['words']);
    // Only the failed segment waits: the banner would otherwise name the silent one and Retry would send it again.
    const waiting = test.pending.segments(SCOPE);
    expect(waiting.map(partOf)).toEqual([2]);
    expect(waiting[0]?.reason).toBe('failed');
    expect([...rows.keys()]).toEqual([pendingRowKey(SCOPE, 2)]);
  });
});

describe('a level meter that reads nothing', () => {
  it('is no silence and no pause while the audio context is not running', async () => {
    const test = rig({ meter: true });
    test.level.rms = undefined;
    await test.session.start();
    for (let second = 0; second < 10; second += 1) test.advance(1_000);
    expect(test.session.silent).toBe(false);
    expect(test.session.levels).toEqual([]);
    // Once it runs and delivers silence, the usual three seconds count from then.
    test.level.rms = 0;
    test.advance(80);
    expect(test.session.levels).toHaveLength(DICTATION_LEVEL_BARS);
    expect(test.session.silent).toBe(false);
    test.advance(3_000);
    expect(test.session.silent).toBe(true);
  });
});

describe('what a session keeps in memory', () => {
  it('lets go of the clips it queued, held back and heard as silence when it is idle again', async () => {
    const test = rig();
    const answers: (string | Error)[] = [new Error('down'), 'never sent'];
    test.setAnswer(async () => {
      const next = answers.shift() ?? '';
      if (next instanceof Error) throw { code: 'credits-exhausted' };
      return { text: next };
    });
    await test.session.start();
    await pass(test);
    await pass(test);
    test.live.emit(10);
    await test.session.toggle();
    await settle();
    await settle();
    expect(test.session.phase).toBe('idle');
    // The kept segments are in the store; the session itself holds none of them.
    expect(test.pending.segments(SCOPE).map(partOf)).toEqual([0, 1, 2]);
    const inner = test.session as unknown as { slots: Map<number, unknown>; emptyClips: unknown[]; buffered: unknown[] };
    expect([inner.slots.size, inner.emptyClips.length, inner.buffered.length]).toEqual([0, 0, 0]);
  });

  it('queues nothing for a segment that was cut short by a teardown while it was being stored', async () => {
    const test = rig();
    test.setAnswer(() => new Promise(() => undefined));
    await test.session.start();
    test.live.emit(10);
    test.advance(DICTATION_SEGMENT_MS);
    // The segment that just closed is still being written when the composer goes away.
    test.session.cancel('teardown');
    await settle();
    await settle();
    expect(test.session.phase).toBe('idle');
    const inner = test.session as unknown as { slots: Map<number, unknown> };
    expect(inner.slots.size).toBe(0);
    expect(test.sent).toEqual([]);
    expect(test.pending.segments(SCOPE).map(partOf)).toEqual([0, 1]);
  });
});
