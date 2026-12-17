<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleHelp from '@lucide/svelte/icons/circle-help';
  import Cloud from '@lucide/svelte/icons/cloud';
  import Monitor from '@lucide/svelte/icons/monitor';
  import MonitorSmartphone from '@lucide/svelte/icons/monitor-smartphone';
  import type { WorkStatusV1 } from '../../../../../contracts/work-status-v1';
  import { useTranslation } from '../../features/locale/context';
  import { workDependency, workHosts, workStates } from './workStatus';

  let { status }: { status: WorkStatusV1 } = $props();
  const t = useTranslation();
  const icons = { local: Monitor, paired: MonitorSmartphone, managed: Cloud, unknown: CircleHelp };
  const Icon = $derived(icons[status.host]);
  const host = $derived($t(workHosts[status.host]));
  const state = $derived($t(workStates[status.state]));
</script>

<details data-nano-work-status={status.host}>
  <summary aria-label={$t('Where the agent runs') + ' · ' + host + ' · ' + state}>
    <Icon size={14} aria-hidden="true" />
    <span class="label" aria-live="polite">{host} · {state}</span>
    <span class="arrow"><ChevronDown size={14} aria-hidden="true" /></span>
  </summary>
  <div class="detail">
    <strong>{host}{#if status.deviceName} · <bdi>{status.deviceName}</bdi>{/if} · {state}</strong>
    <span>{$t(workDependency(status))}</span>
  </div>
</details>

<style>
  [data-nano-work-status] {
    display: block;
    box-sizing: border-box;
    flex: none;
    max-width: 100%;
    min-width: 0;
    color: var(--piui-text-muted);
    font: var(--piui-text-sm)/var(--piui-leading-normal) var(--piui-font-ui);
  }
  [data-nano-work-status] summary {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    width: fit-content;
    max-width: 100%;
    min-height: var(--piui-control-md);
    box-sizing: border-box;
    padding-inline: var(--piui-space-3);
    list-style: none;
    border-radius: var(--piui-radius-sm);
    cursor: pointer;
  }
  [data-nano-work-status] summary::-webkit-details-marker { display: none; }
  [data-nano-work-status] summary:hover { background: var(--piui-hover); color: var(--piui-text); }
  [data-nano-work-status] summary:focus-visible { outline: 2px solid var(--piui-focus); outline-offset: -2px; }
  [data-nano-work-status] .label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  [data-nano-work-status] .arrow { display: inline-flex; flex: none; }
  [data-nano-work-status][open] .arrow { transform: rotate(180deg); }
  [data-nano-work-status] .detail {
    display: grid;
    gap: var(--piui-space-1);
    padding: var(--piui-space-1) var(--piui-space-3) var(--piui-space-2);
    overflow-wrap: anywhere;
  }
  [data-nano-work-status] strong { color: var(--piui-text); font-weight: var(--piui-weight-medium); }
  @media (pointer: coarse) {
    [data-nano-work-status] summary { min-height: 36px; padding-block: var(--piui-space-2); }
  }
</style>
