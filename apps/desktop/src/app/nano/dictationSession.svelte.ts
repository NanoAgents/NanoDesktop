import { nanoAccountError } from '../../host-api/nanoAccountClient';
import { desktopAvailable, hostRemote } from '../../host-api/transport';
import {
  DICTATION_BITS_PER_SECOND,
  DICTATION_CHECKPOINT_MS,
  DICTATION_ERROR_COPY,
  DICTATION_KEEP_ON_ESCAPE_MS,
  DICTATION_LEVEL_BARS,
  DICTATION_LEVEL_INTERVAL_MS,
  DICTATION_SILENCE_RMS,
  DICTATION_TIMESLICE_MS,
  bytesToBase64,
  canRecordAudio,
  dictationClipError,
  dictationFailure,
  dictationLevel,
  dictationPaused,
  dictationSegmentDue,
  dictationSilent,
  pickDictationMime,
  pushLevel,
  type DictationErrorKind,
  type DictationNotice,
} from './dictation';
import { createLevelMeter, type LevelMeter } from './dictationLevelMeter';
import { requestDictationMicrophone } from './dictationMicrophone';
import { WAV_MIME, WavRecorder, assembleClip, canRecordWav } from './wavRecorder';
import { newRecordingId, type PendingReason, type PendingRecordings } from './dictationPendingStore.svelte';

/** The parts of `MediaRecorder` the session uses. */
export interface RecorderLike {
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  start(timesliceMs: number): void;
  stop(): void;
}

/** The browser seams of a recording; tests substitute fakes. */
export interface DictationEnvironment {
  readonly available: boolean;
  isTypeSupported(mime: string): boolean;
  requestMicrophone(): Promise<MediaStream>;
  createRecorder(stream: MediaStream, mimeType: string): RecorderLike;
  /** Reads the loudness of the stream that is recorded; absent or undefined where there is no Web Audio. */
  createLevelMeter?(stream: MediaStream): LevelMeter | undefined;
  now(): number;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export function browserDictationEnvironment(native = desktopAvailable && !hostRemote): DictationEnvironment {
  const browser = typeof navigator === 'undefined' ? undefined : navigator;
  // Native Linux uses WebKitGTK, which can advertise MP4 and then return an empty recording.
  const nativeLinux = native && /^Linux\b/.test(browser?.platform ?? '');
  const recorder = nativeLinux || typeof MediaRecorder === 'undefined' ? undefined : MediaRecorder;
  const wav = canRecordWav();
  return {
    available: canRecordAudio({ mediaDevices: browser?.mediaDevices, recorder: recorder ?? (wav ? WavRecorder : undefined) }),
    isTypeSupported: (mime) => (mime === WAV_MIME ? wav : (recorder?.isTypeSupported(mime) ?? false)),
    requestMicrophone: requestDictationMicrophone,
    // MediaRecorder's event types are wider than the slice the session reads.
    createRecorder: (stream, mimeType) => mimeType === WAV_MIME
      ? new WavRecorder(stream)
      : new MediaRecorder(stream, { mimeType, audioBitsPerSecond: DICTATION_BITS_PER_SECOND }) as unknown as RecorderLike,
    createLevelMeter: (stream) => createLevelMeter(stream),
    now: () => Date.now(),
    setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
    clearInterval: (handle) => globalThis.clearInterval(handle as Parameters<typeof globalThis.clearInterval>[0]),
  };
}

export type DictationPhase = 'idle' | 'requesting' | 'recording' | 'sending';

/** Sends one clip for transcription. */
export interface DictationTransport {
  dictate(request: { readonly audioBase64: string; readonly mimeType: string }): Promise<{ readonly text: string }>;
}

/** One recorder's stretch of a recording: a clip that can be transcribed on its own. */
interface ActiveSegment {
  readonly part: number;
  readonly scope: string;
  readonly id: string;
  readonly recorder: RecorderLike;
  readonly startedAt: number;
  chunks: Blob[];
  bytes: number;
  lastCheckpointAt: number | undefined;
  closed: boolean;
}

/** A closed segment waiting to be transcribed. */
interface QueuedSegment {
  readonly part: number;
  readonly clip: Blob;
  readonly mimeType: string;
  readonly durationMs: number;
  /** Over the size the source accepts: reported when its turn comes, never sent. */
  readonly tooLarge: boolean;
}

interface SegmentTarget {
  readonly scope: string;
  readonly id: string;
  readonly part: number;
  readonly mimeType: string;
}

type Outcome =
  | { readonly kind: 'gone' }
  | { readonly kind: 'text'; readonly words: string }
  | { readonly kind: 'error'; readonly reason: PendingReason; readonly message: string };

/**
 * One composer's dictation: record from the microphone, send the clips through
 * the host to the chosen speech service, hand the text back. A recording has no
 * length limit (ADR-100): it is cut into segments of five minutes, or fewer
 * when a segment nears the size the source accepts. The cut is made on the same
 * microphone stream, a new recorder starting before the old one stops, so no
 * sound is lost. A closed segment is transcribed in the background, one request
 * at a time and in order, while the recording goes on; its words go into the
 * composer as they arrive. After the stop, the words that were still to come
 * go in together, and the send that was asked for follows them.
 *
 * A recording is never lost (ADR-066): from five seconds on, the segment being
 * recorded is saved to the scope's pending store every five seconds, and a
 * closed segment is saved before it is uploaded and stays until its words are
 * in the composer. A segment that cannot be turned into text keeps the later
 * ones behind it in the store, so the words never come out of order; the
 * recording itself goes on. Only a success, an Esc within five seconds and a
 * recording without audio leave nothing behind. The scope and the id are fixed
 * when the recording starts.
 */
export class Dictation {
  phase = $state<DictationPhase>('idle');
  /** English source copy of the last failure; the view translates it. */
  error = $state<string | undefined>();
  /** A fact worth a toast that is not a failure; the view translates `DICTATION_NOTICE_COPY`. */
  notice = $state<DictationNotice | undefined>();
  elapsedMs = $state(0);
  /** The level wave: the latest readings of the recorded stream, 0..1, the newest last. Empty where nothing can be read. */
  levels = $state.raw<readonly number[]>([]);
  /** True while the stream has been silent for a few seconds. */
  silent = $state(false);
  private stream: MediaStream | undefined;
  private meter: LevelMeter | undefined;
  private mimeType = '';
  private startedAt = 0;
  private timer: unknown;
  private levelTimer: unknown;
  /** The segment being recorded. */
  private current: ActiveSegment | undefined;
  /** Segments asked to stop whose recorder has not reported it yet. */
  private closing = new Set<ActiveSegment>();
  private nextPart = 0;
  /** Closed segments by part, waiting for their turn; null where there is nothing to send. */
  private slots = new Map<number, QueuedSegment | null>();
  /** The part whose words come next. */
  private sendPart = 0;
  /** Segments that are closed but not yet in `slots`. */
  private unsettled = 0;
  /** The generation whose queue is being worked off. */
  private draining: number | undefined;
  /** A segment could not be turned into words: the later ones wait in the store. */
  private blocked = false;
  /** The recording was asked to stop: words that arrive from now on are held for one delivery. */
  private ending = false;
  /** Teardown or a changed source: the recording is kept as it is, nothing more is sent or inserted. */
  private halted = false;
  /** How long the recording was when it stopped. */
  private recordedMs = 0;
  /** Words that arrived after the stop, in order, with the segment they belong to. */
  private buffered: { readonly part: number; readonly words: string }[] = [];
  /** Words of this recording are already in the composer. */
  private spoken = false;
  /** Segments for which the speech service heard nothing. */
  private emptyClips: QueuedSegment[] = [];
  private recentRms: number[] = [];
  private silentSince: number | undefined;
  /** The scope and id fixed by `start`; every write of this recording uses them. */
  private recordingScope = '';
  private recordingId = '';
  /** The id this session holds in the pending store while it records or sends. */
  private heldId: string | undefined;
  /** Bumped by every start and cancel, so a late callback of an old recording is ignored. */
  private generation = 0;

  constructor(
    private readonly client: DictationTransport,
    private readonly options: {
      readonly maxBytes: () => number | undefined;
      /**
       * Receives recognized words. `final` is true for the last delivery of a
       * recording, after which a requested send follows. Returns false when the
       * words could not be taken: their segment then stays in the store.
       */
      readonly onText: (text: string, scope: string, final: boolean) => boolean | void;
      /** English source copy for a failed request; the Nano account's copy when absent. */
      readonly errorCopy?: (cause: unknown) => string;
      /** The composer the recording belongs to, and where an unsent clip is kept. */
      readonly scope: () => string;
      readonly pending: PendingRecordings;
    },
    private readonly environment: DictationEnvironment = browserDictationEnvironment(),
  ) {}

  get busy(): boolean {
    return this.phase !== 'idle';
  }

  async toggle(): Promise<void> {
    if (this.phase === 'recording') this.stop();
    else if (this.phase === 'idle') await this.start();
  }

  async start(): Promise<void> {
    if (this.phase !== 'idle') return;
    this.error = undefined;
    this.notice = undefined;
    const scope = this.options.scope();
    const id = newRecordingId();
    const mimeType = this.environment.available ? pickDictationMime((mime) => this.environment.isTypeSupported(mime)) : undefined;
    if (mimeType === undefined) return this.fail('unsupported');
    const generation = ++this.generation;
    this.phase = 'requesting';
    // One unsent recording per composer: the person decides about it first.
    await this.options.pending.load();
    if (generation !== this.generation) return;
    if (this.options.pending.get(scope) !== undefined) {
      this.toIdle();
      this.notice = 'previous-recording';
      return;
    }
    let stream: MediaStream;
    try {
      stream = await this.environment.requestMicrophone();
    } catch (cause) {
      if (generation === this.generation) this.fail(dictationFailure(cause));
      return;
    }
    if (generation !== this.generation) {
      stopTracks(stream);
      return;
    }
    try {
      this.stream = stream;
      this.mimeType = mimeType;
      this.recordingScope = scope;
      this.recordingId = id;
      this.current = undefined;
      this.closing = new Set();
      this.slots = new Map();
      this.nextPart = 0;
      this.sendPart = 0;
      this.unsettled = 0;
      this.blocked = false;
      this.ending = false;
      this.halted = false;
      this.recordedMs = 0;
      this.buffered = [];
      this.spoken = false;
      this.emptyClips = [];
      this.startedAt = this.environment.now();
      this.elapsedMs = 0;
      this.current = this.openSegment(generation);
      this.options.pending.hold(id);
      this.heldId = id;
      this.phase = 'recording';
      this.timer = this.environment.setInterval(() => this.tick(generation), 250);
      this.startMeter(generation, stream);
    } catch (cause) {
      this.releaseCapture();
      this.fail(dictationFailure(cause));
    }
  }

  /** Ends the recording and sends what is left of it. */
  stop(): void {
    if (this.phase !== 'recording' || this.ending) return;
    this.ending = true;
    try {
      this.current?.recorder.stop();
    } catch {
      this.abort(this.generation, 'failed');
    }
  }

  /**
   * Ends the recording without sending anything more. Esc keeps what was
   * recorded when it ran for five seconds or more; tearing the composer down
   * (or changing the source) always keeps it, as a pending recording.
   */
  cancel(reason: 'escape' | 'teardown' = 'escape'): void {
    if (this.phase === 'idle') return;
    // A second cancel, while the first one still waits for a recorder, ends the recording at once.
    if (this.phase === 'recording' && !this.halted) {
      const elapsed = Math.max(0, this.environment.now() - this.startedAt);
      if (reason === 'teardown' || elapsed >= DICTATION_KEEP_ON_ESCAPE_MS) {
        // The recorder delivers its last chunk first; `closeSegment` keeps the clip.
        this.halted = true;
        this.stop();
        return;
      }
    }
    // Every other cancel keeps what is in the store: a segment is stored before
    // it is uploaded. Esc on a recording or upload shorter than five seconds leaves nothing.
    const keep = reason === 'teardown' || this.recordedMs >= DICTATION_KEEP_ON_ESCAPE_MS;
    // Before the microphone answers there is no recording of this session yet: what the store holds is another one's.
    if (!keep && this.phase !== 'requesting' && this.recordingId !== '') void this.options.pending.remove(this.recordingScope, this.recordingId);
    this.generation += 1;
    const open = this.openSegments();
    this.current = undefined;
    this.closing = new Set();
    this.slots = new Map();
    this.releaseCapture();
    for (const segment of open) this.detach(segment.recorder);
    this.toIdle();
    this.error = undefined;
    for (const segment of open) {
      try {
        segment.recorder.stop();
      } catch {
        // Already stopped.
      }
    }
  }

  clearError(): void {
    this.error = undefined;
  }

  clearNotice(): void {
    this.notice = undefined;
  }

  private openSegments(): ActiveSegment[] {
    return [...this.closing, ...(this.current === undefined ? [] : [this.current])].filter((segment) => !segment.closed);
  }

  /** A recorder on the stream, started, with its handlers set. Throws when it cannot start. */
  private openSegment(generation: number): ActiveSegment {
    const stream = this.stream;
    if (stream === undefined) throw new Error('No microphone stream');
    const recorder = this.environment.createRecorder(stream, this.mimeType);
    const segment: ActiveSegment = {
      part: this.nextPart,
      scope: this.recordingScope,
      id: this.recordingId,
      recorder,
      startedAt: this.environment.now(),
      chunks: [],
      bytes: 0,
      lastCheckpointAt: undefined,
      closed: false,
    };
    recorder.ondataavailable = (event) => this.collect(generation, segment, event.data);
    recorder.onstop = () => void this.closeSegment(generation, segment);
    recorder.onerror = () => this.abort(generation, 'failed');
    try {
      recorder.start(DICTATION_TIMESLICE_MS);
    } catch (cause) {
      this.detach(recorder);
      throw cause;
    }
    this.nextPart += 1;
    return segment;
  }

  private detach(recorder: RecorderLike): void {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
  }

  private collect(generation: number, segment: ActiveSegment, data: Blob): void {
    if (generation !== this.generation || segment.closed) return;
    if (data.size > 0) {
      segment.chunks.push(data);
      segment.bytes += data.size;
    }
    if (segment === this.current) this.guard(generation);
  }

  private tick(generation: number): void {
    if (generation !== this.generation) return;
    this.elapsedMs = this.environment.now() - this.startedAt;
    this.checkpoint();
    this.guard(generation);
  }

  /** Saves what the current segment holds, so an app that dies mid-speech loses at most the last few seconds. */
  private checkpoint(): void {
    const segment = this.current;
    if (segment === undefined || this.phase !== 'recording' || this.ending || segment.chunks.length === 0 || this.elapsedMs < DICTATION_KEEP_ON_ESCAPE_MS) return;
    const at = this.environment.now();
    if (segment.lastCheckpointAt !== undefined && at - segment.lastCheckpointAt < DICTATION_CHECKPOINT_MS) return;
    segment.lastCheckpointAt = at;
    void this.options.pending.put({
      id: segment.id,
      scope: segment.scope,
      part: segment.part,
      blob: assembleClip(segment.chunks, this.mimeType),
      mimeType: this.mimeType,
      durationMs: at - segment.startedAt,
      createdAt: at,
      reason: 'unsent',
    });
  }

  /** Closes the segment that is full or has run its length. */
  private guard(generation: number): void {
    const segment = this.current;
    if (generation !== this.generation || this.phase !== 'recording' || this.ending || this.halted || segment === undefined) return;
    const at = this.environment.now();
    if (dictationSegmentDue(at - segment.startedAt, segment.bytes, this.options.maxBytes(), dictationPaused(this.recentRms))) this.rotate(generation);
  }

  /** The next recorder starts on the same stream before the old one stops: no sound falls between them. */
  private rotate(generation: number): void {
    const old = this.current;
    if (old === undefined || this.stream === undefined) return;
    try {
      this.current = this.openSegment(generation);
    } catch {
      this.abort(generation, 'failed');
      return;
    }
    this.closing.add(old);
    try {
      old.recorder.stop();
    } catch {
      this.abort(generation, 'failed');
    }
  }

  /** A recorder failed: what was said so far is kept for a retry. */
  private abort(generation: number, kind: DictationErrorKind): void {
    if (generation !== this.generation) return;
    this.generation += 1;
    const open = this.openSegments();
    this.current = undefined;
    this.closing = new Set();
    this.slots = new Map();
    this.releaseCapture();
    for (const segment of open) {
      this.detach(segment.recorder);
      const clip = assembleClip(segment.chunks, this.mimeType);
      const target = this.targetOf(segment);
      if (clip.size > 0) void this.keep(target, clip, Math.max(0, this.environment.now() - segment.startedAt), 'failed', DICTATION_ERROR_COPY[kind]);
      else void this.options.pending.remove(segment.scope, segment.id, segment.part);
      try {
        segment.recorder.stop();
      } catch {
        // Already stopped.
      }
    }
    this.fail(kind);
  }

  private targetOf(segment: ActiveSegment): SegmentTarget {
    return { scope: segment.scope, id: segment.id, part: segment.part, mimeType: this.mimeType };
  }

  /** Writes the clip under the recording's id and the segment's part; resolves to whether it reached the storage. */
  private keep(target: SegmentTarget, clip: Blob, durationMs: number, reason: PendingReason, error: string | undefined = undefined): Promise<boolean> {
    return this.options.pending.put({
      id: target.id,
      scope: target.scope,
      part: target.part,
      blob: clip,
      mimeType: target.mimeType,
      durationMs,
      createdAt: this.environment.now(),
      reason,
      ...(error === undefined ? {} : { error }),
    });
  }

  /** A segment's recorder has delivered its last chunk. The last segment ends the recording. */
  private async closeSegment(generation: number, segment: ActiveSegment): Promise<void> {
    if (generation !== this.generation || segment.closed) return;
    segment.closed = true;
    this.detach(segment.recorder);
    this.closing.delete(segment);
    const last = segment === this.current;
    const at = this.environment.now();
    const durationMs = Math.max(0, at - segment.startedAt);
    const clip = assembleClip(segment.chunks, this.mimeType);
    segment.chunks = [];
    const target = this.targetOf(segment);
    if (last) {
      this.current = undefined;
      this.ending = true;
      this.recordedMs = Math.max(0, at - this.startedAt);
      this.releaseCapture();
    }
    if (this.halted) {
      // Kept as it is, to be sent, saved or deleted by the person.
      if (clip.size > 0) void this.keep(target, clip, durationMs, 'unsent');
      else void this.options.pending.remove(segment.scope, segment.id, segment.part);
      // A recorder that stopped earlier may report after the last one: the recording ends with the final report.
      if (this.current === undefined && this.closing.size === 0) this.toIdle();
      return;
    }
    if (last) this.phase = 'sending';
    this.unsettled += 1;
    const kind = dictationClipError(clip.size, this.options.maxBytes());
    if (kind === 'failed') {
      // Nothing was recorded in this stretch.
      void this.options.pending.remove(segment.scope, segment.id, segment.part);
      this.slots.set(segment.part, null);
    } else {
      // The clip is in the store before it leaves: an app that closes or dies during the upload loses nothing.
      await this.keep(target, clip, durationMs, kind === 'too-large' ? 'too-large' : 'unsent');
      if (generation !== this.generation || this.halted) return;
      this.slots.set(segment.part, { part: segment.part, clip, mimeType: this.mimeType, durationMs, tooLarge: kind === 'too-large' });
    }
    this.unsettled -= 1;
    this.work(generation);
  }

  /** Works off the queue of closed segments, if that is not being done already. */
  private work(generation: number): void {
    if (this.draining === generation) return;
    this.draining = generation;
    void this.drain(generation);
  }

  private async drain(generation: number): Promise<void> {
    try {
      while (generation === this.generation && !this.halted && !this.blocked && this.slots.has(this.sendPart)) {
        const part = this.sendPart;
        const slot = this.slots.get(part);
        if (slot === null || slot === undefined) {
          this.slots.delete(part);
          this.sendPart += 1;
          continue;
        }
        const outcome = await this.transcribe(generation, slot);
        if (generation !== this.generation || this.halted || outcome.kind === 'gone') return;
        this.slots.delete(part);
        this.sendPart += 1;
        this.settle(slot, outcome);
      }
    } finally {
      if (this.draining === generation) this.draining = undefined;
    }
    this.complete(generation);
  }

  /** Reads and sends one segment. Never throws. */
  private async transcribe(generation: number, slot: QueuedSegment): Promise<Outcome> {
    if (slot.tooLarge) return { kind: 'error', reason: 'too-large', message: DICTATION_ERROR_COPY['too-large'] };
    try {
      const audioBase64 = bytesToBase64(new Uint8Array(await slot.clip.arrayBuffer()));
      // Esc during the read cancelled the clip: nothing may be uploaded.
      if (generation !== this.generation || this.halted) return { kind: 'gone' };
      const answer = await this.client.dictate({ audioBase64, mimeType: slot.mimeType });
      return { kind: 'text', words: answer.text.trim() };
    } catch (cause) {
      return { kind: 'error', reason: 'failed', message: (this.options.errorCopy ?? ((failure: unknown) => nanoAccountError(failure).message))(cause) };
    }
  }

  /** What a segment's answer means for the recording. */
  private settle(slot: QueuedSegment, outcome: Outcome): void {
    const scope = this.recordingScope;
    const id = this.recordingId;
    if (outcome.kind === 'error') {
      this.blocked = true;
      void this.keep({ scope, id, part: slot.part, mimeType: slot.mimeType }, slot.clip, slot.durationMs, outcome.reason, outcome.message);
      this.error = outcome.message;
      return;
    }
    if (outcome.kind !== 'text') return;
    // Silence or noise in the middle of a long recording is no failure and holds nothing back.
    if (outcome.words === '') {
      // Once there are words, a silent stretch is only silence: it is not kept behind them.
      if (this.spoken || this.buffered.length > 0) void this.options.pending.remove(scope, id, slot.part);
      else this.emptyClips.push(slot);
      return;
    }
    this.dropSilent();
    if (this.ending) {
      this.buffered.push({ part: slot.part, words: outcome.words });
      return;
    }
    if (scope === this.options.scope() && this.options.onText(outcome.words, scope, false) !== false) {
      this.spoken = true;
      void this.options.pending.remove(scope, id, slot.part);
    } else {
      // The words cannot go in, and the later ones must not go in ahead of them.
      this.blocked = true;
    }
  }

  /** Words have come: the silent stretches that waited for them are not kept. */
  private dropSilent(): void {
    for (const clip of this.emptyClips) void this.options.pending.remove(this.recordingScope, this.recordingId, clip.part);
    this.emptyClips = [];
  }

  /** The recording has stopped and every segment is settled: deliver what is left and end. */
  private complete(generation: number): void {
    if (generation !== this.generation || this.halted) return;
    if (!this.ending || this.current !== undefined || this.closing.size > 0 || this.unsettled > 0) return;
    if (!this.blocked && this.slots.size > 0) return;
    const scope = this.recordingScope;
    const id = this.recordingId;
    const here = scope === this.options.scope();
    const arrived = this.buffered;
    this.buffered = [];
    const words = arrived.map((item) => item.words).join(' ').trim();
    if (this.blocked) {
      // Words that came in order before the segment that failed go in, without the send that was asked for.
      if (words !== '' && here && this.options.onText(words, scope, false) !== false) {
        for (const item of arrived) void this.options.pending.remove(scope, id, item.part);
      }
      return this.toIdle();
    }
    if (words !== '') {
      if (here && this.options.onText(words, scope, true) !== false) void this.options.pending.remove(scope, id);
      return this.toIdle();
    }
    if (this.spoken) {
      // What was said before is in the composer; the rest was silence. A send that was asked for still follows.
      if (here) this.options.onText('', scope, true);
      void this.options.pending.remove(scope, id);
      return this.toIdle();
    }
    if (this.emptyClips.length > 0) {
      for (const clip of this.emptyClips) void this.keep({ scope, id, part: clip.part, mimeType: clip.mimeType }, clip.clip, clip.durationMs, 'empty');
      return this.fail('empty');
    }
    void this.options.pending.remove(scope, id);
    this.fail('failed');
  }

  private startMeter(generation: number, stream: MediaStream): void {
    let meter: LevelMeter | undefined;
    try {
      meter = this.environment.createLevelMeter?.(stream);
    } catch {
      meter = undefined;
    }
    if (meter === undefined) return;
    this.meter = meter;
    this.levelTimer = this.environment.setInterval(() => this.sample(generation), DICTATION_LEVEL_INTERVAL_MS);
  }

  /** One reading of the level meter: moves the wave and tells whether the stream is silent. */
  private sample(generation: number): void {
    const meter = this.meter;
    if (generation !== this.generation || meter === undefined) return;
    let rms: number | undefined;
    try {
      rms = meter.read();
    } catch {
      return;
    }
    // A meter that is not running reads nothing: that is neither silence nor a pause, and a quiet stretch before it does not carry over.
    if (rms === undefined) {
      this.silentSince = undefined;
      return;
    }
    const at = this.environment.now();
    this.recentRms = [...this.recentRms.slice(-5), rms];
    this.silentSince = rms < DICTATION_SILENCE_RMS ? (this.silentSince ?? at) : undefined;
    const silent = dictationSilent(this.silentSince, at);
    if (silent !== this.silent) this.silent = silent;
    // The wave appears with the first reading: a meter that reads nothing leaves no still wave behind.
    const levels = pushLevel(this.levels.length === 0 ? Array.from({ length: DICTATION_LEVEL_BARS }, () => 0) : this.levels, dictationLevel(rms));
    if (levels !== this.levels) this.levels = levels;
  }

  /** Stops the microphone, the clocks and the level meter. */
  private releaseCapture(): void {
    if (this.timer !== undefined) this.environment.clearInterval(this.timer);
    if (this.levelTimer !== undefined) this.environment.clearInterval(this.levelTimer);
    this.timer = undefined;
    this.levelTimer = undefined;
    try {
      this.meter?.close();
    } catch {
      // Already closed.
    }
    this.meter = undefined;
    if (this.stream) stopTracks(this.stream);
    this.stream = undefined;
    if (this.levels.length > 0) this.levels = [];
    if (this.silent) this.silent = false;
    this.silentSince = undefined;
    this.recentRms = [];
  }

  /** Back to idle: this window lets go of the clips it held, so the pending bar may offer them. */
  private toIdle(): void {
    this.phase = 'idle';
    if (this.heldId !== undefined) this.options.pending.release(this.heldId);
    this.heldId = undefined;
    this.recordingId = '';
    this.recordingScope = '';
    this.recordedMs = 0;
    // Nothing of this recording stays pinned in memory: what is kept is in the store.
    this.slots = new Map();
    this.emptyClips = [];
    this.buffered = [];
  }

  private fail(kind: DictationErrorKind): void {
    this.toIdle();
    this.error = DICTATION_ERROR_COPY[kind];
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}
