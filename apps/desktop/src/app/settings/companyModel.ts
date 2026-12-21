import type { BusinessSectionV1 } from '../../../../../contracts/nano-cloud-business-sections-v1';
import type { NanoAccountStateV1, NanoAccountWorkspaceV1, NanoWorkspaceRoleV1 } from '../../../../../contracts/nano-account-v1';
import type { CloudLocationContextV2 } from '../../../../../contracts/work-location-v2';
import { hasCloudFamily } from '../../shared/location/cloudFamilies';

export type CompanyToolKey = 'workText' | 'counters' | 'practice';
export type CompanyToolAvailability = 'loading' | 'available' | 'unavailable';

/** Cloud company section labels shared with CloudSidebar and ru/cloudCatalog.ts. */
export const COMPANY_CLOUD_SECTIONS: Readonly<Record<BusinessSectionV1, string>> = {
  knowledge: 'Case search',
  forms: 'Department forms',
  people: 'Company employees',
  usage: 'Usage and costs',
  devices: 'Company devices',
  audit: 'Company audit log',
};

/** English source labels for workspace membership roles. */
export const WORKSPACE_ROLE_COPY: Readonly<Record<NanoWorkspaceRoleV1, string>> = {
  owner: 'Owner',
  admin: 'Administrator',
  member: 'Member',
};

export type CompanyViewKind =
  | 'blocked-remote'
  | 'blocked-safe-mode'
  | 'loading'
  | 'signed-out'
  | 'signing-in'
  | 'blocked-expired'
  | 'blocked-unsupported'
  | 'blocked-offline'
  | 'checking'
  | 'company-active'
  | 'local-blocked'
  | 'workspace-unselected'
  | 'no-company-access'
  | 'no-organization';

export interface CompanyViewInput {
  readonly remoteMode: boolean;
  readonly safeMode: boolean;
  readonly accountState: NanoAccountStateV1 | undefined;
  readonly workspaces: readonly NanoAccountWorkspaceV1[];
  readonly currentWorkspace: NanoAccountWorkspaceV1 | undefined;
  readonly hasCloudBusiness: boolean;
  readonly hasLocalBusiness: boolean;
  readonly localBusinessBlocked: boolean;
  readonly checking: boolean;
}

/** True when the offered cloud context declares a company business family. */
export function hasCloudBusinessFamily(context: CloudLocationContextV2 | undefined): boolean {
  return hasCloudFamily(context, { id: 'business', version: 1 })
    || hasCloudFamily(context, { id: 'business', version: 2 });
}

/**
 * Classifies Settings → Company into one explicit UI state.
 * Never infers an organization from display names; relies only on account
 * custody, server-declared cloud families and verified local business probes.
 */
export function resolveCompanyView(input: CompanyViewInput): CompanyViewKind {
  if (input.remoteMode) return 'blocked-remote';
  if (input.safeMode) return 'blocked-safe-mode';
  switch (input.accountState) {
    case undefined:
      return 'loading';
    case 'signed-out':
      return 'signed-out';
    case 'signing-in':
      return 'signing-in';
    case 'expired':
      return 'blocked-expired';
    case 'unsupported':
      return 'blocked-unsupported';
    case 'offline':
      return 'blocked-offline';
    case 'signed-in': {
      if (input.workspaces.length === 0) return 'no-organization';
      if (input.currentWorkspace === undefined) return input.checking ? 'checking' : 'workspace-unselected';
      if (input.hasCloudBusiness || input.hasLocalBusiness) return 'company-active';
      if (input.checking) return 'checking';
      if (input.localBusinessBlocked) return 'local-blocked';
      return 'no-company-access';
    }
    default: {
      const exhaustive: never = input.accountState;
      return exhaustive;
    }
  }
}
