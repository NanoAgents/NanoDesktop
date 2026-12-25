import { hostInvoke } from './transport';
import type { OperatorAccessErrorCode, OperatorAccessV1 } from '../../../../contracts/operator-access-v1';

export type * from '../../../../contracts/operator-access-v1';

export interface OperatorAccessClient {
  state(): Promise<OperatorAccessV1>;
  set(enabled: boolean): Promise<OperatorAccessV1>;
}

const ERROR_COPY: Readonly<Record<OperatorAccessErrorCode | 'unknown', string>> = {
  'read-only': 'Safe mode keeps this setting read-only.',
  unavailable: 'This app was started with its own agent access.',
  io: 'The setting could not be saved. Nothing was changed.',
  unknown: 'The setting could not be changed. Nothing was changed.',
};

/** Known codes only; host details never reach the UI. */
export function operatorAccessError(cause: unknown): string {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
  return Object.hasOwn(ERROR_COPY, code) ? ERROR_COPY[code as OperatorAccessErrorCode] : ERROR_COPY.unknown;
}

/** The text the person hands to their agent. It names the file, never the token. */
export function operatorInstructions(connectionFile: string): string {
  return `You may control Nano Desktop through its local operator API.
Connection file (JSON with "port" and "token"): ${connectionFile}
Call it like this and start with the method "help"; never print the token.

import json, socket, sys
c = json.load(open(${JSON.stringify(connectionFile)}))
s = socket.create_connection(("127.0.0.1", c["port"]))
request = {"protocol": 3, "method": sys.argv[1], "params": json.loads(sys.argv[2] if len(sys.argv) > 2 else "{}")}
s.sendall((c["token"] + "\\n" + json.dumps(request) + "\\n").encode())
print(s.makefile(encoding="utf-8").readline())
`;
}

function stateOf(value: unknown): OperatorAccessV1 {
  const record = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const flags = ['enabled', 'readOnly', 'external'] as const;
  if (record.protocol !== 1 || flags.some((flag) => typeof record[flag] !== 'boolean')) throw { code: 'io' };
  return {
    protocol: 1,
    enabled: record.enabled as boolean,
    readOnly: record.readOnly as boolean,
    external: record.external as boolean,
    ...(typeof record.connectionFile === 'string' ? { connectionFile: record.connectionFile } : {}),
  };
}

export const operatorAccessHost: OperatorAccessClient = {
  state: async () => stateOf(await hostInvoke<unknown>('operator_access_v1', { request: {} })),
  set: async (enabled) => stateOf(await hostInvoke<unknown>('operator_access_set_v1', { request: { enabled } })),
};
