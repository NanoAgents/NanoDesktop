<script lang="ts">
  import Eye from '@lucide/svelte/icons/eye';
  import PencilLine from '@lucide/svelte/icons/pencil-line';
  import ShieldAlert from '@lucide/svelte/icons/shield-alert';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import type { AgentProfile } from '../../host-api/orchestrationClient';
  import { t } from '../../features/locale/language';
  import { ACCESS_LABEL } from './stepAccess';

  /** What a step may do with the project's files. */
  interface Props {
    mode: AgentProfile['permissionMode'];
    /** Only the icon is drawn; the words stay for screen readers and the tooltip. */
    iconOnly?: boolean;
  }
  let { mode, iconOnly = false }: Props = $props();
  const ICON = { 'read-only': Eye, 'workspace-write': PencilLine, 'full-access': ShieldAlert, native: SlidersHorizontal } as const;
  const Icon = $derived(ICON[mode]);
  const label = $derived($t(ACCESS_LABEL[mode]));
</script>

<span class="access" class:access--wide={mode === 'full-access'} title={iconOnly ? label : undefined}>
  <Icon size={11} aria-hidden="true" />
  <span class:visually-hidden={iconOnly}>{label}</span>
</span>

<style>
  .access { display: inline-flex; flex: none; align-items: center; gap: 4px; }
  .access--wide { color: var(--piui-warning); }
</style>
