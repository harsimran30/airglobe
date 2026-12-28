import type { ErrorKind } from '../core/errors';
import type { DataService } from './service';

export type Api = Pick<DataService, 'cities' | 'region' | 'nearby' | 'now' | 'sensors' | 'stations' | 'station' | 'point' | 'search'>;
export type Method = keyof Api;

export type ToWorker = { id: number; method: Method; args: unknown[] } | { cancel: number };

export type FromWorker =
  | { id: number; ok: unknown }
  | { id: number; error: { kind: ErrorKind; message: string; provider: string } };
