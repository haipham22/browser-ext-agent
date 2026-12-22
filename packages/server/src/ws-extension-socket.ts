import type { WebSocket } from 'ws';

import {
  capabilitiesSchema,
  responseSchema,
  type AgentResponse,
  type Capabilities,
} from '@haipham22/browser-ext-agent-shared';

import { rawDataToText } from './ws-peer-socket.js';

/** Frames from the extension socket: its capabilities handshake (R7), command responses; its close. */
export function listenExtensionSocket(
  ws: WebSocket,
  h: { onCapabilities(c: Capabilities): void; onResponse(r: AgentResponse): void; onClose(code: number): void },
): void {
  ws.on('message', (data) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawDataToText(data));
    } catch {
      return; // malformed frame -> ignore without killing connection
    }
    const caps = capabilitiesSchema.safeParse(parsed);
    if (caps.success) {
      h.onCapabilities(caps.data);
      return;
    }
    const r = responseSchema.safeParse(parsed);
    if (r.success) h.onResponse(r.data);
  });
  ws.on('close', (code) => h.onClose(code));
  ws.on('error', () => {
    // close event fires after error -> cleanup happens there.
  });
}
