<script lang="ts">
  import { language, t } from '../../features/locale/language';
  import { Button } from '../../lib/ui';
  import {
    subscriptionCounters as api,
    type NanoBusinessScopeV1,
    type NanoCodexWindowReasonV1,
    type NanoCodexWindowV1,
    type NanoCounterViewV1,
  } from '../../host-api/subscriptionCounters';

  let { scope, item, busy, refresh }: {
    scope: NanoBusinessScopeV1;
    item: NanoCounterViewV1;
    busy: boolean;
    refresh: (change: (() => Promise<unknown>) | undefined) => Promise<void>;
  } = $props();

  const reasons: Record<NanoCodexWindowReasonV1, string> = {
    'no-running-codex': 'Open a Codex chat in this app, then read again.',
    'several-accounts': 'Codex chats open here use different Codex sign-ins. Keep chats of one sign-in open, then read again.',
    'not-subscription': 'Codex here is not signed in with a ChatGPT plan.',
    'no-window': 'Codex did not report a usage limit for this account.',
    'unsupported-version': 'This Codex version does not report the limit in a form this app supports.',
    'not-read': 'Codex could not read the limit right now.',
    changed: 'The Codex sign-in changed while reading. Read again.',
    outdated: 'Codex reported a limit period that has already ended. Read again later.',
  };

  const locale = $derived($language === 'ru' ? 'ru-RU' : 'en-US');
  const row = $derived(item.state);
  const last = $derived(row.snapshot);
  let reading = $state<NanoCodexWindowV1 | null>(null);
  let working = $state(false);
  let problem = $state<'read' | 'share' | null>(null);
  // A reading taken under another consent version is never offered for sharing.
  const shown = $derived(
    !row.enabled || (reading?.status === 'available' && reading.version !== row.version) ? null : reading,
  );
  const locked = $derived(busy || working);

  // Display only: the host's `observedAtUtc` text (the server's digits, UTC
  // written as `Z`) is sent back unchanged.
  const date = (value: string): string => new Date(value).toLocaleString(locale);
  const at = (value: string | null | undefined): number => (value ? Date.parse(value) : Number.NaN);
  // Local time, refreshed at the nearest pending reset while the card is
  // open so a passed reset is never shown as upcoming. Nothing is fetched.
  let now = $state(Date.now());
  // The server's clock, not the device's, decides whether the shared value
  // has reset: its last `serverUtc` plus local time elapsed since it arrived.
  const fetched = $derived({ server: Date.parse(row.serverUtc), local: Date.now() });
  const serverNow = $derived(
    Number.isFinite(fetched.server) ? fetched.server + Math.max(0, now - fetched.local) : now,
  );
  // After a reset the server reports the shared value as unavailable with the
  // passed reset time; either way the old percent is no longer shown.
  const renewed = $derived(at(last?.expiresAtUtc) <= serverNow);
  // The host checks the device clock and the server its own: whichever passes
  // the reset first ends the reading on screen.
  const expired = $derived(shown?.status === 'available' && at(shown.resetsAtUtc) <= Math.max(now, serverNow));
  $effect(() => {
    const offset = Number.isFinite(fetched.server) ? fetched.local - fetched.server : 0;
    const reset = shown?.status === 'available' ? at(shown.resetsAtUtc) : Number.NaN;
    const pending = [at(last?.expiresAtUtc) + offset, reset, reset + offset]
      .filter((value) => Number.isFinite(value) && value > now);
    if (pending.length === 0) return;
    // setTimeout accepts at most 2^31-1 ms; a longer wait simply re-arms.
    const wait = Math.max(0, Math.min(...pending) - Date.now());
    const timer = setTimeout(() => { now = Date.now(); }, Math.min(wait, 2_147_483_647));
    return () => clearTimeout(timer);
  });
  const percent = (value: number | null): string => value === null ? $t('Unavailable') : value.toLocaleString(locale);

  async function read(): Promise<void> {
    if (locked) return;
    working = true;
    problem = null;
    reading = null;
    try {
      reading = await api.readCodexWindow(scope);
      now = Date.now();
    } catch {
      problem = 'read';
    } finally {
      working = false;
    }
  }

  async function share(value: Extract<NanoCodexWindowV1, { status: 'available' }>): Promise<void> {
    if (locked) return;
    working = true;
    problem = null;
    // The reading id is single use: whatever the outcome, a new read is needed.
    reading = null;
    try {
      await api.shareCodexWindow({
        scope, version: value.version, readingId: value.readingId, usedPercent: value.usedPercent,
        resetsAtUtc: value.resetsAtUtc, observedAtUtc: value.observedAtUtc,
      });
    } catch {
      problem = 'share';
    } finally {
      working = false;
    }
    await refresh(undefined);
    now = Date.now();
  }

  async function consent(enabled: boolean): Promise<void> {
    if (locked) return;
    reading = null;
    problem = null;
    await refresh(() => api.consent({ scope, source: row.source, version: row.version, enabled }));
  }
</script>

<article aria-labelledby="codex-window-title">
  <header>
    <strong id="codex-window-title">{$t('Codex usage limit')}</strong>
    <Button disabled={locked || (!row.available && !row.enabled)} onclick={() => void consent(!row.enabled)}>
      {row.enabled ? $t('Withdraw consent and remove value') : $t('Allow manual sharing')}
    </Button>
  </header>
  <p>{$t('Shows how much of the current Codex usage limit your whole Codex account has used: every device and app signed in to it, not only this app. Codex is asked only when you press Read, through a Codex chat already open here.')}</p>
  <p>{$t('If you allow sharing, the company sees your employee number, this source and the connection date. A value is sent only when you press Share: the percent, when the limit renews and when it was read.')}</p>
  {#if row.enabled && row.sinceUtc}
    <small>{$t('Connected')} · {date(row.sinceUtc)}</small>
    {#if last && renewed && last.expiresAtUtc}
      <p>{$t('Last shared')} · {date(last.observedAtUtc)} ·
        {$t('Limit renewed {0}, no newer value shared', [date(last.expiresAtUtc)])}</p>
    {:else if last}
      <p>{$t('Last shared')} · {date(last.observedAtUtc)} ·
        {last.status === 'available' ? $t('Used {0}% of the account limit', [percent(last.used)]) : $t('Unavailable')}
      </p>
      {#if last.status === 'available'}
        <small>{$t('Left {0}%', [percent(last.remaining)])} ·
          {last.expiresAtUtc === null
            ? $t('Codex did not report when the limit renews')
            : $t('Limit renews {0}', [date(last.expiresAtUtc)])}
        </small>
      {/if}
    {/if}
    {#if row.available}
      <div class="actions">
        <Button disabled={locked} onclick={() => void read()}>{$t('Read from Codex')}</Button>
      </div>
      <div aria-live="polite">
        {#if shown?.status === 'available' && expired}
          <p class="value">{$t('Not available')} · {$t('This limit period has ended. Read again.')}</p>
        {:else if shown?.status === 'available'}
          <p class="value">{$t('Used {0}% of the account limit', [percent(shown.usedPercent)])} ·
            {$t('Left {0}%', [percent(shown.remainingPercent)])}</p>
          <small>{shown.resetsAtUtc ? $t('Limit renews {0}', [date(shown.resetsAtUtc)]) : $t('Codex did not report when the limit renews')}
            · {$t('Read at {0}', [date(shown.observedAtUtc)])}</small>
          <div class="actions">
            <Button disabled={locked} onclick={() => void share(shown)}>{$t('Share this value')}</Button>
          </div>
        {:else if shown?.status === 'unavailable'}
          <p class="value">{$t('Not available')} · {$t(reasons[shown.reason])}</p>
        {/if}
      </div>
    {:else}
      <p>{$t('The company has paused this source. You can still withdraw consent.')}</p>
    {/if}
  {/if}
  <!-- A lost consent or a paused source already explains itself above. -->
  {#if row.enabled && row.available && problem === 'read'}
    <p role="alert">{$t('Could not read. Check your Nano account and try again.')}</p>
  {:else if row.enabled && row.available && problem === 'share'}
    <p role="alert">{$t('Sending was not confirmed. Read the value again before sharing.')}</p>
  {/if}
</article>

<style>
  article { display: grid; gap: var(--piui-space-2); padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); }
  header { display: flex; align-items: center; justify-content: space-between; gap: var(--piui-space-2); flex-wrap: wrap; }
  .actions { display: flex; gap: var(--piui-space-2); flex-wrap: wrap; }
  p, small { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .value, [role="alert"] { color: var(--piui-text); }
</style>
