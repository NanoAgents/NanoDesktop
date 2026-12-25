import { describe, expect, it } from 'vitest';
import { poseAt } from './stagePainter';

describe('poses on the stage', () => {
  const frames = (mood: Parameters<typeof poseAt>[0], joy = false) => Array.from({ length: 240 }, (_, index) => poseAt(mood, 0.37, index * 42, joy));

  it('moves only who works or rejoices, so a resting stage needs no frames', () => {
    for (const mood of ['idle', 'asleep', 'happy'] as const) expect(new Set(frames(mood).map((pose) => JSON.stringify(pose))).size).toBe(1);
    expect(new Set(frames('busy').map((pose) => pose.turn)).size).toBeGreaterThan(3);
    expect(frames('busy').some((pose) => pose.shut)).toBe(true);
    expect(Math.max(...frames('happy', true).map((pose) => pose.lift))).toBeGreaterThan(Math.max(...frames('busy').map((pose) => pose.lift)));
  });

  it('keeps to the turns that are drawn', () => {
    for (const pose of frames('busy')) expect(pose.turn).toBeGreaterThanOrEqual(0);
    for (const pose of frames('busy')) expect(pose.turn).toBeLessThanOrEqual(8);
  });
});
