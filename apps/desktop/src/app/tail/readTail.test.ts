import { describe, expect, it } from 'vitest';
import { readTail } from './readTail';

describe('readTail', () => {
  it.each([
    ['Давай реализуй, а потом ревью сделай с помощью codex gpt 6.1 sol max readonly 4 агентов, и потом коммит и пр', { review: { names: ['sol'], count: 4 }, commit: true, pr: true }],
    ['сделай фильтр, потом два Sol на ревью, потом PR', { review: { names: ['sol'], count: 2 }, pr: true }],
    ['Проверь логи и исправь. потом сделай ревью двумя sol 6.1 max readonly и выкати на прод', { review: { names: ['sol'], count: 2 }, deploy: 'выкати на прод' }],
    ['Реализуй это. потом поставь 4 ревьювера gpt 6.1 sol max readonly, и сделай коммит', { review: { names: ['sol'], count: 4 }, commit: true }],
    ['Сделай фичу и потом 2 агента sol 6.1 и 1 opus 5.5 ревьювят', { review: { names: ['sol', 'opus'], count: 3 } }],
    ['Add a filter, then review with opus and codex', { review: { names: ['opus', 'codex'], count: 2 } }],
    ['Add a filter, then run pnpm test and open a PR', { check: { command: 'pnpm test' }, pr: true }],
    ['Почини импорт, потом прогони тесты и закоммить', { check: {}, commit: true }],
    ['Fix the parser, then run the tests and open a PR', { check: {}, pr: true }],
    ['Add a filter, then review by codex', { review: { names: ['codex'], count: 1 } }],
  ])('reads %s', (text, intent) => expect(readTail(text)).toEqual(intent));

  it.each([
    'закоммить',
    'выкатывай на прод',
    'Да, делай PR 2',
    'ты выкатил на прод?',
    'сделай ревью этого pr',
    'посмотри последний коммит и скажи, что там',
    'Сделай фильтр, но не коммить',
    'Исправь баг, потом расскажи, что было. Без ревью',
    'Почему ревью так долго идёт?',
    'Explain how code review works here',
    `Сделай по плану, потом ревью и PR. ${'Подробности. '.repeat(400)}`,
  ])('leaves alone: %s', (text) => expect(readTail(text)).toBeUndefined());
});
