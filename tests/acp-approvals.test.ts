import { describe, expect, it } from 'vitest';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import type { AcpSnapshot } from '../src/shared/workbench';
import { AcpApprovals } from '../src/main/acp-approvals';

const edit: RequestPermissionRequest = {
  sessionId: 'session', toolCall: { toolCallId: 'write', title: 'Edit file', kind: 'edit' },
  options: [
    { optionId: 'remember', kind: 'allow_always', name: 'Always allow' },
    { optionId: 'yes', kind: 'allow_once', name: 'Allow' },
    { optionId: 'no', kind: 'reject_once', name: 'Deny' },
  ],
};
function fixture() {
  const state: AcpSnapshot = { entries: [], queued: [], queuePaused: false, connected: true, working: true };
  return { state, approvals: new AcpApprovals(state, () => {}) };
}

describe('local ACP permission requests', () => {
  it('prefers a one-time grant in full access and waits for interactive warnings', async () => {
    const { state, approvals } = fixture();
    const signal = new AbortController().signal;
    await expect(approvals.request(edit, signal, true)).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    const warning = { ...edit, options: edit.options.map(o => ({ ...o, _meta: { 'agy.security.warning': { message: 'Review the destination' } } })) };
    const pending = approvals.request(warning, signal, true);
    const request = state.approvals![0];
    expect(request.detail).toContain('Review the destination');
    approvals.respond(request.id, 'no');
    await expect(pending).resolves.toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
  });

  it('keeps parallel requests independent and retires pending options on abort or shutdown', async () => {
    const { state, approvals } = fixture();
    const abort = new AbortController();
    const first = approvals.request(edit, abort.signal, false);
    const second = approvals.request(edit, new AbortController().signal, false);
    const [old, live] = state.approvals!;
    expect(() => approvals.respond(live.id, 'unknown')).toThrow();
    abort.abort();
    await expect(first).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    expect(state.approvals?.map(r => r.id)).toEqual([live.id]);
    expect(() => approvals.respond(old.id, 'yes')).toThrow();
    approvals.cancel();
    await expect(second).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    expect(state.approvals).toEqual([]);
  });
});
