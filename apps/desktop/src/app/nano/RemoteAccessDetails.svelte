<script lang="ts">
  import { t } from '../../features/locale/language';
  import { Badge, Button, Dialog } from '../../lib/ui';
  import { WORK_STOP_COMMAND } from '../../../../../contracts/work-stop-v1';
  import { hostSupports, pipelineAccess, pipelineSectionAvailable, remoteChatOnly } from './remoteMode';

  let { open = $bindable(false) }: { open: boolean } = $props();
  // The shell lives for a single negotiated connection. A new welcome remounts it.
  const access = pipelineAccess();
</script>

{#snippet grant(label: string, available: boolean)}
  <div><dt>{label}</dt><dd><Badge tone={available ? 'success' : 'neutral'}>
    {$t(available ? 'Supported here' : 'Unavailable here')}
  </Badge></dd></div>
{/snippet}

<Dialog bind:open title={$t('Remote access details')} size="sm">
  <section>
    <h3>{$t('Pipeline access')}</h3>
    <dl>
      {@render grant($t('View saved pipelines'), access.read)}
      {@render grant($t('Start pipelines'), access.start)}
      {@render grant($t('Edit pipelines'), access.edit)}
    </dl>
    {#if access.start || access.edit}
      <p>{$t('Only supported agent pipelines in trusted projects. The computer checks each action.')}</p>
    {:else if remoteChatOnly()}
      <p>{$t('This computer shares chats. Update Nano Desktop on it to open pipelines and runs here.')}</p>
    {/if}
    <h3>{$t('On this device')}</h3>
    <ul>
      {#if hostSupports('workspace_history_v1', 'workspace_command_v15', 'workspace_composer_v19', 'harness_models_v19')}
        <li>{$t('Chat history, messages, model selection and approval requests.')}</li>
      {:else if hostSupports('workspace_history_v1')}
        <li>{$t('View chat history.')}</li>
      {/if}
      {#if hostSupports('workspace_command_v15', WORK_STOP_COMMAND) && typeof globalThis.crypto?.randomUUID === 'function'}
        <li>{$t('Stop the current chat turn.')}</li>
      {/if}
      {#if pipelineSectionAvailable('agents')}<li>{$t('View agent profiles.')}</li>{/if}
      {#if pipelineSectionAvailable('teams')}<li>{$t('View agent teams.')}</li>{/if}
      {#if pipelineSectionAvailable('runs')}<li>{$t('Run history, step results and progress.')}</li>{/if}
      {#if pipelineSectionAvailable('schedules')}<li>{$t('View scheduled automations.')}</li>{/if}
      {#if hostSupports('board_command_v1', 'teammates_command_v1')}<li>{$t('View project boards and teammates.')}</li>{/if}
    </ul>
    <h3>{$t('On the paired computer')}</h3>
    <ul>
      <li>{$t('Manage folders and worktrees, attach local files and review file changes.')}</li>
      <li>{$t('Manage providers, account keys, plugins and remote-access permissions in Settings.')}</li>
      <li>{$t('Start scripts, plugin steps and pipelines with elevated permissions on the computer.')}</li>
    </ul>
  </section>
  {#snippet footer()}<Button onclick={() => (open = false)}>{$t('Close')}</Button>{/snippet}
</Dialog>

<style>
  section { display: grid; gap: var(--piui-space-2); }
  h3 { margin: 0; font-size: var(--piui-text-lg); }
  dl, dd, p { margin: 0; }
  dl { display: grid; gap: var(--piui-space-2); }
  dl > div { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: var(--piui-space-1); }
  dt, dd { min-width: 0; }
  p { color: var(--piui-text-muted); line-height: var(--piui-leading-normal); margin-bottom: var(--piui-space-2); }
  ul { margin: 0 0 var(--piui-space-2); padding-inline-start: var(--piui-space-5); list-style: disc; }
  li { margin-block: var(--piui-space-1); color: var(--piui-text-muted); line-height: var(--piui-leading-normal); }
</style>
