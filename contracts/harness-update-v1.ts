/**
 * Harness update protocol v1 (ADR-105): the harness picker's Update button.
 *
 * One command, `harness_update_v1`. `check` lists the installed harnesses that
 * have a newer release the host can install over them. `update` installs it.
 * The WebView sends only a harness name: package, program and arguments are
 * fixed in the host, which refuses both commands in safe mode.
 */
import type { HarnessKind } from './workspace-v15';

export const HARNESS_UPDATE_PROTOCOL = 1 as const;

export interface HarnessUpdateV1 {
  harness: HarnessKind;
  installed: string;
  latest: string;
}

export type HarnessUpdateCommandV1 = { type: 'check' } | { type: 'update'; harness: HarnessKind };

export type HarnessUpdateResultV1 =
  | { protocol: 1; type: 'checked'; updates: HarnessUpdateV1[] }
  | { protocol: 1; type: 'updated'; harness: HarnessKind };

export type HarnessUpdateErrorCodeV1 = 'SAFE_MODE' | 'NOT_SUPPORTED' | 'NPM_MISSING' | 'BUSY' | 'FAILED';

export interface HarnessUpdateErrorV1 {
  code: HarnessUpdateErrorCodeV1;
  message: string;
  recoverable: boolean;
}
