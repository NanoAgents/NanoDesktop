import { nanoCloudShellHost } from '../../host-api/nanoCloudStreamClient';
import { cloudCatalogClient } from '../../host-api/nanoCloudCatalog';
import { CloudConversations } from '../cloud/cloudConversations.svelte';
import { cloudAssistantActions } from '../cloud/cloudAssistants.svelte';
import { desktopCloudRich } from '../cloud-rich/desktopCloudRich';

/** Loaded only when the shell receives an offered cloud context, after first paint. */
export function desktopCloudConversations(onStale: () => void): CloudConversations {
  return new CloudConversations(nanoCloudShellHost, {
    onStale, rich: desktopCloudRich(), catalog: cloudCatalogClient, assistants: cloudAssistantActions,
  });
}
