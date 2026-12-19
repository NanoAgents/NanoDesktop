import { nanoCloudShellHost } from '../../host-api/nanoCloudStreamClient';
import { cloudCatalogClient } from '../../host-api/nanoCloudCatalog';
import { nanoCloudGraphsHost } from '../../host-api/nanoCloudGraphsClient';
import { CloudConversations } from '../cloud/cloudConversations.svelte';
import { cloudShortcutActions } from '../cloud/cloudAssistants.svelte';
import { desktopCloudRich } from '../cloud-rich/desktopCloudRich';

/** Loaded only when the shell receives an offered cloud context, after first paint. */
export function desktopCloudConversations(onStale: () => void): CloudConversations {
  return new CloudConversations(nanoCloudShellHost, {
    onStale, rich: desktopCloudRich(), catalog: cloudCatalogClient, shortcuts: cloudShortcutActions,
    // Cloud pipelines (graphs@1): only an owner whose server context declares the family gets them, and only
    // after its own capabilities read; an older server declares nothing and gets no request. The host admits
    // every call against the same location, and a remote bundle refuses it before the host.
    graphs: nanoCloudGraphsHost,
  });
}
