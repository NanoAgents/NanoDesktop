import { describe, expect, it } from 'vitest';
import { DEFAULT_BOARD_SETTINGS, isBoard, piBoardToolEnabled } from './boardClient';

const board = (settings: Record<string, unknown>): Record<string, unknown> => ({
  workspaceId: 'ws',
  enabled: true,
  settings,
  cards: [],
  proposals: [],
  pendingStarts: [],
  nextNumber: 1,
  revision: 1,
  updatedAt: '',
});

describe('board client Pi board tool setting', () => {
  it('is off by default and for old boards that omit the additive field', () => {
    expect(piBoardToolEnabled(DEFAULT_BOARD_SETTINGS)).toBe(false);
    expect(piBoardToolEnabled(undefined)).toBe(false);
    expect(piBoardToolEnabled({})).toBe(false);
  });

  it('is on only for an explicit boolean true', () => {
    expect(piBoardToolEnabled({ piBoardTool: true })).toBe(true);
    expect(piBoardToolEnabled({ piBoardTool: false })).toBe(false);
  });

  it('accepts the field when absent or boolean and rejects another type', () => {
    const legacy = { ...DEFAULT_BOARD_SETTINGS };
    delete legacy.piBoardTool;
    expect(isBoard(board(legacy))).toBe(true);
    expect(isBoard(board({ ...DEFAULT_BOARD_SETTINGS, piBoardTool: true }))).toBe(true);
    expect(isBoard(board({ ...DEFAULT_BOARD_SETTINGS, piBoardTool: 'true' }))).toBe(false);
  });
});
