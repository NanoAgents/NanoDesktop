import type { HarnessKind } from '../../../../../contracts/workspace-v15';
import type { MenuEntry } from '../../lib/ui';
import type { FusionHarnessOption } from '../fusion/FusionRolePicker.svelte';

/** Every harness of the catalog; the unavailable ones say why. */
export function harnessEntries(
  harnesses: readonly FusionHarnessOption[],
  translate: (key: string) => string,
  choose: (harness: HarnessKind) => void,
): MenuEntry[] {
  return harnesses.map((item) => ({
    label: item.available ? item.name : `${item.name} — ${translate(item.reason ?? 'Not available')}`,
    disabled: !item.available,
    onSelect: () => choose(item.kind),
  }));
}
