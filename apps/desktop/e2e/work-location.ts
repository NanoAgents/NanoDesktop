import type { Page } from '@playwright/test';

/** The rail's switch between this computer and Nano Cloud: a single icon whose menu has readable names. */
export function workLocation(page: Page) {
  const trigger = page.getByRole('button', { name: /^Work location: / });
  const menu = page.getByRole('menu', { name: 'Work location', exact: true });
  const local = menu.getByRole('menuitemradio', { name: 'This computer', exact: true });
  const cloud = menu.getByRole('menuitemradio', { name: 'Nano Cloud', exact: true });
  return {
    trigger, menu, local, cloud,
    async choose(name: 'This computer' | 'Nano Cloud'): Promise<void> {
      await trigger.click();
      await menu.getByRole('menuitemradio', { name, exact: true }).click();
    },
  };
}
