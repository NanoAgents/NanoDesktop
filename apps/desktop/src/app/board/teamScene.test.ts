import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardV1, CardV1 } from '../../host-api/boardClient';
import type { TeammateV1 } from '../../host-api/teammatesClient';
import { LAB_BOARD_REVIEW_MS, LAB_BOARD_RUN_MS } from '../../host-api/lab/boardFake';
import type { LabHost } from '../../host-api/lab/labHost';
import { labHost } from '../../host-api/lab/labTestKit';
import { DEMO_PROJECTS } from '../../host-api/lab/scenarios/demoChats';
import { hostText } from './hostText';
import { isCycleRoot, situationOf, waitingForPerson } from './situation';
import { stripOf, teamFlights, teamScene, teamShapes } from './teamScene';

const WS = DEMO_PROJECTS.video;
const read = async (host: LabHost): Promise<BoardV1> => structuredClone((await host.invoke<{ board: BoardV1 }>('board_command_v1', { command: { type: 'get', workspaceId: WS } })).board);
const teamOf = async (host: LabHost): Promise<TeammateV1[]> => (await host.invoke<{ teammates: TeammateV1[] }>('teammates_command_v1', { command: { type: 'list', workspaceId: WS } })).teammates;
const card = (board: BoardV1, title: string): CardV1 => {
  const found = board.cards.find((item) => item.title.startsWith(title));
  if (!found) throw new Error(title);
  return found;
};
const text = (board: BoardV1, item: CardV1): string | undefined => situationOf(board, item, () => '@x')?.text;

describe('a cycle on the board', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows who works, what waits for the person and what each card waits for', async () => {
    const host = labHost('demo', { boardCycle: true });
    const [board, team] = [await read(host), await teamOf(host)];
    const scene = teamScene(board, team, Date.now());
    expect(scene.root?.title).toBe('Weekly growth review');
    expect(scene.lead?.teammate.handle).toBe('director');
    expect(scene.reviewing).toBe(false);
    expect([scene.done, scene.total]).toEqual([1, 4]);
    expect(scene.workers.filter((item) => item.card).map((item) => item.teammate.handle)).toEqual(expect.arrayContaining(['analyst', 'writer']));
    expect(text(board, card(board, '[1]'))).toBe('Works');
    expect(text(board, card(board, '[3]'))).toBe('The result waits for the review');
    expect(situationOf(board, card(board, '[4]'), () => '@x')?.actions[0]?.kind).toBe('start');
    expect(waitingForPerson(board).map((item) => item.title)).toContain('[4] Plan posts for the channels');
  });

  it('flies work out, back, and back again after a rejected review, until it is accepted', async () => {
    const host = labHost('demo', { boardCycle: true });
    let board = await read(host);
    const pending = board.pendingStarts.find((item) => item.cardId === card(board, '[4]').id);
    await host.invoke('board_command_v1', { command: { type: 'resolvePendingStart', workspaceId: WS, pendingStartId: pending?.id, accept: true } });
    board = await read(host);
    await vi.advanceTimersByTimeAsync(LAB_BOARD_RUN_MS + 1000);
    const delivered = await read(host);
    const root = (value: BoardV1): CardV1 => value.cards.find(isCycleRoot) as CardV1;
    expect(teamFlights(board, delivered).filter((item) => item.to === 'source')).toHaveLength(3);
    expect(text(delivered, root(delivered))).toBe('Reviews the results');
    await vi.advanceTimersByTimeAsync(LAB_BOARD_REVIEW_MS);
    const returned = await read(host);
    expect(root(returned).reviewRound).toBe(1);
    expect(teamFlights(delivered, returned).filter((item) => item.bad)).toHaveLength(1);
    expect(text(returned, card(returned, '[1]'))).toBe('Reworks after the review');
    await vi.advanceTimersByTimeAsync(LAB_BOARD_RUN_MS + LAB_BOARD_REVIEW_MS + 1000);
    const accepted = await read(host);
    expect(root(accepted).status).toBe('inReview');
    expect(situationOf(accepted, root(accepted), () => '@x')?.actions[0]?.kind).toBe('accept');
    expect(teamFlights(returned, accepted).some((item) => item.to === 'result')).toBe(true);
  });

  it('offers to accept or to return what the review rejected', async () => {
    const board = await read(labHost('demo', { boardCycle: true }));
    const root = board.cards.find(isCycleRoot) as CardV1;
    root.status = 'blocked';
    Object.assign(root, { reviewRemarks: { summary: 'no', cards: [] } });
    expect(situationOf(board, root, () => '@x')?.actions.map((item) => item.kind)).toEqual(['accept', 'return']);
  });

  it('gives each teammate a shape of its own and keeps everyone inside the strip', async () => {
    const host = labHost('demo', { boardCycle: true });
    const team = await teamOf(host);
    expect(new Set(teamShapes(team).values()).size).toBe(team.length);
    const scene = teamScene(await read(host), team, Date.now());
    for (const room of [260, 500, 1100]) {
      const { seats, hidden } = stripOf(scene, room);
      expect(seats.length + hidden).toBe(team.length);
      expect(seats.filter((seat) => seat.figure.card)).toHaveLength(2);
      let edge = 0;
      for (const seat of seats) {
        expect(seat.x - seat.size / 2).toBeGreaterThanOrEqual(edge);
        edge = seat.x + seat.size / 2 + seat.caption;
      }
      expect(edge).toBeLessThanOrEqual(room);
    }
  });
});

describe('hostText', () => {
  const mark = (key: string, values: readonly (string | number)[] = []): string => `<${key.replace(/\{(\d)\}/gu, (_, index: string) => String(values[Number(index)]))}>`;
  it('translates the words of the host and leaves the result alone', () => {
    expect(hostText('@a finished. Result:\n\n# My result\n\n@a failed: x', mark)).toBe('**<@a finished. Result:>**\n\n# My result\n\n@a failed: x');
    expect(hostText('Automation root is blocked: child card #4 failed; not all child cards are ready.', mark)).toBe('<Automation root is blocked: <child card #4 failed>; <not all child cards are ready>.>');
    expect(hostText('Something else', mark)).toBe('Something else');
  });
});
