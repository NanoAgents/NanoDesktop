import { BUSINESS_SECTION_GRANTS_V1, type BusinessSectionV1 } from '../../../../../contracts/nano-cloud-business-sections-v1';
import type { CloudLocationContextV2, RequestFenceV1 } from '../../../../../contracts/work-location-v2';
import { cloudShortcutClient, type CloudShortcut } from '../../host-api/nanoCloudAssistants';
import { nanoCloudError, NANO_CLOUD_ERROR_COPY } from '../../host-api/nanoCloudErrors';

const companySections = Object.keys(BUSINESS_SECTION_GRANTS_V1) as BusinessSectionV1[];
type Current = () => RequestFenceV1 | undefined;

/** The same owner survives drawer dismissal, so reopening it cannot queue another launch. */
class ShortcutActions {
  opening = $state<CloudShortcut>();
  issue = $state<string>();
  private unavailable = $state.raw<readonly CloudShortcut[]>([]);

  constructor(
    private readonly client: ReturnType<typeof cloudShortcutClient>,
    private readonly current: Current,
    private readonly onStale: () => void,
  ) {}

  get sections(): BusinessSectionV1[] {
    return companySections.filter((page) => this.available(page));
  }

  available(destination: CloudShortcut): boolean {
    return this.client.allows(destination) && !this.unavailable.includes(destination);
  }

  async open(destination: CloudShortcut): Promise<void> {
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
        if (destination === 'new') this.issue = 'Assistant creation is unavailable in this workspace.';
        else if (destination === 'department') this.issue = 'Department assistants are unavailable in this workspace.';
        else this.issue = 'This company section is unavailable. Check your access in the cloud.';
      } else if (code === 'unsupported-server') {
        this.issue = Object.hasOwn(BUSINESS_SECTION_GRANTS_V1, destination)
          ? 'Could not confirm the company section.' : 'Could not confirm the assistant page.';
      } else {
        this.issue = NANO_CLOUD_ERROR_COPY[code];
      }
    } finally {
      this.opening = undefined;
    }
  }
}

export function cloudShortcutActions(context: CloudLocationContextV2, current: Current, onStale: () => void) {
  const client = cloudShortcutClient(context, current);
  const actions = new ShortcutActions(client, current, onStale);
  return actions.available('new') || actions.available('department') || actions.sections.length ? actions : undefined;
}
