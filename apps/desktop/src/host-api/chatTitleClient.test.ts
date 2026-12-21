import { describe, expect, it } from 'vitest';
import { NANO_CHAT_TITLE_COMMAND, createChatTitleClient, decodeChatTitle } from './chatTitleClient';

describe('chat title client', () => {
  it('sends the replies as one request and returns the title', async () => {
    const calls: [string, Record<string, unknown> | undefined][] = [];
    const client = createChatTitleClient(async <T,>(command: string, args?: Record<string, unknown>) => {
      calls.push([command, args]);
      return { title: '  Вход по ссылке ' } as T;
    });
    const request = { messages: [{ role: 'user', text: 'hello' }], currentTitle: 'Old' } as const;
    await expect(client.suggest(request)).resolves.toEqual({ title: 'Вход по ссылке' });
    expect(calls).toEqual([[NANO_CHAT_TITLE_COMMAND, { request }]]);
    expect(NANO_CHAT_TITLE_COMMAND).toBe('nano_chat_title_v1');
  });

  it('maps a refusal to a typed error and rejects an answer that is not a title', async () => {
    const refused = createChatTitleClient(async () => {
      throw { code: 'credits-exhausted' };
    });
    await expect(refused.suggest({ messages: [] })).rejects.toMatchObject({ code: 'credits-exhausted' });
    const odd = createChatTitleClient(async <T,>() => ({ title: 5 }) as T);
    await expect(odd.suggest({ messages: [] })).rejects.toMatchObject({ code: 'unknown' });
  });

  it('accepts one clean line of at most 80 characters', () => {
    expect(decodeChatTitle({ title: 'Fix login' })).toEqual({ title: 'Fix login' });
    expect(decodeChatTitle({ title: 'я'.repeat(80) })?.title).toHaveLength(80);
    for (const bad of [undefined, null, [], 'x', {}, { title: '' }, { title: '   ' }, { title: 'a\nb' }, { title: 'я'.repeat(81) }, { title: 3 }]) {
      expect(decodeChatTitle(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
});
