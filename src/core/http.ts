import { ApiError, aborted } from './errors';
import { Lane, type JobOptions, type LaneOptions } from './lane';

export interface GetOptions extends JobOptions {
  timeoutMs?: number;
  retries?: number;
}

const RETRYABLE = new Set(['network', 'timeout', 'rate-limited', 'http']);
const BREAKER_THRESHOLD = 4;
const BREAKER_BASE_MS = 30_000;
const BREAKER_MAX_MS = 300_000;

/** GET-JSON client for one provider: lane, timeout, jittered retry and circuit breaker. */
export class HttpClient {
  readonly #lane: Lane;
  readonly #closing = new AbortController();
  #failures = 0;
  #openUntil = 0;

  constructor(
    readonly provider: string,
    limits: LaneOptions,
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
  ) {
    this.#lane = new Lane(limits);
  }

  get stats() {
    return this.#lane.stats;
  }

  async getJson(url: string, o: GetOptions = {}): Promise<unknown> {
    const retries = o.retries ?? 2;
    for (let attempt = 0; ; attempt++) {
      const waitMs = this.#openUntil - Date.now();
      if (waitMs > 0) throw new ApiError('unavailable', `${this.provider} is failing; next try in ${Math.ceil(waitMs / 1000)} s`, this.provider);
      try {
        const body = await this.#lane.run(() => this.#once(url, o), o);
        this.#failures = 0;
        return body;
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError('network', String(e), this.provider);
        if (err.kind === 'aborted') throw err;
        if (err.kind === 'rate-limited') this.#lane.pause(err.retryAfterMs ?? 60_000);
        else if (RETRYABLE.has(err.kind)) this.#recordFailure();
        if (!RETRYABLE.has(err.kind) || attempt >= retries) throw err;
        await sleep(Math.random() * 500 * 2 ** attempt + 250, o.signal);
      }
    }
  }

  dispose(): void {
    this.#closing.abort();
    this.#lane.dispose();
  }

  #recordFailure(): void {
    if (++this.#failures < BREAKER_THRESHOLD) return;
    this.#openUntil = Date.now() + Math.min(BREAKER_MAX_MS, BREAKER_BASE_MS * 2 ** (this.#failures - BREAKER_THRESHOLD));
  }

  async #once(url: string, { signal, timeoutMs = 15_000 }: GetOptions): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signals = [timeout, this.#closing.signal, ...(signal ? [signal] : [])];
    try {
      // `no-referrer` keeps the page address out of third-party logs.
      const res = await this.fetchFn(url, { signal: AbortSignal.any(signals), referrerPolicy: 'no-referrer', credentials: 'omit' });
      if (!res.ok) throw await this.#httpError(res);
      try {
        return await res.json();
      } catch (e) {
        if (e instanceof SyntaxError) throw new ApiError('bad-response', `${this.provider} sent invalid JSON`, this.provider);
        throw e;
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (signal?.aborted || this.#closing.signal.aborted) throw aborted();
      if (timeout.aborted) throw new ApiError('timeout', `${this.provider} took longer than ${timeoutMs / 1000} s`, this.provider);
      throw new ApiError('network', `Could not reach ${this.provider}`, this.provider);
    }
  }

  async #httpError(res: Response): Promise<ApiError> {
    const reason = await res
      .json()
      .then((b: { reason?: unknown }) => (typeof b?.reason === 'string' ? `: ${b.reason}` : ''))
      .catch(() => '');
    const s = res.status;
    if (s === 429) {
      const seconds = Number(res.headers.get('retry-after'));
      return new ApiError('rate-limited', `${this.provider} rate limit reached${reason}`, this.provider, seconds > 0 ? seconds * 1000 : undefined);
    }
    if (s === 401 || s === 403) return new ApiError('auth', `${this.provider} refused the credentials`, this.provider);
    // 4xx will fail the same way again, so only 5xx keeps the retryable kind.
    return new ApiError(s >= 500 ? 'http' : 'bad-response', `${this.provider} answered ${s}${reason}`, this.provider);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const onAbort = () => {
      clearTimeout(t);
      reject(aborted());
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
