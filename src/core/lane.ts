import { ApiError, aborted } from './errors';

export interface LaneOptions {
  maxConcurrent: number;
  /** Token-bucket size, in provider "calls". */
  capacity: number;
  refillPerSec: number;
}

export interface JobOptions {
  cost?: number;
  /** Higher runs first. User actions outrank background refreshes. */
  priority?: number;
  signal?: AbortSignal | undefined;
}

interface Job {
  cost: number;
  priority: number;
  start: () => void;
  cancel: (e: ApiError) => void;
}

/**
 * One per provider: caps concurrency and spends a weighted token bucket, so a slow or throttled
 * API can never starve the others.
 */
export class Lane {
  #queue: Job[] = [];
  #active = 0;
  #tokens: number;
  #refilledAt = Date.now();
  #pausedUntil = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: LaneOptions) {
    this.#tokens = o.capacity;
  }

  get stats() {
    return { active: this.#active, queued: this.#queue.length };
  }

  run<T>(work: () => Promise<T>, { cost = 1, priority = 0, signal }: JobOptions = {}): Promise<T> {
    if (this.#closed || signal?.aborted) return Promise.reject(aborted());
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const i = this.#queue.indexOf(job);
        if (i < 0) return; // already running: `work` owns the signal from here
        this.#queue.splice(i, 1);
        reject(aborted());
        this.#pump();
      };
      const job: Job = {
        cost: Math.min(cost, this.o.capacity),
        priority,
        cancel: (e) => {
          signal?.removeEventListener('abort', onAbort);
          reject(e);
        },
        start: () => {
          signal?.removeEventListener('abort', onAbort);
          this.#active++;
          work()
            .then(resolve, reject)
            .finally(() => {
              this.#active--;
              this.#pump();
            });
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const at = this.#queue.findIndex((q) => q.priority < priority);
      this.#queue.splice(at < 0 ? this.#queue.length : at, 0, job);
      this.#pump();
    });
  }

  /** Stop launching work for a while, e.g. after a 429. */
  pause(ms: number): void {
    this.#pausedUntil = Math.max(this.#pausedUntil, Date.now() + ms);
    this.#pump();
  }

  dispose(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    for (const job of this.#queue.splice(0)) job.cancel(aborted());
  }

  #pump(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#closed) return;
    while (this.#queue.length && this.#active < this.o.maxConcurrent) {
      const now = Date.now();
      this.#tokens = Math.min(this.o.capacity, this.#tokens + ((now - this.#refilledAt) / 1000) * this.o.refillPerSec);
      this.#refilledAt = now;
      const head = this.#queue[0]!;
      const forTokens = ((head.cost - this.#tokens) / this.o.refillPerSec) * 1000;
      const wait = Math.max(this.#pausedUntil - now, forTokens);
      if (wait > 0) {
        this.#timer = setTimeout(() => this.#pump(), Math.ceil(wait));
        return;
      }
      this.#tokens -= head.cost;
      this.#queue.shift();
      head.start();
    }
  }
}
