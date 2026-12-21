import { dictationRms, dictationRmsFromBytes } from './dictation';

/** Reads how loud the stream is that is being recorded. */
export interface LevelMeter {
  /** Root-mean-square of the latest samples, 0..1; undefined while the audio context is not running (it reads zeros then). */
  read(): number | undefined;
  /** Lets go of the audio context. */
  close(): void;
}

type ContextConstructor = new () => AudioContext;

/**
 * An `AnalyserNode` on the very stream the recorder writes, so a moving wave
 * proves the sound reaches the recording. It is not connected to the output:
 * nothing is played. Undefined where Web Audio is missing or refuses.
 */
export function createLevelMeter(stream: MediaStream, scope: { readonly AudioContext?: unknown; readonly webkitAudioContext?: unknown } = globalThis as never): LevelMeter | undefined {
  const Context = (scope.AudioContext ?? scope.webkitAudioContext) as ContextConstructor | undefined;
  if (typeof Context !== 'function') return undefined;
  let context: AudioContext | undefined;
  try {
    context = new Context();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const opened = context;
    void opened.resume().catch(() => undefined);
    const floats = new Float32Array(analyser.fftSize);
    const bytes = new Uint8Array(analyser.fftSize);
    return {
      read() {
        if (opened.state !== 'running') {
          // A context that the window left suspended is started again; until it runs, nothing is read.
          if (opened.state === 'suspended') void opened.resume().catch(() => undefined);
          return undefined;
        }
        if (typeof analyser.getFloatTimeDomainData === 'function') {
          analyser.getFloatTimeDomainData(floats);
          return dictationRms(floats);
        }
        analyser.getByteTimeDomainData(bytes);
        return dictationRmsFromBytes(bytes);
      },
      close() {
        try {
          source.disconnect();
        } catch {
          // Already disconnected.
        }
        void opened.close().catch(() => undefined);
      },
    };
  } catch {
    void context?.close().catch(() => undefined);
    return undefined;
  }
}
