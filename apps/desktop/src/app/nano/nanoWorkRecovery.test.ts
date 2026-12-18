import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NanoExecutionRecoveryV1 } from '../../../../../contracts/nano-execution-ui-v1';
import { readTransferStatus } from '../../../../../contracts/work-transfer-status-v1';
import { nanoExecution, viewerRecovery } from '../../host-api/nanoExecutionClient';
import { nanoWorkRecovery } from './nanoWorkRecovery.svelte';
import { sessionWorkStatus } from './sessionWorkStatus';
import type { SessionSnapshot, WorkspaceSession } from '../../../../../contracts/workspace-v15';
import type { WorkStatusV1 } from '../../../../../contracts/work-status-v1';
import examples from '../../../../../contracts/work-status-v1.json';
import { readWorkStatus, unknownWorkStatus, workDependency } from '../../shared/work/workStatus';

const waiting: NanoExecutionRecoveryV1 = { state: 'waiting-for-activation', target: 'host', grant: 'grant' };
const moved: NanoExecutionRecoveryV1 = { ...waiting, state: 'moved' };

describe('local Nano transfer recovery', () => {
  afterEach(() => vi.restoreAllMocks());

  it('projects the accepted v1 examples and discards stale or unsupported facts', () => {
    expect(unknownWorkStatus).toEqual(examples.fallback);
    for (const item of examples.examples) expect(readWorkStatus(item as WorkStatusV1)).toEqual(item);
    for (const item of examples.rejected) expect(readWorkStatus(item as WorkStatusV1)).toEqual(examples.fallback);
    expect(readWorkStatus({ ...unknownWorkStatus, host: 'local', state: 'running', deviceName: 'private' }))
      .not.toHaveProperty('deviceName');
  });

  it('uses the workspace owner even with a cloud model, until the owner changes or becomes uncertain', () => {
    const session: WorkspaceSession = { id: 's', harness: 'nano', workspaceId: 'w', status: 'running',
      title: 'test', updatedAt: 'today', model: { id: 'cloud', name: 'cloud' } };
    const snapshot = { session, approvals: [] } as unknown as SessionSnapshot;
    expect(sessionWorkStatus(session, snapshot, false, null, false)).toEqual(examples.examples[0]);
    const approval = { sessionId: 's', id: 'request', kind: 'input' as const, title: '', description: '', decisions: [] };
    expect(sessionWorkStatus(session, { ...snapshot, approvals: [approval] }, false, null, true, 'Desk')).toEqual(examples.examples[1]);
    expect(sessionWorkStatus(session, snapshot, true, null, true, 'Desk')).toEqual(unknownWorkStatus);
    expect(sessionWorkStatus(session, snapshot, false, null, true)).toEqual(unknownWorkStatus);
    expect(sessionWorkStatus(session, snapshot, false, undefined, false)).toEqual(unknownWorkStatus);
    expect(sessionWorkStatus({ ...session, id: 'next' }, snapshot, false, null, false)).toEqual(unknownWorkStatus);
    expect(sessionWorkStatus({ ...session, status: 'idle' }, snapshot, false, null, false)).toEqual(unknownWorkStatus);
    expect(sessionWorkStatus(session, snapshot, false, moved, false)).toEqual(unknownWorkStatus);
    const closed = { ...session, status: 'closed' as const };
    expect(sessionWorkStatus(closed, { ...snapshot, session: closed }, false, null, false).state).toBe('idle');
    expect(workDependency(sessionWorkStatus(session, snapshot, false, waiting, false))).toContain('Keep the computer on');
  });

  it('shows a paired viewer only the public transfer state, as on the desktop, and unknown when the host cannot say', () => {
    const id = '9ee7a116-2f42-44c8-a828-9a4ab12ed5d7';
    expect(readTransferStatus({ protocol: 1, sessionId: id, state: 'moved' }, id)).toBe('moved');
    expect(readTransferStatus({ protocol: 1, sessionId: id, state: 'none' }, id)).toBe('none');
    for (const answer of [
      null, [], 'moved', {},
      { protocol: 2, sessionId: id, state: 'moved' },
      { protocol: 1, sessionId: 'another chat', state: 'moved' },
      { protocol: 1, sessionId: id, state: 'gone' },
      { protocol: 1, sessionId: id, state: 'moved', target: 'hst_other' },
    ]) expect(readTransferStatus(answer, id)).toBe('unknown');
    expect(viewerRecovery('none')).toBeNull();
    expect(viewerRecovery('moved')).toEqual({ state: 'moved', target: null, grant: null });
    expect(viewerRecovery('waiting-for-activation')).toEqual({ state: 'waiting-for-activation', target: null, grant: null });
    expect(() => viewerRecovery('unknown')).toThrow();

    const session: WorkspaceSession = { id, harness: 'codex', workspaceId: 'w', status: 'running', title: 'test', updatedAt: 'today' };
    const snapshot = { session, approvals: [] } as unknown as SessionSnapshot;
    // A paired host that cannot report a transfer: the chat stays readable, the computer's role is unknown.
    const older = sessionWorkStatus(session, snapshot, false, null, true, 'Desk', true);
    expect(older).toEqual({ host: 'paired', state: 'running', dependency: 'unknown', deviceName: 'Desk' });
    expect(workDependency(older)).toBe('It is not known whether this task needs the computer.');
    expect(sessionWorkStatus(session, snapshot, false, null, true, 'Desk').dependency).toBe('required');
    // The desktop always reads its own journal.
    expect(sessionWorkStatus(session, snapshot, false, null, false, undefined, true)).toEqual(examples.examples[0]);
    // A confirmed or pending move reads as on the desktop.
    expect(sessionWorkStatus(session, snapshot, false, viewerRecovery('moved'), true, 'Desk')).toEqual(unknownWorkStatus);
    expect(workDependency(sessionWorkStatus(session, snapshot, false, viewerRecovery('waiting-for-activation'), true, 'Desk')))
      .toContain('Keep the computer on');
  });

  it('shares the selected chat and dialog journal read', async () => {
    const recover = vi.spyOn(nanoExecution, 'recovery').mockResolvedValue(waiting);
    const selected = nanoWorkRecovery.load('selected');
    expect(nanoWorkRecovery.load('selected')).toBe(selected);
    await expect(selected).resolves.toEqual(waiting);
    expect(recover).toHaveBeenCalledExactlyOnceWith('selected');
    expect(nanoWorkRecovery.get('selected')).toEqual(waiting);
  });

  it('reports only compatible owner states for an identified turn', () => {
    const session: WorkspaceSession = { id: 's', harness: 'pi', workspaceId: 'w', status: 'running', title: 'test', updatedAt: 'today' };
    const status = (phase: NonNullable<WorkspaceSession['turnV1']>['phase'], state: 'running' | 'idle', stale = false) => {
      const current = { ...session, status: state, turnV1: { id: '9ee7a116-2f42-44c8-a828-9a4ab12ed5d7', phase } };
      const snapshot = { session: current, approvals: [] } as unknown as SessionSnapshot;
      return sessionWorkStatus(current, snapshot, stale, null, false).state;
    };
    expect(status('stopping', 'running')).toBe('stopping');
    expect(status('stopped', 'running')).toBe('unknown');
    expect(status('stopped', 'idle')).toBe('stopped');
    expect(status('stopped', 'idle', true)).toBe('unknown');
    expect(status('completed', 'idle')).toBe('completed');
    expect(status('failed', 'idle')).toBe('failed');
    expect(status('unknown', 'running')).toBe('unknown');
  });

  it('discards an old no-transfer answer while a refresh is pending and after an error', async () => {
    nanoWorkRecovery.update('old', null);
    expect(nanoWorkRecovery.confirmed('old')).toBeNull();
    vi.spyOn(nanoExecution, 'recovery').mockRejectedValue(new Error('unavailable'));
    const pending = nanoWorkRecovery.load('old');
    expect(nanoWorkRecovery.confirmed('old')).toBeUndefined();
    await expect(pending).rejects.toThrow('unavailable');
    expect(nanoWorkRecovery.confirmed('old')).toBeUndefined();
  });

  it('keeps a newer move confirmation when an earlier journal read finishes late', async () => {
    let finish!: (recovery: NanoExecutionRecoveryV1) => void;
    vi.spyOn(nanoExecution, 'recovery').mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const read = nanoWorkRecovery.load('confirmed');
    nanoWorkRecovery.update('confirmed', moved);
    finish(waiting);
    await expect(read).resolves.toEqual(moved);
    expect(nanoWorkRecovery.get('confirmed')).toEqual(moved);
  });
});
