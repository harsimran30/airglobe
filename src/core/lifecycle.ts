/** Collects teardown callbacks and runs them once, last-in first-out. */
export class Disposer {
  #stack: (() => void)[] = [];
  #done = false;

  get disposed() {
    return this.#done;
  }

  add(fn: () => void): void {
    if (this.#done) fn();
    else this.#stack.push(fn);
  }

  listen<T extends EventTarget>(target: T, type: string, fn: (e: any) => void, o?: AddEventListenerOptions): void {
    target.addEventListener(type, fn, o);
    this.add(() => target.removeEventListener(type, fn, o));
  }

  dispose(): void {
    if (this.#done) return;
    this.#done = true;
    while (this.#stack.length) {
      try {
        this.#stack.pop()!();
      } catch (e) {
        console.error('Teardown step failed', e);
      }
    }
  }
}

/**
 * Repeats an async job, never overlapping itself. Stops while paused (hidden tab) and
 * catches up on resume only if a run was missed.
 */
export class Poller {
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running = false;
  #paused = false;
  #stopped = true;
  #dueAt = 0;

  constructor(
    private readonly job: () => Promise<unknown>,
    private readonly everyMs: number,
  ) {}

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#dueAt = Date.now();
    this.#schedule();
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  setPaused(paused: boolean): void {
    this.#paused = paused;
    if (paused) clearTimeout(this.#timer);
    else this.#schedule();
  }

  /** Run now, unless a run is in progress. */
  kick(): void {
    this.#dueAt = Date.now();
    this.#schedule();
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    if (this.#stopped || this.#paused || this.#running) return;
    this.#timer = setTimeout(() => void this.#run(), Math.max(0, this.#dueAt - Date.now()));
  }

  async #run(): Promise<void> {
    this.#running = true;
    this.#dueAt = Date.now() + this.everyMs;
    try {
      await this.job();
    } catch {
      // The job reports its own errors; the loop must survive them.
    } finally {
      this.#running = false;
      this.#schedule();
    }
  }
}
