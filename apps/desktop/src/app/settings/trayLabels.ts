import type { BackgroundClient, TrayLabelsV1 } from '../../host-api/backgroundClient';

/** `$t` from the locale catalog. */
export type Translate = (value: string, parameters?: readonly unknown[]) => string;

/** Tray menu copy in the current interface language (English source keys). */
export function trayLabels(t: Translate): TrayLabelsV1 {
  return {
    open: t('Open Nano Desktop'),
    pause: t('Pause all automations'),
    resume: t('Resume automations'),
    quit: t('Quit Nano Desktop'),
    tooltip: t('Nano Desktop'),
    pausedTooltip: t('Nano Desktop (automations paused)'),
  };
}

/**
 * Sends the tray menu copy to the host. The tray is native, so its labels
 * cannot come from the WebView's catalog otherwise; failures are harmless
 * (the host keeps English labels). The host client is not part of first paint.
 */
export function syncTrayLabels(t: Translate, client: BackgroundClient | undefined = undefined): void {
  const labels = trayLabels(t);
  const sent = client ? client.trayLabels(labels) : import('../../host-api/backgroundClient').then(({ backgroundHost }) => backgroundHost.trayLabels(labels));
  void sent.catch(() => {
    // An older host or an unavailable tray keeps its English menu.
  });
}
