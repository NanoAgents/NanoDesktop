import type { toasts, ToastTone } from '../../lib/ui/toast.svelte';
import { strongerKind, type AttentionKind } from './attentionRules';

/** Who sounded: the chat or run a person does not see. */
export interface SignalSource {
  readonly key: string;
  readonly kind: AttentionKind;
  readonly name: string;
  readonly open: () => void;
}

type Queue = Pick<typeof toasts, 'show' | 'dismiss' | 'items'>;
type Translate = (value: string, parameters?: readonly unknown[]) => string;

const TONES: Record<AttentionKind, ToastTone> = { finished: 'success', decision: 'warning', failed: 'danger' };
/** How long the line stays in a focused window; otherwise it waits for the person. */
const FOCUSED_MS = 8000;

/**
 * One line for every source that sounded and has not been seen: it names the
 * most urgent, newest one and counts the rest.
 */
export class AttentionToast {
  private readonly sources = new Map<string, SignalSource>();
  private id: number | undefined;
  private duration = FOCUSED_MS;
  private shown: string | undefined;
  private translate: Translate = (value) => value;

  constructor(private readonly queue: Queue) {}

  add(news: readonly SignalSource[], focused: boolean, translate: Translate): void {
    if (news.length === 0) return;
    if (!this.alive()) this.sources.clear();
    for (const source of news) {
      // Re-inserted so that the order stays oldest to newest.
      this.sources.delete(source.key);
      this.sources.set(source.key, source);
    }
    this.duration = focused ? FOCUSED_MS : 0;
    this.translate = translate;
    this.render();
  }

  /** Drops the sources the person has seen since. */
  retire(waiting: (key: string) => boolean): void {
    const seen = [...this.sources.keys()].filter((key) => !waiting(key));
    if (seen.length === 0) return;
    const alive = this.alive();
    for (const key of seen) this.sources.delete(key);
    // A line the person closed, or that timed out, does not come back.
    if (!alive) this.sources.clear();
    else this.render();
  }

  private alive(): boolean {
    return this.id !== undefined && this.queue.items.some((toast) => toast.id === this.id);
  }

  private render(): void {
    const all = [...this.sources.values()];
    const lead = all.reduce<SignalSource | undefined>(
      (best, source) => (best === undefined || strongerKind(source.kind, best.kind) === source.kind ? source : best),
      undefined,
    );
    const shown = lead === undefined ? undefined : `${lead.key}\n${lead.kind}\n${all.length}`;
    if (shown === this.shown && this.alive()) return;
    if (this.id !== undefined) this.queue.dismiss(this.id);
    this.shown = shown;
    this.id = undefined;
    if (lead === undefined) return;
    this.id = this.queue.show({
      tone: TONES[lead.kind],
      title: lead.name,
      ...(all.length > 1 ? { description: this.translate('and {0} more', [all.length - 1]) } : {}),
      action: { label: this.translate('Open'), run: lead.open },
      duration: this.duration,
    });
  }
}
