import type { DesktopTimelineBlock } from '../../../../../contracts/runtime-protocol';
import { toolKind } from '../chat/transcript/toolKinds';

/** The last turn edited files and answered: there is something to check. */
export function changedFiles(blocks: readonly DesktopTimelineBlock[]): boolean {
  let answered = false;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    if (block.kind === 'user') return false;
    if (block.kind === 'assistant' && block.text?.trim()) answered ||= block.status === 'complete';
    else if (answered && block.kind === 'tool' && block.status === 'complete' && toolKind(block) === 'edit') return true;
  }
  return false;
}
