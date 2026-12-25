import type { SwarmModelV2 } from '../../../../../contracts/swarm-v2';
import { harnessMeta } from '../harnessMeta';

export const modelName = (value: SwarmModelV2, fallback: string): string => `${harnessMeta(value.harness).label} · ${value.model?.name ?? fallback}`;
