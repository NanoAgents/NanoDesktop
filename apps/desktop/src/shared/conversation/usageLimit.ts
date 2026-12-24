import type { SessionSnapshot } from '../../host-api/workspaceClient';

/** How the harness bridges end the text of a usage limit whose reset they know. */
const RESET = / It resets at (\d{4}-\d\d-\d\dT[\d:.]+Z)\.$/;

type LimitBlock = Partial<Pick<SessionSnapshot['blocks'][number], 'kind' | 'label' | 'status' | 'text'>>;

export const isUsageLimit = (block: LimitBlock): boolean => block.kind === 'custom' && block.label === 'Usage limit';

/** When the usage limit that stopped this chat's last turn resets, if that is known. */
export function limitReset(snapshot: { session: { status: string }; blocks: readonly LimitBlock[] }): number | undefined {
  if (snapshot.session.status !== 'idle') return undefined;
  for (let index = snapshot.blocks.length - 1; index >= 0; index -= 1) {
    const block = snapshot.blocks[index];
    if (!block || block.kind === 'user') return undefined;
    if (!isUsageLimit(block) || block.status !== 'failed') continue;
    const time = Date.parse(RESET.exec(block.text ?? '')?.[1] ?? '');
    return Number.isNaN(time) ? undefined : time;
  }
  return undefined;
}

/** `15:00` today, `28 Dec, 15:00` on another day. */
export function resetTime(at: number, now: number, language: string): string {
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  return new Date(at).toLocaleString(language === 'ru' ? 'ru' : 'en-GB', {
    ...(today ? {} : { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit',
  });
}

export function limitText(text: string, language: string, translate: (key: string, values?: (string | number)[]) => string): string {
  const reset = RESET.exec(text);
  if (!reset) return translate(text);
  return `${translate(text.slice(0, reset.index))} ${translate('It resets at {0}.', [resetTime(Date.parse(reset[1] ?? ''), Date.now(), language)])}`;
}
