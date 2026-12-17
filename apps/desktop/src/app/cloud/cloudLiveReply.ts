/**
 * The replies of one live cloud turn, split the way the server's history
 * splits them (a port of `NanoAgentProject.HermesWebApp/Components/HermesLiveReply.cs`,
 * the reference of contracts/nano-cloud-v1.ts). The runtime streams its
 * notes before tools and the answer as one text without separators; history
 * keeps them as separate messages. A tool step or a break closes the open
 * reply: a closed reply is a note of the turn (`finish_reason = tool_calls`),
 * the open one is the answer. A `text` event may carry a delta or the whole
 * snapshot so far; only the new part is added. No language heuristics: only
 * the order of events decides.
 *
 * In-memory presentation of server events only; nothing is persisted.
 */
export interface CloudLiveSegment {
  readonly key: string;
  readonly text: string;
  /** A tool call followed it: a note of the turn, not the answer. */
  readonly closed: boolean;
}

interface Segment {
  readonly key: string;
  text: string;
  closed: boolean;
  /** It had visible text once and joined the transcript; its key stays its own. */
  published: boolean;
}

const MEDIA_DIRECTIVE = 'media:';

/** The final text without `MEDIA:` lines: the server cuts them from the final text, the stream keeps them. */
function withoutMediaLines(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !line.trimStart().toLowerCase().startsWith(MEDIA_DIRECTIVE))
    .join('\n')
    .trim();
}

const endsWithReply = (finalText: string, reply: string): boolean => withoutMediaLines(finalText).endsWith(withoutMediaLines(reply));

export class CloudLiveReply {
  private readonly segments: Segment[] = [];
  private serial = 0;

  /** Published replies in order. */
  get replies(): readonly CloudLiveSegment[] {
    return this.segments.filter((segment) => segment.published).map(({ key, text, closed }) => ({ key, text, closed }));
  }

  private next(text: string, published: boolean): Segment {
    this.serial += 1;
    const segment: Segment = { key: String(this.serial), text, closed: false, published };
    this.segments.push(segment);
    return segment;
  }

  /** A snapshot that starts with everything received so far adds only its new part. */
  private knownPrefixLength(incoming: string): number {
    let offset = 0;
    for (const segment of this.segments) {
      if (!incoming.startsWith(segment.text, offset)) return 0;
      offset += segment.text.length;
    }
    return offset;
  }

  addText(incoming: string | null): void {
    if (!incoming) return;
    const skip = this.knownPrefixLength(incoming);
    const added = skip > 0 ? incoming.slice(skip) : incoming;
    if (added === '') return;
    const last = this.segments.at(-1);
    const current = last !== undefined && !last.closed ? last : this.next('', false);
    current.text += added;
    if (current.text.trim() !== '') current.published = true;
  }

  /** A tool step or a break: the open reply becomes a note. A reply of blanks is no reply. */
  closeOpenSegment(): void {
    const last = this.segments.at(-1);
    if (last === undefined || last.closed) return;
    if (!last.published) {
      this.segments.pop();
      return;
    }
    last.closed = true;
  }

  /**
   * The final message: the last reply is the answer. `answerText` is the
   * answer alone when `finalText` joins every reply of the turn; without it
   * the final text is compared with the last reply.
   */
  complete(finalText: string | null, answerText: string | null): void {
    while (this.segments.length > 0 && !this.segments.at(-1)!.published) this.segments.pop();
    const last = this.segments.at(-1);
    if (last === undefined) {
      const text = answerText ?? finalText;
      if (text) this.next(text, true);
      return;
    }
    if (answerText !== null) {
      last.text = answerText;
      last.closed = false;
      return;
    }
    const finalBlank = finalText === null || finalText.trim() === '';
    if (last.closed) {
      if (!finalBlank && !endsWithReply(finalText, last.text)) {
        // The final text is a separate reply that was not streamed; the note stays.
        this.next(finalText, true);
        return;
      }
      last.text = this.segments.length === 1 && !finalBlank ? finalText : last.text;
      last.closed = false;
      return;
    }
    if (this.segments.length === 1) last.text = finalText ?? '';
    else if (!finalBlank && !endsWithReply(finalText, last.text)) last.text = finalText;
  }
}
