/**
 * The host writes fixed English sentences into comments and move reasons
 * (board/ops.rs, board/cycle.rs). They are matched whole against these
 * templates to be shown in the language of the interface; everything else is
 * somebody's own text and stays as written.
 */
import { STATUS_LABEL } from './boardModel';

type Translate = (key: string, values?: readonly (string | number)[]) => string;

/** A blank line and the text of a run or a review follow the sentence. */
const WITH_TEXT: readonly string[] = [
  '{0} finished. Result:',
  '{0} asked for changes:',
  'The review asked for changes. Fix what concerns this card and give the whole result again:',
];
const WHOLE: readonly string[] = [
  '{0} finished without a text result.',
  '{0} failed: {1}',
  'Could not start {0}: {1}',
  'Waiting for the director to review worker results.',
  'The review did not accept the results. Decide what to do next.',
  'Worker results changed after the review. Check them and close this card.',
  'The director’s first run did not succeed, so there is no automatic review. Check the worker results and close this card.',
  'The director’s review could not start. Check the worker results yourself.',
  'All automation child cards are ready.',
  'Automation root is blocked: {0}.',
  'Automation blocked: child card #{0} failed. See card #{1} for details.',
  'Automation blocked: child card #{0} was cancelled. See card #{1} for details.',
  'Automation blocked: child card #{0} needs attention. See card #{1} for details.',
  'Automation root card #{0} failed. See this card for the failure detail.',
  'Automation root card #{0} was cancelled. Start a new run after checking its child cards.',
  'Automation root card #{0} was cancelled. Review its child cards before closing it.',
  'Automation summary: {0}. Results stay on each child card.',
  'Automation summary: no child cards.',
  'Completed with automation parent card #{0}.',
];
/** Parts of a longer sentence, joined with `; ` or `, `. */
const PARTS: readonly string[] = [
  'child card #{0} failed',
  'child card #{0} was cancelled',
  'child card #{0} has an active claim',
  'child card #{0} has a waiting start',
  'child card #{0} has no successful run',
  'child card #{0} has open blockers',
  'child card #{0} is {1}',
  'this card still has open blockers',
  'not all child cards are ready',
  '#{0} {1}',
  'step "{0}" failed ({1}): {2}',
  'step "{0}" failed ({1})',
  'director review returned no valid verdict',
  'director review returned no verdict',
];

const TRUNCATED = '(Result truncated; open the run for the rest.)';
export const HOST_COPY: readonly string[] = [...WITH_TEXT, ...WHOLE, ...PARTS, TRUNCATED];

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const pattern = (template: string): RegExp => new RegExp(`^${template.split(/\{\d\}/u).map(escaped).join('([\\s\\S]+?)')}$`, 'u');
const compiled = new Map<string, RegExp>();

function matched(templates: readonly string[], text: string): { template: string; values: string[] } | undefined {
  for (const template of templates) {
    let expression = compiled.get(template);
    if (!expression) compiled.set(template, (expression = pattern(template)));
    const found = expression.exec(text);
    if (found) return { template, values: found.slice(1) };
  }
  return undefined;
}

function sentence(text: string, t: Translate): string {
  const found = matched(WHOLE, text);
  if (!found) return text;
  const name = (value: string): string => (Object.hasOwn(STATUS_LABEL, value) ? t(STATUS_LABEL[value as keyof typeof STATUS_LABEL]) : value);
  const values = found.values.map((value) => value.split(/(; |, (?=#))/u).map((part) => {
    const inner = matched(PARTS, part);
    return inner ? t(inner.template, inner.values.map(name)) : name(part);
  }).join(''));
  return t(found.template, values);
}

/** Cards of older versions carry a host note in place of a description. */
export const ownDescription = (description: string): string => (description === 'Scheduled automation root. Child cards hold delegated results.' ? '' : description);

/** A comment of the host: its own words translated, the text of the run untouched. */
export function hostText(body: string, t: Translate): string {
  const end = body.indexOf('\n\n');
  const heading = end < 0 ? undefined : matched(WITH_TEXT, body.slice(0, end));
  if (!heading) return sentence(body, t);
  const rest = body.slice(end + 2);
  const text = rest.endsWith(TRUNCATED) ? rest.slice(0, -TRUNCATED.length) + t(TRUNCATED) : rest;
  return `**${t(heading.template, heading.values)}**\n\n${text}`;
}
