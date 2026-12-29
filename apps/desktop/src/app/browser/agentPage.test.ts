import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The script the host runs in a site's isolated world for the agent's tools.
const source = readFileSync(fileURLToPath(new URL('../../../src-tauri/src/site_browser/agent/page.js', import.meta.url)), 'utf8');

type Reply = { ok: boolean; error?: string };

function field(attributes: Record<string, string>, value = '') {
  const own = new Map(Object.entries(attributes));
  return {
    tagName: 'INPUT', value, disabled: false, readOnly: false, isConnected: true,
    getAttribute: (name: string) => own.get(name) ?? null,
    setAttribute: (name: string, next: string) => { own.set(name, next); },
    hasAttribute: (name: string) => own.has(name),
    getClientRects: () => [{}],
    closest: () => null,
    dispatchEvent: () => true,
  };
}

function type(element: ReturnType<typeof field>, text: string): Reply {
  class Input { set value(next: string) { element.value = next; } get value() { return element.value; } }
  const scope = { nanoAgent: { nonce: 'n', refs: [element] } };
  const run = new Function('globalThis', 'getComputedStyle', 'HTMLInputElement', 'HTMLTextAreaElement', 'Event', 'request',
    `return (${source}(request));`);
  return JSON.parse(run(scope, () => ({}), Input, Input, class {}, { op: 'type', nonce: 'n', ref: 1, text }) as string) as Reply;
}

function run(scope: object, request: object, globals: Record<string, unknown> = {}): unknown {
  const script = new Function('globalThis', ...Object.keys(globals), 'request', `return (${source}(request));`);
  return JSON.parse(script(scope, ...Object.values(globals), request) as string);
}

// A column of buttons, 100px apart, in a 600px viewport scrolled to `scrollY`.
function labels(count: number, scrollY: number): string[] {
  const buttons = Array.from({ length: count }, (_, index) => ({
    tagName: 'BUTTON', innerText: `b${index}`,
    getAttribute: () => null, hasAttribute: () => false, querySelector: () => null, closest: () => null,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: index * 100 - scrollY, bottom: index * 100 - scrollY + 40, left: 0, right: 80 }),
  }));
  const document = {
    title: '', readyState: 'complete', body: { innerText: '' }, documentElement: { scrollHeight: count * 100 },
    querySelectorAll: (selector: string) => (selector === '*' ? [] : buttons),
  };
  const reply = run({}, { op: 'read', nonce: 'n' }, {
    document, location: { href: 'https://example.org/' }, getComputedStyle: () => ({}), scrollY, innerHeight: 600, innerWidth: 800,
  }) as { elements: { label: string }[] };
  return reply.elements.map((element) => element.label);
}

describe('agent page script', () => {
  it('keeps the page order when every element fits', () => {
    expect(labels(10, 500)).toEqual(Array.from({ length: 10 }, (_, index) => `b${index}`));
  });

  it('lists what is on screen first on a long page', () => {
    const listed = labels(400, 35_000);
    expect(listed).toHaveLength(300);
    expect(listed.slice(0, 7)).toEqual(['b350', 'b351', 'b352', 'b353', 'b354', 'b355', 'b0']);
    expect(listed).not.toContain('b399');
  });

  it('confirms the mask only in the document that was masked', () => {
    const scope = {};
    const globals = { document: { querySelectorAll: () => [] } };
    expect(run(scope, { op: 'unmask' }, globals)).toEqual({ ok: false, error: 'page-changed' });
    run(scope, { op: 'mask' }, globals);
    expect(run(scope, { op: 'unmask' }, globals)).toEqual({ ok: true });
  });

  it('fills an ordinary field', () => {
    const element = field({ type: 'text' });
    expect(type(element, 'Anna')).toEqual({ ok: true });
    expect(element.value).toBe('Anna');
  });

  it.each([
    [{ type: 'password' }],
    [{ type: 'text', autocomplete: 'one-time-code' }],
    [{ type: 'text', autocomplete: 'section-pay cc-number' }],
    [{ type: 'text', autocomplete: 'new-password' }],
    [{ type: 'text', 'data-nano-secret': '' }],
  ])('leaves a secret field to the person: %o', (attributes) => {
    const element = field(attributes);
    expect(type(element, 'value').ok).toBe(false);
    expect(element.value).toBe('');
  });

  it('refuses a card number in any field', () => {
    const element = field({ type: 'text' });
    expect(type(element, '4111 1111 1111 1111').ok).toBe(false);
    expect(element.value).toBe('');
  });

  it('refuses a ref of an earlier read', () => {
    const run = new Function('globalThis', 'request', `return (${source}(request));`);
    expect(JSON.parse(run({}, { op: 'click', nonce: 'old', ref: 1 }) as string)).toEqual({ ok: false, error: 'stale' });
  });
});
