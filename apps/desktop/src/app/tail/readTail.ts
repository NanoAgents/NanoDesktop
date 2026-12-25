/** What the person said should happen after the work. Names are their own words; nothing is guessed. */
export interface TailIntent {
  check?: { command?: string };
  review?: { names: string[]; count: number };
  commit?: true;
  pr?: true;
  deploy?: string;
}

type Kind = 'check' | 'review' | 'commit' | 'pr' | 'deploy';

// JavaScript's \b and \w know only Latin letters.
const L = '(?<![\\p{L}\\p{N}_])';
const R = '(?![\\p{L}\\p{N}_])';
const word = (source: string): RegExp => new RegExp(`${L}(?:${source})${R}`, 'iu');

const MODEL = 'sol|сол|соль|terra|терра|luna|луна|astra|астра|opus|опус\\p{L}{0,3}|sonnet|сонет\\p{L}{0,3}|соннет\\p{L}{0,3}|fable|фейбл|haiku|хайку|gemini|гемини|neon|неон|codex|кодекс\\p{L}{0,3}|claude|клод\\p{L}{0,3}|gpt|pi|nano|нано';
const NAMES: readonly (readonly [string, string])[] = [
  ['sol', 'sol|сол|соль'], ['terra', 'terra|терра'], ['luna', 'luna|луна'], ['astra', 'astra|астра'],
  ['opus', 'opus|опус\\p{L}{0,3}'], ['sonnet', 'sonnet|сонн?ет\\p{L}{0,3}'], ['fable', 'fable|фейбл'], ['haiku', 'haiku|хайку'],
  ['gemini', 'gemini|гемини'], ['neon', 'neon|неон'],
];
/** Said only when no model is named: "gpt 6.1 sol" is sol. */
const FAMILIES: readonly (readonly [string, string])[] = [
  ['codex', 'codex|кодекс\\p{L}{0,3}'], ['claude', 'claude|клод\\p{L}{0,3}'], ['gpt', 'gpt'],
];

const STEP: Readonly<Record<Kind, RegExp>> = {
  check: word('(?:прогон|запуст|погон)\\p{L}*\\s+(?:все\\s+)?(?:авто)?тест\\p{L}*|тесты\\s+(?:прогон|запуст)\\p{L}*|run\\s+(?:all\\s+)?(?:the\\s+)?tests?'),
  review: word('(?:на\\s+)?(?:код[- ]?)?ревью|(?:за|от)?ревью(?:в)?(?:ь|ить|ят|ит|ьте|им)|ревьюв?ер\\p{L}*|code\\s+review|review|reviewers?'),
  commit: word('(?:за)?ком+ит(?:ь|ь?те|им|ить)?|commit'),
  pr: word('пр|pr|пулл?[- ]?реквест\\p{L}{0,2}|pull\\s+request'),
  deploy: word('выкат(?:и|и?те|им|ить|ывай|ывайте|ывать|ываем|ка)|задепло(?:й|йте|ить|им)|деплой|релизни|deploy|ship\\s+it'),
};
const THEN = word('потом|затем|после\\s+(?:этого|чего)|после|далее|дальше|в\\s+конце|под\\s+конец|по\\s+итогу|и\\s+сразу|сразу|когда\\s+(?:закончишь|сделаешь|доделаешь)|then|after(?:wards|\\s+that)?|finally|once\\s+done');
const NO = word('не|без|пока\\s+не|никак\\p{L}*|don[\'’]?t|do\\s+not|without|no');
/** Told, not asked: a report, a plan or somebody else's action. */
const TOLD = word('ты|уже|если|что\\s+(?:по|там|с)|посмотри|глянь|найди|прочитай|изучи|тот|этот|этом|последн\\p{L}*|открыт\\p{L}*|прошл\\p{L}*|моего|моем|already|if|look\\s+at');
const COUNT: Readonly<Record<string, number>> = {
  два: 2, две: 2, двух: 2, двумя: 2, двое: 2, оба: 2, пару: 2, two: 2,
  три: 3, трех: 3, трёх: 3, тремя: 3, трое: 3, three: 3, четыре: 4, четырех: 4, четырёх: 4, четырьмя: 4, four: 4,
};
const COUNTED = new RegExp(`(?<![\\p{L}\\p{N}.,])([1-9]|${Object.keys(COUNT).join('|')})(?:-?(?:х|мя|ёх|ех))?(?:\\s+(?:независим\\p{L}*|отдельн\\p{L}*|разн\\p{L}*|independent|readonly|read-only)){0,2}\\s+(?:агент\\p{L}*|[сc][уаu][бb][- ]?агент\\p{L}*|ревьюв?ер\\p{L}*|модел\\p{L}*|agents?|sub-?agents?|reviewers?|${MODEL})${R}`, 'giu');

/** Longer texts are briefs and pasted logs: their words about reviews are not an order to the application. */
const MAX_TEXT = 4000;

/** A command named outright: "run pnpm test". */
const COMMAND = /(?<![\p{L}\p{N}_])(?:run|check\s+with|прогон\p{L}*|запуст\p{L}*|проверь\s+через)\s+[`"]?((?:pnpm|npm|yarn|bun|cargo|dotnet|go|make|pytest|python\s+-m)(?:\s+(?!and\b|then\b)[\w./:@=-]+)*)/iu;

const KINDS: readonly Kind[] = ['check', 'review', 'commit', 'pr', 'deploy'];

function names(clause: string): string[] {
  const said = (list: typeof NAMES): string[] => list
    .map(([name, source]) => ({ name, at: clause.search(word(source)) }))
    .filter((item) => item.at >= 0).sort((a, b) => a.at - b.at).map((item) => item.name);
  const models = said(NAMES);
  const families = said(FAMILIES);
  if (models.length === 0) return families.slice(0, 1);
  // "opus and codex" are two reviewers; "opus and codex sol" too, but then codex only tells whose sol it is.
  const apart = families.filter((name) => new RegExp(`(?:^|\\s)(?:и|and|,|\\+)\\s*${name}${R}(?!\\s*(?:gpt|${MODEL}|[\\d.]+))|${L}${name}\\s+(?:и|and|\\+)\\s`, 'iu').test(clause));
  return [...models, ...apart];
}

function count(clause: string): number {
  let total = 0;
  for (const match of clause.matchAll(COUNTED)) {
    const said = match[1]!.toLowerCase();
    total += COUNT[said] ?? Number(said);
  }
  return total || 1;
}

interface Clause { text: string; question: boolean }

/** "6.1" is a version, not two sentences. */
function clauses(text: string): Clause[] {
  const found: Clause[] = [];
  const pattern = /(?:[^.!?;,\n]|[.,](?=\p{N}))+[.!?;,\n]*/gu;
  for (const match of text.matchAll(pattern)) {
    const question = /\?/u.test(match[0]);
    const joined = match[0].replace(/[.!?;,\n]+$/u, '');
    // "сделай фильтр и потом PR" holds the work and its end.
    for (const part of joined.split(/\s+(?=(?:(?:и|а|and)\s+)?(?:потом|затем|then|после\s+этого)(?!\p{L}))/iu)) {
      if (part.trim() !== '') found.push({ text: part.trim(), question });
    }
  }
  return found;
}

const words = (text: string): number => text.split(/\s+/u).filter((item) => /\p{L}{2}/u.test(item)).length;

/**
 * Reads the tail out of a message, by local rules only. A tail follows work: a message that is
 * nothing but "commit it" is the work itself, and so is anything said before a step word without an order.
 */
export function readTail(text: string): TailIntent | undefined {
  if (text.length > MAX_TEXT || text.includes('```')) return undefined;
  const intent: TailIntent = {};
  let work = false;
  let chained = false;
  for (const { text: clause, question } of clauses(text)) {
    const command = COMMAND.exec(clause);
    const kinds = KINDS.filter((kind) => STEP[kind].test(clause) || (kind === 'check' && command !== null));
    const ordered = THEN.test(clause);
    const refused = question || NO.test(clause) || TOLD.test(clause);
    if (kinds.length === 0 || refused) {
      if (words(clause) >= 2) { work = true; chained = false; }
      continue;
    }
    // The clause itself may hold the work: "сделай фильтр и закоммить".
    const first = Math.min(...kinds.map((kind) => clause.search(STEP[kind])).filter((at) => at >= 0), command?.index ?? Infinity);
    const lead = clause.slice(0, first);
    const joined = /(?:^|\s)(?:и|and)\s+(?:\p{L}+\s+)?$/iu.test(lead);
    const own = !ordered && joined && words(lead) >= 3;
    const staffed = kinds.includes('review') && work && (clause.search(COUNTED) >= 0 || names(clause).length > 0);
    if (!((work && (ordered || chained || staffed)) || own)) { work = work || words(clause) >= 2; continue; }
    work = true;
    chained = true;
    for (const kind of kinds) {
      if (kind === 'check') intent.check ??= command ? { command: command[1]!.trim() } : {};
      else if (kind === 'review') intent.review ??= { names: names(clause), count: Math.max(count(clause), names(clause).length) };
      else if (kind === 'deploy') intent.deploy ??= clause.slice(clause.search(STEP.deploy)).trim();
      else intent[kind] = true;
    }
  }
  return Object.keys(intent).length > 0 ? intent : undefined;
}
