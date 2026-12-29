import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import ContextRing from './ContextRing.svelte';

const html = (context: { used: number; size: number } | undefined) => render(ContextRing, { props: { context } }).body;

describe('context ring', () => {
  it('renders nothing without data from the harness', () => {
    expect(html(undefined)).not.toContain('context-ring');
  });

  it('names the fill and shows the percent only when it is high', () => {
    expect(html({ used: 42_000, size: 200_000 })).toContain('Context: 42K of 200K, 21%');
    expect(html({ used: 42_000, size: 200_000 })).not.toContain('context-ring--high');
    expect(html({ used: 172_000, size: 200_000 })).toContain('context-ring--high');
    expect(html({ used: 250_000, size: 200_000 })).toContain('100%');
  });
});
