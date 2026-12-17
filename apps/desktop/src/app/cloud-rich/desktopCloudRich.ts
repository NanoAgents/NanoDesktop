/**
 * The desktop's rich-family bootstrap for `CloudConversations`
 * (`app/cloud/cloudRich.svelte.ts`): each owner's port over the host commands
 * of `contracts/nano-cloud-rich-v1.ts`, the temporary queue in the WebView's
 * location storage (session ids only) and the clipboard for Copy.
 *
 * Nothing here touches storage, the clipboard or the host when it is
 * called: a WebView whose storage is denied still gets its cloud
 * conversations (the queue then lives in memory for the run).
 *
 * Only the native shell imports this module; the shared models and
 * components receive the result as an option, so a browser host passes its
 * own port factory and queue instead.
 */
import { nanoCloudRichHost, type NanoCloudRichClient } from '../../host-api/nanoCloudRichClient';
import type { CloudRichOptions } from '../cloud/cloudRich.svelte';
import { createDesktopRichPort, storageTemporaryQueue } from './desktopRichPort';

export function desktopCloudRich(client: NanoCloudRichClient = nanoCloudRichHost): CloudRichOptions {
  return {
    port: (owner) => createDesktopRichPort(client, owner),
    temporaryQueue: storageTemporaryQueue(),
    copyText: (text) => navigator.clipboard.writeText(text),
  };
}
