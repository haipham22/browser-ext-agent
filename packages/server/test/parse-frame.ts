import type { RawData } from 'ws';

/** A WebSocket text frame as JSON; the caller names the shape it expects. */
export function parseFrame<T = { id: string; action: string }>(data: RawData): T {
  return JSON.parse((data as Buffer).toString('utf8')) as T;
}
