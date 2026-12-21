/**
 * Nano company server window v1 (ADR-099): connecting a separate company Nano
 * web portal in an isolated WebView window (`nano-company`) without changing
 * the public Nano issuer, OAuth, OS credential store, relay, remote access,
 * dictation, updater or project profiles.
 *
 * - Only the local `main` window on an app origin may call these commands
 *   (`navigation_guard`). Safe mode, remote browsers and platforms without
 *   isolated per-window WebView profiles fail closed with `'unavailable'`.
 * - Arguments are passed directly at the top level of `invoke(command, args)`
 *   with no `request` wrapper. `expected` is required on every mutating call
 *   (`null` must be passed explicitly to `nano_company_save_v1` when no origin
 *   is currently saved).
 * - Origins must be explicit `https://` DNS origins (local DNS names and
 *   explicit ports are allowed; no path beyond an optional single trailing `/`,
 *   no query, fragment, userinfo, IP literals, whitespace, invisible/control
 *   characters, internal hosts or `nanoagents.ru`).
 * - Failures reject with one of the exact serialized strings in
 *   {@link NanoCompanyErrorV1}.
 */

export const NANO_COMPANY_STATUS_COMMAND = 'nano_company_status_v1' as const;
export const NANO_COMPANY_SAVE_COMMAND = 'nano_company_save_v1' as const;
export const NANO_COMPANY_OPEN_COMMAND = 'nano_company_open_v1' as const;
export const NANO_COMPANY_FORGET_COMMAND = 'nano_company_forget_v1' as const;

export interface NanoCompanyStatusV1 {
  origin: string | null;
  open: boolean;
}

/** Top-level `invoke('nano_company_save_v1', args)` payload. `expected` is required. */
export interface NanoCompanySaveArgsV1 {
  origin: string;
  expected: string | null;
}

/** Top-level `invoke('nano_company_open_v1', args)` payload. */
export interface NanoCompanyOpenArgsV1 {
  expected: string;
}

/** Top-level `invoke('nano_company_forget_v1', args)` payload. */
export interface NanoCompanyForgetArgsV1 {
  expected: string;
}

export type NanoCompanyErrorV1 =
  | 'invalid-address'
  | 'unavailable'
  | 'changed'
  | 'close-first'
  | 'storage'
  | 'open-failed';
