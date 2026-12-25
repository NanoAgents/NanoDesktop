/** Operator protocol 3: project board, team and the built-in guide. Protocols 1
 * and 2 remain accepted for their methods.
 */
import type { BoardCommandV1, BoardResultV1 } from './board-v1';
import type { TeammatesCommandV1, TeammatesResultV1 } from './teammates-v1';

export interface AgentApiMethodsV3 {
  help: () => Promise<{ guide: string }>;
  board: (params: BoardCommandV1) => Promise<BoardResultV1>;
  teammates: (params: TeammatesCommandV1) => Promise<TeammatesResultV1>;
}

export type AgentApiV3Request = { [M in keyof AgentApiMethodsV3]: {
  protocol: 3;
  method: M;
  params: Parameters<AgentApiMethodsV3[M]> extends []
    ? Record<string, never>
    : Parameters<AgentApiMethodsV3[M]>[0];
} }[keyof AgentApiMethodsV3];

export type AgentApiV3Response<T> =
  | { protocol: 3; ok: true; result: T }
  | { protocol: 3; ok: false; error: { code: string } };
