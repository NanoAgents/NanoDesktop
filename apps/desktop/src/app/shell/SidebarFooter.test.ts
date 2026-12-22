import { describe, expect, it } from 'vitest';
import { createRawSnippet, getAllContexts } from 'svelte';
import { render } from 'svelte/server';
import { Tooltip } from 'bits-ui';
import SidebarFooter from './SidebarFooter.svelte';

function buttons(section?: string): string[] {
  const children = createRawSnippet(() => ({
    render: () => `<div>${render(SidebarFooter, { props: { section, onOpen: () => undefined }, context: getAllContexts() }).body}</div>`,
  }));
  return render(Tooltip.Provider, { props: { children } }).body.split('<button').slice(1);
}

describe('sidebar footer', () => {
  it('ends with the account and a named Settings icon', () => {
    const [account, settings, ...rest] = buttons();
    expect(rest).toEqual([]);
    expect(account).toContain('Nano account');
    expect(settings).toContain('aria-label="Settings"');
    expect(`${account}${settings}`).not.toContain('aria-current');
  });

  it('marks only the entry of the open settings section', () => {
    expect(buttons('nano').map((html) => html.includes('aria-current="page"'))).toEqual([true, false]);
    expect(buttons('general').map((html) => html.includes('aria-current="page"'))).toEqual([false, true]);
  });
});
