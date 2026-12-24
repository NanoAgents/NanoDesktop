import type { SwarmModelV1 } from '../../../../../contracts/swarm-v1';
import { harnessMeta } from '../harnessMeta';

export const modelName = (value: SwarmModelV1, fallback: string): string => `${harnessMeta(value.harness).label} · ${value.model?.name ?? fallback}`;
