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

describe('agent page script', () => {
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
