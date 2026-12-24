import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { createRawSnippet, getAllContexts } from 'svelte';
import { Tooltip } from 'bits-ui';
import { setLanguage } from '../../features/locale/language';
import { createAppUpdateClient } from '../../host-api/appUpdateClient';
import type { LabUpdateScenario } from '../../host-api/lab/appUpdateFake';
import { labHost } from '../../host-api/lab/labTestKit';
import SidebarUpdateButton from './SidebarUpdateButton.svelte';
import { AppUpdates } from './appUpdates.svelte';

async function body(scenario: LabUpdateScenario | undefined): Promise<string> {
  const host = labHost('demo', scenario === undefined ? {} : { updates: scenario });
  const updates = new AppUpdates(createAppUpdateClient((command, args) => host.invoke(command, args), (channel, handler) => host.listen(channel, handler)));
  await updates.load();
  const children = createRawSnippet(() => ({
    render: () => `<div>${render(SidebarUpdateButton, { props: { updates }, context: getAllContexts() }).body}</div>`,
  }));
  const html = render(Tooltip.Provider, { props: { children } }).body;
  updates.dispose();
  return html;
}

afterEach(() => setLanguage('en'));

describe('sidebar update button', () => {
  it('appears only while a newer version is offered', async () => {
    expect(await body('available')).toContain('aria-label="Update to Nano Desktop 0.2.1"');
    for (const scenario of [undefined, 'current', 'failing'] as const) {
      expect(await body(scenario)).not.toContain('class="update');
    }
  });

  it('speaks the interface language', async () => {
    setLanguage('ru');
    expect(await body('available')).toContain('aria-label="Обновить приложение Нано до 0.2.1"');
  });
});
