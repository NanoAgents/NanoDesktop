/** Text-only captions. Unsupported timing never silently drops a cue. */
export interface TimedCue {
  interval: string;
  text: string;
  /** An annotation from the source, never an authenticated identity. */
  voice: string;
}

function milliseconds(raw: string, vtt: boolean): number | undefined {
  const parts = vtt
    ? /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(raw)
    : /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/.exec(raw);
  if (!parts) return;
  const [, h = '0', m, s, ms] = parts;
  const value = ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
  return Number.isSafeInteger(value) ? value : undefined;
}

// Prevent controls from disguising the source, a deadline or the direction of a quotation.
export function unsafeCueText(value: string): boolean {
  return /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u2028\u2029\p{Bidi_Control}]/u.test(value);
}

export function readTimedCues(source: string): TimedCue[] | undefined {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text || unsafeCueText(text)) return;
  const blocks = text.split(/\n(?:[ \t]*\n)+/);
  const vtt = /^WEBVTT(?:[ \t]|\n|$)/.test(blocks[0]);
  if (vtt && blocks.shift()!.includes('-->')) return;
  const cues: TimedCue[] = [];
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (vtt && /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(lines[0]) && !block.includes('-->')) continue;
    const hasId = !lines[0].includes('-->');
    if (hasId && !vtt && !/^\d+$/.test(lines[0].trim())) return;
    const time = lines[hasId ? 1 : 0]?.trim();
    if (!time) return;
    const parts = time.split(/[ \t]+/);
    if (parts[1] !== '-->' || !parts[2] || parts.slice(3).some(part => !vtt || part.includes('-->'))) return;
    const start = milliseconds(parts[0], vtt);
    const end = milliseconds(parts[2], vtt);
    if (start === undefined || end === undefined || end <= start) return;
    const interval = parts[0] + ' – ' + parts[2];
    const payload = lines.slice(hasId ? 2 : 1).join('\n').trim();
    if (!payload || payload.includes('-->')) return;
    // A WebVTT voice can span several lines. Separate marked voices in the same cue
    // without inventing additional times. Never infer a name from colons in speech.
    if (vtt && /<v[. \t]/.test(payload)) {
      const voices = payload.split(/(?=<v[. \t])/);
      for (const part of voices) {
        const tag = /^<v(?:\.[^\s<>]+)?[ \t]+([^<>\n]+)>/.exec(part);
        if (!tag?.[1].trim()) return;
        const quote = part.slice(tag[0].length).trim().replace(/<\/v>$/, '').trim();
        if (!quote || quote.includes('</v>')) return;
        cues.push({ interval, text: quote, voice: tag[1].trim() });
      }
    } else {
      cues.push({ interval, text: payload, voice: '' });
    }
  }
  return cues.length ? cues : undefined;
}
