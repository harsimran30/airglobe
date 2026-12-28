export type ErrorKind = 'aborted' | 'network' | 'timeout' | 'rate-limited' | 'auth' | 'http' | 'bad-response' | 'unavailable';

export class ApiError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly provider = '',
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const isAbort = (e: unknown): boolean =>
  (e instanceof ApiError && e.kind === 'aborted') || (e instanceof Error && e.name === 'AbortError');

export const aborted = (): ApiError => new ApiError('aborted', 'Request cancelled');
