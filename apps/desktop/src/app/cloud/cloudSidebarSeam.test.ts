import { describe, expect, it } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import CloudSidebar from './CloudSidebar.svelte';
import type { CloudConversations } from './cloudConversations.svelte';

// Navigation seam of the conversations section: `active` (default true) and the
// workbench's `destinations`, rendered right after New conversation. Without
// them the section renders what it rendered before the seam.

type Route = { readonly name: 'home' } | { readonly name: 'conversation'; readonly sessionId: string };

/** The members of the owner the section reads while it is rendered. */
function owner(route: Route): CloudConversations {
  const conversations = [
    { id: 'c-1', title: 'First', lastActiveAtUtc: null },
    { id: 'c-2', title: 'Second', lastActiveAtUtc: null },
  ];
  return {
    route,
    conversations,
    bound: true,
    listLoaded: true,
    listLoading: false,
    listError: undefined,
    rich: undefined,
    activity: () => undefined,
    open: () => undefined,
    refreshList: () => undefined,
  } as unknown as CloudConversations;
}

const MARK = 'data-test-destinations';
const destinations = createRawSnippet(() => ({ render: () => `<div ${MARK}="1">Pipelines</div>` }));

function body(props: Record<string, unknown>): string {
  return render(CloudSidebar, { props: { onNavigate: () => undefined, ...props } as never }).body;
}

const currentCount = (html: string): number => html.split('aria-current="page"').length - 1;

describe('CloudSidebar workbench seam', () => {
  it('defaults to active and renders no destinations when neither is given', () => {
    for (const route of [{ name: 'home' } as const, { name: 'conversation', sessionId: 'c-2' } as const]) {
      const cloud = owner(route);
      expect(body({ cloud })).toBe(body({ cloud, active: true }));
      expect(body({ cloud })).not.toContain(MARK);
    }
  });

  it('marks New conversation or the open conversation as the current page while active', () => {
    const home = body({ cloud: owner({ name: 'home' }) });
    expect(currentCount(home)).toBe(1);
    expect(home).not.toContain('chat--current');

    const open = body({ cloud: owner({ name: 'conversation', sessionId: 'c-2' }) });
    expect(currentCount(open)).toBe(1);
    expect(open.match(/chat--current/g)).toHaveLength(1);
    const items = open.split('<li').slice(1);
    expect(items.find((item) => item.includes('Second'))).toContain('aria-current="page"');
    expect(items.find((item) => item.includes('First'))).not.toContain('aria-current');
  });

  it('names no current page while another workbench view is shown', () => {
    for (const route of [{ name: 'home' } as const, { name: 'conversation', sessionId: 'c-1' } as const]) {
      const html = body({ cloud: owner(route), active: false });
      expect(currentCount(html)).toBe(0);
      expect(html).not.toContain('chat--current');
    }
  });

  it('renders the destinations between New conversation and the conversation list', () => {
    const html = body({ cloud: owner({ name: 'home' }), destinations });
    const newConversation = html.indexOf('New conversation');
    const marked = html.indexOf(MARK);
    const heading = html.indexOf('id="cloud-conversations-title"');
    expect(newConversation).toBeGreaterThan(-1);
    expect(marked).toBeGreaterThan(newConversation);
    expect(heading).toBeGreaterThan(marked);
    expect(html.split(MARK).length - 1).toBe(1);
  });

  it('renders the destinations while the owner is still loading', () => {
    const html = body({ cloud: undefined, destinations, active: false });
    expect(html).toContain(MARK);
    expect(currentCount(html)).toBe(0);
  });

  it('tells Create assistant apart from New conversation only where creating one is offered', async () => {
    const offered = (available: readonly string[]) => ({
      ...owner({ name: 'home' }),
      shortcuts: { available: (page: string) => available.includes(page), sections: [], opening: undefined, issue: undefined, open: () => undefined },
    }) as unknown as CloudConversations;
    const html = body({ cloud: offered(['new']) });
    const create = html.indexOf('Create assistant');
    const note = html.indexOf('id="cloud-assistant-scope"');
    expect(create).toBeGreaterThan(html.indexOf('New conversation'));
    expect(note).toBeGreaterThan(create);
    expect(html).toContain('Own role and access');
    expect(html).toContain('aria-describedby="cloud-assistant-scope"');
    // A note is not an action: the section offers no control it did not offer before.
    expect(html.split('<button').length - body({ cloud: owner({ name: 'home' }) }).split('<button').length).toBe(1);
    expect(html.slice(note).split('</small>')[0]).not.toContain('<button');
    for (const cloud of [owner({ name: 'home' }), offered(['department'])]) {
      const without = body({ cloud });
      expect(without).not.toContain('Own role and access');
      expect(without).not.toContain('cloud-assistant-scope');
    }
    const { lookupRussian } = await import('../../features/locale/ruCatalog');
    expect(lookupRussian('Own role and access')).toBe('Своя роль и доступы');
    expect(lookupRussian('A new conversation talks to the selected assistant. For a different role and access, create an assistant; your conversations are not published.'))
      .toContain('не публикуется');
  });
});
