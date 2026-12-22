// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import { CAPTURE_ATTR, LOG_DATASET_KEY, LOG_EVENT } from '../src/content/console-channel.js';
import { capturingSince, droppedEntries, getLogs, startCapture, stopCapture } from '../src/content/console-capture.js';

/** What console-main.ts does in the MAIN world: hand a frame over through the dataset + an event. */
function pageLogs(level: string, text: string): void {
  document.documentElement.dataset[LOG_DATASET_KEY] = JSON.stringify({ level, text });
  document.dispatchEvent(new Event(LOG_EVENT));
}

describe('console capture buffer (D10, D49, R55)', () => {
  it('captures page frames only while on, filters by level and time, counts what the ring pushed out', () => {
    expect(capturingSince()).toBeNull();
    pageLogs('warn', 'before capture'); // nothing listens yet
    startCapture();
    expect(document.documentElement.hasAttribute(CAPTURE_ATTR)).toBe(true);
    expect(capturingSince()).toMatch(/^\d{4}-/);
    pageLogs('warn', 'loaded');
    pageLogs('error', 'boom');
    pageLogs('debug', 'not a level'); // refused shape
    console.info('extension own'); // the content script's own console
    expect(getLogs({}).map((e) => e.text)).toEqual(['loaded', 'boom', 'extension own']);
    expect(getLogs({ level: 'error' }).map((e) => e.text)).toEqual(['boom']);
    expect(getLogs({ since: Date.now() + 1000 })).toEqual([]);
    for (let i = 0; i < 510; i++) pageLogs('log', `flood ${i}`);
    expect(getLogs({})).toHaveLength(500);
    expect(droppedEntries()).toBeGreaterThanOrEqual(13);
    stopCapture();
    expect(document.documentElement.hasAttribute(CAPTURE_ATTR)).toBe(false);
    expect(capturingSince()).toBeNull();
    pageLogs('log', 'after stop');
    expect(getLogs({}).some((e) => e.text === 'after stop')).toBe(false);
  });
});
