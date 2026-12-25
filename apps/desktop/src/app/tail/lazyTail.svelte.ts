export type TailCode = typeof import('./tailCode');

/** Next steps load after first paint (first-screen budget, ADR-027); a chat works the same without them. */
class LazyTail {
  code = $state.raw<TailCode | undefined>();
  #pending: Promise<TailCode | undefined> | undefined;

  load(): Promise<TailCode | undefined> {
    this.#pending ??= import('./tailCode').then(
      (code) => (this.code = code),
      () => (this.#pending = undefined),
    );
    return this.#pending;
  }
}

export const lazyTail = new LazyTail();
