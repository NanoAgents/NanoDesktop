/** Operator access contract v1 (ADR-107): the Settings switch for the local
 * operator API (docs/AGENT_API.md). Off until a person turns it on; never in
 * safe mode; not offered to remote viewers. The host binds a loopback port and
 * writes port and capability to an owner-only connection file. The WebView
 * learns the file's path, never the capability.
 */

export interface OperatorAccessV1 {
  readonly protocol: 1;
  readonly enabled: boolean;
  /** Safe mode: shown, not changeable. */
  readonly readOnly: boolean;
  /** The host was started with `PIUI_AGENT_API_*`; the switch does not control it. */
  readonly external: boolean;
  /** Present while the switch's own listener runs. */
  readonly connectionFile?: string;
}

export type OperatorAccessErrorCode = 'read-only' | 'unavailable' | 'io';

export interface OperatorAccessHostCommandsV1 {
  operator_access_v1(request: Readonly<Record<string, never>>): Promise<OperatorAccessV1>;
  operator_access_set_v1(request: { readonly enabled: boolean }): Promise<OperatorAccessV1>;
}
