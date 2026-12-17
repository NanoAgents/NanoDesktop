<script lang="ts">
  import { onMount } from 'svelte';
  import Server from '@lucide/svelte/icons/server';
  import { readStatus, type NanoHeadlessStatusV1 } from '../../../../contracts/nano-headless-status-v1';
  import type { GateLanguage } from './launch';

  interface Props {
    name: string;
    language: GateLanguage;
    read: () => Promise<unknown>;
  }
  const { name, language, read }: Props = $props();
  const copy = {
    en: {
      title: 'Server status',
      count: 'Open transfer sessions',
      note: 'Read only. Counts ordinary transferred sessions, excluding team sessions and web copies. This connection cannot run or transfer tasks.',
      reload: 'Refresh status',
      loading: 'Checking…',
      failed: 'The server could not confirm its status.',
    },
    ru: {
      title: 'Состояние сервера',
      count: 'Открытые сеансы передачи',
      note: 'Только просмотр обычных сеансов передачи. Командные сеансы и веб-копии не учитываются. Через это подключение нельзя запускать и передавать задачи.',
      reload: 'Обновить состояние',
      loading: 'Проверяем…',
      failed: 'Сервер не подтвердил состояние.',
    },
  };
  const words = $derived(copy[language]);
  let status = $state<NanoHeadlessStatusV1>();
  let loading = $state(false);
  let disposed = false;

  async function refresh(): Promise<void> {
    if (loading || disposed) return;
    loading = true;
    status = undefined;
    try {
      const value = readStatus(await read());
      if (!disposed) status = value;
    } catch {
      // Never display a stale count or the untrusted response.
    } finally {
      if (!disposed) loading = false;
    }
  }

  onMount(() => {
    void refresh();
    return () => { disposed = true; };
  });
</script>

<main class="gate">
  <div class="gate__card">
    <div class="gate__state">
      <div class="gate__icon" aria-hidden="true"><Server size={24} /></div>
      <h1 class="gate__title">{words.title}</h1>
      <p class="gate__device"><bdi>{name}</bdi></p>
    </div>
    <div class="gate__state" role="status" aria-busy={loading}>
      {#if status}
        <p class="gate__detail">{words.count}</p>
        <strong class="count">{status.openTransfers}</strong>
      {:else}
        <p class="gate__detail">{loading ? words.loading : words.failed}</p>
      {/if}
    </div>
    <p class="gate__note">{words.note}</p>
    <button type="button" class="gate__button" disabled={loading} onclick={() => void refresh()}>{words.reload}</button>
  </div>
</main>

<style>
  .count { font-size: var(--piui-text-3xl); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .gate__device bdi { min-width: 0; overflow-wrap: anywhere; }
</style>
