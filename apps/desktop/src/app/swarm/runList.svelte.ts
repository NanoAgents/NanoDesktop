import { swarmErrorText, swarmHost, swarmRuns, type SwarmRunSummaryV2 } from '../../host-api/swarmClient';
import { throttle } from './runView';

const REFRESH_MS = 1_000;

/** Every run of every project, newest first; kept fresh while somebody shows it. */
class SwarmRunList {
  runs = $state.raw<SwarmRunSummaryV2[]>();
  error = $state('');
  #users = 0;
  #request = 0;
  #stop: (() => void) | undefined;
  #refresh = throttle(() => void this.load(), REFRESH_MS);

  /** Call from an effect or `onMount`; the answer lets go. */
  use(): () => void {
    this.#users += 1;
    if (this.#users === 1) this.#start();
    return () => {
      this.#users -= 1;
      if (this.#users > 0) return;
      this.#refresh.cancel();
      this.#stop?.();
      this.#stop = undefined;
    };
  }

  async load(): Promise<void> {
    const request = ++this.#request;
    try {
      const next = await swarmRuns(undefined);
      if (request !== this.#request) return;
      this.runs = next;
      this.error = '';
    } catch (cause) {
      if (request === this.#request) this.error = swarmErrorText(cause);
    }
  }

  forget(id: string): void {
    this.runs = this.runs?.filter((item) => item.id !== id);
  }

  #start(): void {
    this.#refresh();
    swarmHost
      .onChanged(() => this.#refresh())
      .then((stop) => {
        if (this.#users === 0 || this.#stop) stop();
        else this.#stop = stop;
      })
      .catch((cause: unknown) => (this.error = swarmErrorText(cause)));
  }
}

export const swarmRunList = new SwarmRunList();

const LIVE = new Set<SwarmRunSummaryV2['status']>(['planning', 'working', 'summing', 'paused']);

/** The runs a project shows among its chats: every one under way, the latest others, and the open one. */
export function projectRuns(runs: readonly SwarmRunSummaryV2[], workspaceId: string, currentId: string | undefined, latest = 2): SwarmRunSummaryV2[] {
  const mine = runs.filter((run) => run.workspaceId === workspaceId);
  const ended = new Set(mine.filter((run) => !LIVE.has(run.status)).slice(0, latest).map((run) => run.id));
  return mine.filter((run) => LIVE.has(run.status) || ended.has(run.id) || run.id === currentId);
}
