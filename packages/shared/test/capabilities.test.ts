import { describe, it, expect } from 'vitest';

import {
  COMMAND_ACTIONS,
  PROTOCOL_VERSION,
  actionIssue,
  capabilitiesFrame,
  capabilitiesSchema,
  connectionIssue,
} from '../src/index.js';

const server = { protocolVersion: PROTOCOL_VERSION, minExtensionProtocol: 1, expectedRevision: 'unknown' };
const ext = capabilitiesFrame('abc', COMMAND_ACTIONS);

describe('capabilities (R7)', () => {
  it('frame parses and a same-protocol extension is compatible', () => {
    expect(capabilitiesSchema.parse(ext)).toEqual(ext);
    expect(connectionIssue(ext, server)).toBeNull();
  });

  it('protocol is a range: older-but-supported extension ok, too old or needing a newer server rejected', () => {
    const s3 = { protocolVersion: 3, minExtensionProtocol: 2, expectedRevision: 'unknown' };
    expect(connectionIssue({ ...ext, protocolVersion: 2, minProtocol: 1 }, s3)).toBeNull();
    expect(connectionIssue({ ...ext, protocolVersion: 1, minProtocol: 1 }, s3)).toMatch(/update the extension/);
    expect(connectionIssue({ ...ext, protocolVersion: 5, minProtocol: 4 }, s3)).toMatch(/update the server/);
    expect(connectionIssue({ ...ext, protocolVersion: 5, minProtocol: 3 }, s3)).toBeNull();
  });

  it('extension built before the handshake counts as protocol 1', () => {
    expect(connectionIssue(null, server)).toBeNull();
    expect(connectionIssue(null, { ...server, minExtensionProtocol: 2 })).toMatch(/protocol 1/);
    expect(actionIssue(null, 'anything')).toBeNull();
  });

  it('revision is only compared when the server knows the sources', () => {
    expect(connectionIssue(ext, { ...server, expectedRevision: 'abc' })).toBeNull();
    expect(connectionIssue(ext, { ...server, expectedRevision: 'new' })).toMatch(/revision abc.*new/);
    expect(
      connectionIssue({ ...ext, implementationRevision: 'unknown' }, { ...server, expectedRevision: 'new' }),
    ).toBeNull();
  });

  it('a missing action fails only that action', () => {
    const old = { ...ext, actions: ext.actions.filter((a) => a !== 'wait_for') };
    expect(actionIssue(old, 'wait_for')).toMatch(/does not support "wait_for"/);
    expect(actionIssue(old, 'click')).toBeNull();
  });
});
