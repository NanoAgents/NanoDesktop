import type { AssistantDestinationV1 } from '../../../../../contracts/nano-cloud-assistants-v1';
import type { CloudLocationContextV2, RequestFenceV1 } from '../../../../../contracts/work-location-v2';
import { cloudAssistantClient } from '../../host-api/nanoCloudAssistants';
import { nanoCloudError, NANO_CLOUD_ERROR_COPY } from '../../host-api/nanoCloudErrors';

type Current = () => RequestFenceV1 | undefined;

/** The same owner survives drawer dismissal, so reopening it cannot queue another launch. */
class AssistantActions {
  opening = $state<AssistantDestinationV1>();
  issue = $state<string>();
  private unavailable = $state.raw<readonly AssistantDestinationV1[]>([]);

  constructor(
    private readonly client: ReturnType<typeof cloudAssistantClient>,
    private readonly current: Current,
    private readonly onStale: () => void,
  ) {}

  available(destination: AssistantDestinationV1): boolean {
    return this.client.allows(destination) && !this.unavailable.includes(destination);
  }

  async open(destination: AssistantDestinationV1): Promise<void> {
    if (this.opening || !this.current() || !this.available(destination)) return;
    this.opening = destination;
    this.issue = undefined;
    try {
      await this.client.open(destination);
    } catch (error) {
      if (!this.current()) return;
      const { code } = nanoCloudError(error);
      if (['stale-fence', 'workspace-not-found', 'profile-unavailable', 'sign-in-required', 'device-revoked'].includes(code)) {
        this.onStale();
      } else if (code === 'not-found' || code === 'feature-unavailable') {
        this.unavailable = [...this.unavailable, destination];
        this.issue = destination === 'new'
          ? 'Assistant creation is unavailable in this workspace.'
          : 'Department assistants are unavailable in this workspace.';
      } else {
        this.issue = code === 'unsupported-server' ? 'Could not confirm the assistant page.' : NANO_CLOUD_ERROR_COPY[code];
      }
    } finally {
      this.opening = undefined;
    }
  }
}

export function cloudAssistantActions(context: CloudLocationContextV2, current: Current, onStale: () => void) {
  const client = cloudAssistantClient(context, current);
  return client.allows('new') || client.allows('department') ? new AssistantActions(client, current, onStale) : undefined;
}
