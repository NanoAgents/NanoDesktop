import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WORK_STOP_COMMAND, type StopTurnRequestV1 } from '../../../../contracts/work-stop-v1';
import spec from '../../../../contracts/work-stop-v1.json';
import type { WorkspaceSession } from '../../../../contracts/workspace-v15';
import { stopUnavailable, stopWorkTurn, unknownStop, updateForStop } from './workStopClient';

const { invoke, supports } = vi.hoisted(() => ({ invoke: vi.fn(), supports: vi.fn() }));
vi.mock('./transport', () => ({ hostInvoke: invoke, hostSupports: supports }));

const turnId = 'f4c215ff-2934-4720-8236-f979ecee0b26';
const session: WorkspaceSession = { id: 'current', status: 'running', workspaceId: 'ws', harness: 'pi',
  updatedAt: 'today', title: 'Chat', turnV1: { id: turnId, phase: 'active' } };

describe('versioned stop for one turn', () => {
  beforeEach(() => {
    invoke.mockReset();
    supports.mockReset().mockReturnValue(true);
  });

  it('binds the reply to all three IDs and uses the same version as the owner map', async () => {
    expect(spec.version).toBe(1);
    expect(spec.owners.filter((item) => item.owner !== 'managed').map((item) => item.command)).toEqual([WORK_STOP_COMMAND, WORK_STOP_COMMAND]);
    invoke.mockImplementationOnce((_name: string, { request }: { request: StopTurnRequestV1 }) =>
      ({ ...request, protocol: 1, outcome: 'accepted' }));
    expect(stopUnavailable(session, false)).toBeUndefined();
    expect(await stopWorkTurn(session.id, turnId)).toBe('accepted');
    expect(invoke).toHaveBeenCalledWith(WORK_STOP_COMMAND, { request: { sessionId: session.id, turnId, commandId: expect.any(String) } });
  });

  it('disables an ambiguous target and never falls back to a broad interrupt on an old desktop', async () => {
    expect(stopUnavailable(session, true)).toBe('Checking status…');
    const withoutTurn = { ...session };
    delete withoutTurn.turnV1;
    expect(stopUnavailable(withoutTurn, false)).toBe('Check the current status before stopping a turn.');
    expect(stopUnavailable({ ...session, turnV1: { id: turnId, phase: 'unknown' } }, false)).toBe(unknownStop);
    expect(stopUnavailable({ ...session, turnV1: { id: turnId, phase: 'stopping' } }, false)).toBe('Stopping…');
    expect(stopUnavailable({ ...session, turnV1: { id: 'malformed', phase: 'active' } }, false)).toBe(updateForStop);
    supports.mockReturnValue(false);
    expect(stopUnavailable(session, false)).toBe(updateForStop);
    expect(await stopWorkTurn(session.id, turnId)).toBe('unsupported');
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([{ protocol: 2 }, { sessionId: 'other' }, { turnId: 'next' }, { commandId: 'different' }, { outcome: 'stopped' }])(
    'rejects an inconsistent receipt without a replay %j', async (overwrite) => {
      invoke.mockImplementationOnce((_name: string, { request }: { request: StopTurnRequestV1 }) =>
        ({ ...request, protocol: 1, outcome: 'accepted', ...overwrite }));
      expect(await stopWorkTurn(session.id, turnId)).toBe('unknown');
      expect(invoke).toHaveBeenCalledTimes(1);
    });

  it('never infers a stop or retries after transport loss', async () => {
    invoke.mockRejectedValueOnce(new Error('network'));
    expect(await stopWorkTurn(session.id, turnId)).toBe('unknown');
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
