import type { OperatorAccessV1 } from '../../../../../contracts/operator-access-v1';
import type { LabHandlers } from './labHandlers';
import { decodeArgument } from './labSchema';
import { operatorAccessSchema, operatorAccessSetSchema } from './labSchemas';
import type { LabState } from './labState';

function snapshot(state: LabState): OperatorAccessV1 {
  const enabled = state.operatorAccess === true && !state.safeMode;
  return {
    protocol: 1,
    enabled,
    readOnly: state.safeMode,
    external: false,
    ...(enabled ? { connectionFile: '/lab/operator-api/connection.json' } : {}),
  };
}

/** Operator access (ADR-107): the Settings switch with no port or file behind it. */
export function operatorAccessHandlers(state: LabState): LabHandlers {
  return {
    operator_access_v1: (args) => {
      decodeArgument<Record<string, never>>(args, 'request', operatorAccessSchema);
      return snapshot(state);
    },
    operator_access_set_v1: (args) => {
      const { enabled } = decodeArgument<{ enabled: boolean }>(args, 'request', operatorAccessSetSchema);
      if (state.safeMode) throw { code: 'read-only' };
      state.operatorAccess = enabled;
      return snapshot(state);
    },
  };
}
