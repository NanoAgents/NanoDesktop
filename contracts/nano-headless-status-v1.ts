import type { NanoRemoteWelcomeV1 } from './nano-remote-v1';

/**
 * Optional status-only profile on nano-remote.v1. The host advertises its
 * profile on the authenticated link upgrade and again on the approval frame.
 * A viewer must never treat this profile as a full desktop welcome.
 */
export const HEADLESS_PROFILE = 'headless-status-v1' as const;
/** Optional binding for a known profile selected by the parent page. Never a permission. */
export const VIEWER_PROFILE_VERSION = 1 as const;
export const DESKTOP_PROFILE = 'desktop-v1' as const;
export type ViewerProfile = typeof DESKTOP_PROFILE | typeof HEADLESS_PROFILE;
export const isViewerProfile = (value: unknown): value is ViewerProfile => value === HEADLESS_PROFILE || value === DESKTOP_PROFILE;
export const HEADLESS_STATUS_COMMAND = 'headless_status_v1' as const;
export const NO_DESKTOP_SHELL = { workspace: 0, composer: 0, settings: 0, history: 0, models: 0 } as const;

export interface NanoHeadlessStatusV1 {
  readonly protocol: 1;
  /** Open native single-agent transfer sessions, excluding Fusion pairs and web imports. */
  readonly openTransfers: number;
}

export function statusOnly(welcome: NanoRemoteWelcomeV1): boolean {
  return welcome.grant === 'once' && welcome.channels.length === 0
    && welcome.commands.length === 1 && welcome.commands[0] === HEADLESS_STATUS_COMMAND
    && (Object.keys(NO_DESKTOP_SHELL) as (keyof typeof NO_DESKTOP_SHELL)[]).every((key) => welcome.shell[key] === 0);
}

export function readStatus(value: unknown): NanoHeadlessStatusV1 | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { protocol, openTransfers } = value as Partial<NanoHeadlessStatusV1>;
  if (protocol !== 1 || typeof openTransfers !== 'number' || !Number.isSafeInteger(openTransfers) || openTransfers < 0) return undefined;
  return { protocol, openTransfers };
}
