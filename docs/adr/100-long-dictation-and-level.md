# ADR-100 — Dictation without a length limit, and a live level

Status: accepted, 2026-12-21.

## Context

Dictation stopped a recording at ten minutes (ADR-066). A person who dictates
for a long time in one chat loses the rest, and a clip is one request, which the
Nano server and the providers do not take at any length: the Nano gateway
refuses files over 25 MiB, `limits.dictationMaxBytes` is 20 MiB, the server runs
a transcription chain with 40/30/40 s level timeouts inside a 120 s budget, and
a provider set in Settings takes 20 MiB. Several people also dictated for
minutes without any sign that the microphone delivered sound.

## Decision

- **No time limit; segments instead.** A recording is cut into segments of
  `DICTATION_SEGMENT_MS` (five minutes), or earlier when a segment nears the
  size the source accepts (`dictationByteLimit`, from the plan or 20 MiB). Each
  segment is a clip of its own. Past five minutes a segment waits up to 15 s for
  a pause in speech (the level meter), so a word is not cut in half; without a
  meter it is cut at once.
- **No gap in the sound.** The cut starts a new recorder on the same
  `MediaStream`, then stops the old one. A WebM header exists only in a
  recorder's first chunk, so chunks are never joined across recorders. The WAV
  recorder (native Linux) is a new instance per segment as well, each with its
  own audio context; two contexts read one stream.
- **Background transcription, in order.** A closed segment is written to the
  pending store, then sent. One request is out at a time, in segment order (the
  device may have four in flight and sixty a minute; one is the least that can
  be). Words go into the composer through `onText` as each segment is
  recognized, the composer joining them as it always does. After the stop, the
  words still to come are held and delivered together once, as the last
  delivery, so a requested send follows all of them. A silent segment in the
  middle is silence, not a failure; a recording with no words at all is still
  "No speech was recognized".
- **A failed segment holds the rest back.** The recording goes on, the error is
  shown as before, the failed segment and every later one stay in the pending
  store as they are. Nothing is inserted out of order. Retry sends what is left,
  in order, and stops at the first failure.
- **Pending store.** One recording per scope, as before (ADR-066), now a list
  of segments with a shared id and a `part` number. IndexedDB keeps its
  version and its store, keyed by `scope`: the first segment stays under the
  scope itself, exactly as a row written before this change (which has no
  `part` and is read as segment 0), later ones under `scope`, a NUL and the
  part, with the real scope in `ownerScope`. No migration runs and an old row
  is valid as it is. The checkpoint of the running segment is written every five
  seconds (`DICTATION_CHECKPOINT_MS`), closed segments before they are sent. The
  bar above the composer shows one recording with the time of what is left.
  Retry sends the segments in order, Save audio writes one file for each (one
  native dialog each; closing a dialog stops), Delete removes all.
- **Clock.** The clock shows the elapsed time only, `m:ss`, `h:mm:ss` from one
  hour. The warning colour, the limit notice and `/ 10:00` are gone.
- **Level wave.** `Dictation.levels` holds the last 20 readings (0..1) of an
  `AnalyserNode` on the very stream that is recorded, read every 80 ms (root
  mean square of the time-domain samples). It is not connected to the output.
  Silence draws still bars of minimum height. When no reading above a very low
  RMS (0.003) arrives for three seconds, one phrase appears beside the wave,
  "Microphone hears no sound.", and goes with the first sound. The wave sits in
  the dictation button, so both composers get it. Where Web Audio is missing the
  wave is not drawn and the recording is unaffected. The meter is released with
  the recording.
- **Web.** The web app's own indicator is a separate task.

## Consequences

- A recording of any length is recognized in full. A long recording costs memory
  for its segments, which are also kept on disk until their words are in.
- A rolled back app version reads the first segment of a recording as a clip of
  its own and ignores the later segments, which expire after 24 hours.
- The device limits (four requests, sixty a minute) are not reached: one
  request per five minutes of speech.
