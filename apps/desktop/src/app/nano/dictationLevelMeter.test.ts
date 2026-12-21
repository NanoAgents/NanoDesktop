import { describe, expect, it, vi } from 'vitest';
import { createLevelMeter } from './dictationLevelMeter';

/** A Web Audio context that is as running or as suspended as the test says, and whose analyser reads a constant. */
function contextOf(state: 'running' | 'suspended', sample: number) {
  const calls = { resumed: 0, closed: 0, connected: [] as unknown[] };
  class FakeContext {
    state: string = state;
    destination = { destination: true };
    createMediaStreamSource() {
      return { connect: (node: unknown) => calls.connected.push(node), disconnect: () => undefined };
    }
    createAnalyser() {
      return { fftSize: 0, getFloatTimeDomainData: (target: Float32Array) => target.fill(sample) };
    }
    async resume() {
      calls.resumed += 1;
    }
    async close() {
      calls.closed += 1;
    }
  }
  return { calls, scope: { AudioContext: FakeContext } };
}

describe('the level meter', () => {
  it('reads the loudness of the stream while the audio context runs', () => {
    const { scope } = contextOf('running', 0.25);
    const meter = createLevelMeter({} as MediaStream, scope);
    expect(meter?.read()).toBeCloseTo(0.25, 6);
  });

  it('reads nothing, not silence, while the audio context is suspended, and asks it to run', () => {
    const { scope, calls } = contextOf('suspended', 0);
    const meter = createLevelMeter({} as MediaStream, scope);
    const before = calls.resumed;
    expect(meter?.read()).toBeUndefined();
    expect(calls.resumed).toBe(before + 1);
  });

  it('is not connected to the output, and closes its context', () => {
    const { scope, calls } = contextOf('running', 0.1);
    const meter = createLevelMeter({} as MediaStream, scope);
    // Only the analyser is connected: nothing is played.
    expect(calls.connected).toHaveLength(1);
    expect(calls.connected[0]).not.toMatchObject({ destination: true });
    meter?.close();
    expect(calls.closed).toBe(1);
  });

  it('is absent where there is no Web Audio or it refuses', () => {
    expect(createLevelMeter({} as MediaStream, {})).toBeUndefined();
    const refusing = vi.fn(() => {
      throw new Error('not allowed');
    });
    expect(createLevelMeter({} as MediaStream, { AudioContext: refusing })).toBeUndefined();
  });
});
