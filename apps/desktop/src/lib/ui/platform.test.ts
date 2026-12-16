import { describe, expect, it, vi } from 'vitest';
import { isLinux } from './platform';

describe('isLinux', () => {
  it('matches Linux platform strings', () => {
    expect(isLinux('Linux x86_64')).toBe(true);
    expect(isLinux('Linux aarch64')).toBe(true);
  });

  it('leaves other and missing platforms alone', () => {
    expect(isLinux('MacIntel')).toBe(false);
    expect(isLinux('Win32')).toBe(false);
    expect(isLinux('')).toBe(false);
    vi.stubGlobal('navigator', undefined);
    try {
      expect(isLinux()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
