import { ApiError } from '../core/errors';
import { idbGet, idbSet } from './idb';
import type { FromWorker, ToWorker } from './protocol';
import { DataService } from './service';

const scope = self as unknown as {
  postMessage(m: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
};

const service = new DataService({ get: idbGet, set: idbSet });
const inFlight = new Map<number, AbortController>();

/** Ownership of the bytes moves to the UI thread; nothing is cloned or kept here. */
const transferables = (r: unknown): Transferable[] => {
  const bytes = (r as { geojson?: unknown } | null)?.geojson;
  return bytes instanceof ArrayBuffer ? [bytes] : [];
};

scope.onmessage = async ({ data }) => {
  if ('cancel' in data) {
    inFlight.get(data.cancel)?.abort();
    return;
  }
  const { id, method, args } = data;
  const ctl = new AbortController();
  inFlight.set(id, ctl);
  try {
    const result = await (service[method] as (...a: unknown[]) => Promise<unknown>).call(service, ...args, ctl.signal);
    if (!ctl.signal.aborted) scope.postMessage({ id, ok: result }, transferables(result));
  } catch (e) {
    if (ctl.signal.aborted) return;
    const err = e instanceof ApiError ? e : new ApiError('bad-response', e instanceof Error ? e.message : String(e));
    scope.postMessage({ id, error: { kind: err.kind, message: err.message, provider: err.provider } });
  } finally {
    inFlight.delete(id);
  }
};
