import { ApiError, aborted } from '../core/errors';
import type { FromWorker, Method, Api, ToWorker } from './protocol';

export interface WorkerLike {
  postMessage(m: ToWorker): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
}

interface Pending {
  resolve: (v: any) => void;
  reject: (e: ApiError) => void;
  cleanup: () => void;
}

const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;

/**
 * Typed calls into the data worker. The worker starts on first use, cancels work when the
 * caller's signal aborts, and is replaced if it crashes, up to three times a minute.
 */
export class WorkerClient {
  #worker: WorkerLike | undefined;
  #pending = new Map<number, Pending>();
  #nextId = 1;
  #crashes: number[] = [];
  #disposed = false;

  constructor(private readonly spawn: () => WorkerLike) {}

  get pendingCount() {
    return this.#pending.size;
  }

  call<M extends Method>(method: M, args: unknown[] = [], signal?: AbortSignal): ReturnType<Api[M]> {
    return new Promise((resolve, reject) => {
      if (this.#disposed || signal?.aborted) return reject(aborted());
      const id = this.#nextId++;
      const onAbort = () => {
        this.#take(id)?.reject(aborted());
        this.#worker?.postMessage({ cancel: id });
      };
      this.#pending.set(id, { resolve, reject, cleanup: () => signal?.removeEventListener('abort', onAbort) });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.#ensure().postMessage({ id, method, args });
      } catch (e) {
        this.#take(id)?.reject(new ApiError('unavailable', e instanceof Error ? e.message : 'Worker unavailable'));
      }
    }) as ReturnType<Api[M]>;
  }

  dispose(): void {
    this.#disposed = true;
    this.#stop(aborted());
  }

  #ensure(): WorkerLike {
    if (this.#worker) return this.#worker;
    const now = Date.now();
    this.#crashes = this.#crashes.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.#crashes.length >= MAX_RESTARTS) throw new Error('The data worker keeps crashing. Reload the page.');
    const w = this.spawn();
    w.onmessage = ({ data }) => {
      const p = this.#take(data.id);
      if (!p) return; // cancelled while the answer was on its way
      if ('ok' in data) p.resolve(data.ok);
      else p.reject(new ApiError(data.error.kind, data.error.message, data.error.provider));
    };
    w.onerror = (e) => {
      e.preventDefault?.();
      this.#crashes.push(Date.now());
      this.#stop(new ApiError('unavailable', 'The data worker crashed and will restart'));
    };
    return (this.#worker = w);
  }

  #take(id: number): Pending | undefined {
    const p = this.#pending.get(id);
    this.#pending.delete(id);
    p?.cleanup();
    return p;
  }

  #stop(reason: ApiError): void {
    this.#worker?.terminate();
    this.#worker = undefined;
    for (const id of [...this.#pending.keys()]) this.#take(id)?.reject(reason);
  }
}
