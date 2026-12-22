import { actionIssue, connectionIssue, type Capabilities } from '@haipham22/browser-ext-agent-shared';

import { INTERNAL_ACTIONS, type ExtensionEvent, type ServerCapabilities } from './ws-server-types.js';

/** Can the loaded extension run what this server sends (R7, D41)? Tells the popup once per reason (R28). */
export class ExtensionCompat {
  // capabilities of the current extension socket; null = none sent (pre-R7 build = protocol 1)
  private caps: Capabilities | null = null;
  // last incompatibility told to the extension, so the popup is not spammed
  private told: string | null = null;

  constructor(
    private readonly serverSide: ServerCapabilities,
    private readonly onEvent: (event: ExtensionEvent, detail?: string) => void,
    private readonly sendFrame: (frame: string) => void,
  ) {}

  reset(): void {
    this.caps = null;
    this.told = null;
  }

  /** null = the loaded extension can run this action; else why not. */
  issueFor(action: string): string | null {
    if (INTERNAL_ACTIONS.has(action)) return null;
    return connectionIssue(this.caps, this.serverSide()) ?? actionIssue(this.caps, action);
  }

  /** R28: the popup shows "outdated" with the reason while tool calls fail EXTENSION_OUTDATED. */
  tell(issue: string): void {
    if (this.told === issue) return;
    this.told = issue;
    this.sendFrame(JSON.stringify({ id: `compat-${Date.now()}`, action: 'compat_status', params: { issue } }));
  }

  received(caps: Capabilities): void {
    this.caps = caps;
    const issue = connectionIssue(caps, this.serverSide());
    if (issue) this.tell(issue);
    this.onEvent(
      issue ? 'outdated' : 'capabilities',
      issue ?? `protocol=${caps.protocolVersion} rev=${caps.implementationRevision}`,
    );
  }
}
