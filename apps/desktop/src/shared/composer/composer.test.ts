// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { attachComposer } from './composer';

describe('attachComposer', () => {
  it('sends on a press of Enter, never on its auto-repeat', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    window.matchMedia = () => ({ matches: false }) as MediaQueryList;
    const input = document.createElement('textarea');
    document.body.append(input);
    const onSubmit = vi.fn();
    const handle = attachComposer(input, { contractVersion: 1, onSubmit });
    const press = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...init });
      input.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press({ repeat: true })).toBe(true);
    expect(press({ repeat: true, ctrlKey: true })).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    // A new line may repeat.
    expect(press({ repeat: true, shiftKey: true })).toBe(false);
    press({});
    expect(onSubmit).toHaveBeenCalledTimes(1);
    handle.dispose();
    vi.unstubAllGlobals();
  });
});
