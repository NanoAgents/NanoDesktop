import { SvelteMap } from 'svelte/reactivity';
import { tailHost, TailOperationError, type TailClient, type TailCommandV1, type TailErrorCodeV1, type TailProjectV1, type TailStepV1, type TailV1 } from '../../host-api/tailClient';
import { remoteMode } from '../nano/remoteMode';

/** Fixed English copy per error code of the contract; the interface translates it. */
export const TAIL_ERROR_COPY: Readonly<Record<TailErrorCodeV1, string>> = {
  invalid: 'These next steps are not valid.',
  'unknown-session': 'This chat has no next steps.',
  'not-allowed': 'This chat cannot have next steps.',
  'no-git': 'A review needs a git repository with at least one commit.',
  'reviewer-unsupported': 'This agent cannot be limited to reading.',
  'commands-refused': 'The permissions of this chat refuse the commands these steps need.',
  busy: 'The next steps of this chat are still running.',
  'read-only': 'Next steps are off in safe mode.',
  io: 'The next steps could not be saved.',
  unavailable: 'The next steps could not be started.',
};

export function tailErrorCopy(cause: unknown): string {
  return cause instanceof TailOperationError ? TAIL_ERROR_COPY[cause.code] : TAIL_ERROR_COPY.unavailable;
}

export type TailAction = 'pause' | 'resume' | 'approve' | 'stop' | 'dismiss';

/** Next steps of every chat, kept fresh by the change event, and what each project offers for them. */
export class Tails {
  readonly #tails = new SvelteMap<string, TailV1>();
  readonly #projects = new SvelteMap<string, TailProjectV1>();
  readonly #reads = new Map<string, Promise<void>>();
  #started: Promise<void> | undefined;

  constructor(private readonly client: TailClient = tailHost) {}

  get(sessionId: string): TailV1 | undefined {
    return this.#tails.get(sessionId);
  }

  get all(): readonly TailV1[] {
    return [...this.#tails.values()];
  }

  project(workspaceId: string): TailProjectV1 | undefined {
    return this.#projects.get(workspaceId);
  }

  /** Works now: another tail cannot be started over it. */
  busy(sessionId: string): boolean {
    const state = this.#tails.get(sessionId)?.state;
    return state === 'armed' || state === 'running';
  }

  /** A chat opened by a review; its turns are the reviewed chat's business. */
  isReviewer(sessionId: string): boolean {
    for (const tail of this.#tails.values()) if (tail.reviews.some((review) => review.sessionId === sessionId)) return true;
    return false;
  }

  /** Listens first, then reads the list, so no change falls between. A failed start is tried again by the next call. */
  start(): Promise<void> {
    if (remoteMode) return Promise.resolve();
    this.#started ??= (async () => {
      const stop = await this.client.onChanged((event) => this.#accept(event.sessionId, event.tail));
      try {
        const result = await this.client.request({ op: 'list' });
        if (result.type === 'tails') for (const tail of result.tails) this.#accept(tail.sessionId, tail);
      } catch (cause) {
        stop();
        throw cause;
      }
    })().catch(() => {
      this.#started = undefined;
    });
    return this.#started;
  }

  #accept(sessionId: string, tail: TailV1 | undefined): void {
    const known = this.#tails.get(sessionId);
    if (!tail) {
      this.#tails.delete(sessionId);
      return;
    }
    if (known && known.startedAt === tail.startedAt && known.revision > tail.revision) return;
    this.#tails.set(sessionId, tail);
  }

  /** Throws with the reason when the host refuses. */
  async begin(sessionId: string, steps: readonly TailStepV1[], when: 'after-turn' | 'now'): Promise<void> {
    void this.start();
    await this.#ask({ op: 'start', sessionId, steps: [...steps], when });
  }

  async act(sessionId: string, action: TailAction): Promise<void> {
    await this.#ask({ op: action, sessionId });
  }

  /** The message never left: what waited for its answer goes too. */
  async withdraw(sessionId: string): Promise<void> {
    await this.act(sessionId, 'stop').then(() => this.act(sessionId, 'dismiss')).catch(() => undefined);
  }

  /** The chat moved on: a finished tail is no longer news. */
  async leave(sessionId: string): Promise<void> {
    const state = this.#tails.get(sessionId)?.state;
    if (state === 'done' || state === 'stopped') await this.act(sessionId, 'dismiss').catch(() => undefined);
  }

  async #ask(command: Extract<TailCommandV1, { sessionId: string }>): Promise<void> {
    const result = await this.client.request(command);
    if (result.type === 'tail') this.#accept(result.sessionId, result.tail);
  }

  /** Reads a project's commands and habits; `again` asks even if they are known. */
  loadProject(workspaceId: string, again = false): Promise<void> {
    if (remoteMode || !workspaceId || (this.#projects.has(workspaceId) && !again)) return Promise.resolve();
    const running = this.#reads.get(workspaceId);
    if (running) return running;
    const read = this.#project({ op: 'project', workspaceId }).catch(() => undefined).finally(() => this.#reads.delete(workspaceId));
    this.#reads.set(workspaceId, read);
    return read;
  }

  async always(workspaceId: string, steps: readonly TailStepV1[] | undefined): Promise<void> {
    await this.#project({ op: 'always', workspaceId, ...(steps ? { steps: [...steps] } : {}) });
  }

  async mute(workspaceId: string, steps: readonly TailStepV1[]): Promise<void> {
    await this.#project({ op: 'mute', workspaceId, steps: [...steps] });
  }

  async #project(command: Extract<TailCommandV1, { workspaceId: string }>): Promise<void> {
    const result = await this.client.request(command);
    if (result.type === 'project') this.#projects.set(result.project.workspaceId, result.project);
  }
}

export const tails = new Tails();
