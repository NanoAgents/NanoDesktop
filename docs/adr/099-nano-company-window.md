# ADR-099 — Isolated company Nano web window

Status: accepted (native Rust host + contract v1), 2026-12-21.

## Context

Organizations running their own Nano server want employees to open the company
web portal from the standard Nano Desktop under **Settings → Company** without
installing a separate build, without trusting a user-entered URL inside the
main Rust process (`NanoHost`, OAuth PKCE, OS credential store, relay, remote
access, dictation or updater), and without exposing desktop IPC to the company
website.

## Decision

1. **Isolated host module outside `NanoHost`.** The native implementation lives
   in `apps/desktop/src-tauri/src/company.rs` with minimal registration in
   `apps/desktop/src-tauri/src/lib.rs`. Public `NanoHost`, `nano-cloud`,
   `SiteBrowser`, OAuth, keychain/Credential Manager, relay, remote access,
   dictation, updater and project profiles are untouched.
2. **Contract (`contracts/nano-company-v1.ts`).**
   - `NanoCompanyStatusV1 = { origin: string | null; open: boolean }`.
   - Commands admitted only from the local `main` window on an app origin
     (`navigation_guard`):
     - `nano_company_status_v1()`
     - `nano_company_save_v1({ origin, expected })` (`expected: string | null`, required)
     - `nano_company_open_v1({ expected })` (`expected: string`, required)
     - `nano_company_forget_v1({ expected })` (`expected: string`, required)
   - Arguments are top-level `invoke` fields (no `request` wrapper); unknown
     fields and an omitted `expected` key are rejected.
   - Errors serialize as exact kebab-case strings: `'invalid-address'`,
     `'unavailable'`, `'changed'`, `'close-first'`, `'storage'`, `'open-failed'`.
3. **Strict origin validation and non-synced local storage.**
   - Only explicit `https://` DNS origins are accepted (local DNS names and
     explicit ports `1..=65535` are allowed; no path beyond an optional single
     trailing `/`, no query, fragment, userinfo, IPv4/IPv6 literals, whitespace,
     control/invisible/bidi characters, WHATWG parser traps, `localhost`,
     internal Tauri/plugin hosts or `nanoagents.ru`).
   - Saved atomically to a local non-synced JSON file
     (`<app_local_data_dir>/nano-company-v1.json`, never in roaming app data or
     any project profile). Corrupt, oversized or symlinked files fail closed
     with `'storage'`.
4. **Concurrency, generation checks and `close-first`.**
   - Mutating commands serialize through a host async lock, re-verify the stored
     origin against `expected` (`'changed'` on mismatch), and track a monotonic
     generation counter across async window hardening so a stale action or
     racing shutdown never opens a different address.
   - Changing or forgetting the origin while `nano-company` is open is refused
     with `'close-first'`.
5. **Hardened `nano-company` window with disposable profiles.**
   - Manual open only; no auto-open.
   - Zero IPC: `nano-company` is never listed in `capabilities/*.json` and
     `navigation_guard::refuses_command_source` rejects every invoke.
   - All WebView permissions are denied before navigating to the company origin
     (WebView2 `PermissionRequested` -> `COREWEBVIEW2_PERMISSION_STATE_DENY` on
     Windows; WebKitGTK `permission-request` -> `deny` + media stream off on
     Linux). If hardening fails or times out, the window is destroyed and open
     fails closed (`'open-failed'`).
   - Navigation is restricted strictly to `about:blank` and `https` on the exact
     saved canonical origin (same host and port; no subdomains, no system
     browser launch, no fallback to `nanoagents.ru`). Popups (`on_new_window`),
     downloads (`on_download`) and drag-and-drop (Tauri native drop interceptor
     with zero event capability plus capture-phase DOM cancellation) are closed.
   - Every open creates a fresh `profile-<32hex>` directory directly inside the
     host-owned `<app_local_data_dir>/nano-company` root and never reuses it
     after close. On close, shutdown and startup, cleanup removes only owned
     plain directories inside the plain root, re-checking symlink/junction
     status on every retry and never trusting external paths or touching user
     data.
6. **Fail-closed access and platform isolation.**
   - Safe mode and remote access have no access, including reads (`'unavailable'`).
   - Platforms where Tauri/Wry does not isolate per-window `data_directory` and
     where this host has no permission-deny hook (including macOS WKWebView)
     fail closed with `'unavailable'`.

## Consequences

- Employees can sign in to a separate company Nano web portal inside Nano
  Desktop without affecting their personal Nano account or local agents.
- Native Desk (`CloudView`) and local `harness: "nano"` relay routing remain
  separate from this feature.
- External company IdPs hosted on a different origin than the saved portal
  origin will be blocked by exact-origin navigation by design.
- See [NANO_DESKTOP.md](../NANO_DESKTOP.md) and
  [nano-company-v1.ts](../../contracts/nano-company-v1.ts).
