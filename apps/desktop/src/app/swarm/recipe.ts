import type { HarnessKind } from '../../../../../contracts/workspace-v15';
import {
  MAX_SWARM_ATTEMPTS,
  MAX_SWARM_CONCURRENT,
  MAX_SWARM_SHARE,
  MAX_SWARM_TASKS,
  type SwarmAccessV2,
  type SwarmModelV2,
  type SwarmProblemCodeV2,
  type SwarmRecipeV2,
  type SwarmRowV2,
} from '../../../../../contracts/swarm-v2';
import { isBuiltinHarness, isAcpHarness } from '../../../../../contracts/harness-identity-v3';

export const SWARM_RECIPE_MEMORY_KEY = 'piui.swarm.recipe.v1';

const PREFERRED_ORDER: readonly HarnessKind[] = ['claude-code', 'codex', 'nano', 'pi'];

/** English locale keys of the host's problems. */
export const SWARM_PROBLEM_TEXT: Readonly<Record<SwarmProblemCodeV2, string>> = {
  'no-rows': 'Add a model',
  'no-share': 'All shares are zero',
  'no-tasks': 'Add tasks',
  'harness-unavailable': 'Not available',
  'needs-full-access': 'Needs full access',
  'codex-sandbox-unverified': 'Codex needs full access',
  'git-outdated': 'Git 2.38 or newer is needed',
  'command-needs-write': 'The check needs edit access',
  invalid: 'Invalid setting',
};

export const newRow = (harness: HarnessKind): SwarmRowV2 => ({ id: crypto.randomUUID(), harness, share: 0 });

export function accessFits(harness: HarnessKind, access: SwarmAccessV2): boolean {
  if (harness === 'claude-code' || harness === 'codex') return true;
  if (harness === 'nano' || harness === 'pi') return access !== 'write';
  return access === 'full';
}

export function defaultRecipe(available: readonly HarnessKind[], preferred: HarnessKind | ''): SwarmRecipeV2 {
  const harness =
    (preferred && available.includes(preferred) ? preferred : undefined) ??
    PREFERRED_ORDER.find((kind) => available.includes(kind)) ??
    available[0] ??
    'claude-code';
  return {
    lead: { harness },
    work: [{ ...newRow(harness), share: 100 }],
    strong: [],
    check: [],
    access: 'read',
    concurrent: 12,
    maxTasks: 50,
    attempts: 3,
    onLimit: 'others',
  };
}

/** Whether a level has several models, so one can take over from another. */
export const splitsWork = (recipe: SwarmRecipeV2): boolean => [recipe.work, recipe.strong, recipe.check].some((level) => level.length > 1);

/** Whether a setting behind "More settings" adds agents or steps to the run. */
export const hasExtras = (recipe: SwarmRecipeV2): boolean => recipe.strong.length > 0 || recipe.check.length > 0 || Boolean(recipe.checkCommand);

export const itemLines = (items: string): string[] => items.split('\n').map((line) => line.trim()).filter(Boolean);

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

function model(value: unknown): SwarmModelV2 | undefined {
  const source = record(value);
  if (!source) return undefined;
  const { harness, thinkingLevel, serviceTier } = source;
  if (typeof harness !== 'string' || !(isBuiltinHarness(harness) || isAcpHarness(harness))) return undefined;
  const chosen = source.model === undefined ? undefined : record(source.model);
  if (source.model !== undefined && (!chosen || typeof chosen.id !== 'string' || !chosen.id || typeof chosen.name !== 'string')) return undefined;
  if (thinkingLevel !== undefined && typeof thinkingLevel !== 'string') return undefined;
  if (serviceTier !== undefined && serviceTier !== 'fast') return undefined;
  return {
    harness,
    ...(chosen ? { model: source.model as NonNullable<SwarmModelV2['model']> } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(serviceTier === 'fast' ? { serviceTier } : {}),
  };
}

function rows(value: unknown, ids: Set<string>): SwarmRowV2[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: SwarmRowV2[] = [];
  for (const item of value) {
    const source = record(item);
    const base = model(item);
    if (!source || !base || typeof source.id !== 'string' || !source.id || ids.has(source.id) || !whole(source.share, 0, MAX_SWARM_SHARE)) return undefined;
    ids.add(source.id);
    result.push({ id: source.id, share: source.share, ...base });
  }
  return result;
}

/** The remembered recipe when its shape is exact and some worker can run; else undefined. */
export function restoreRecipe(raw: string | null, available: readonly HarnessKind[]): SwarmRecipeV2 | undefined {
  if (!raw) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  const source = record(value);
  if (!source) return undefined;
  const ids = new Set<string>();
  const work = rows(source.work, ids);
  const strong = rows(source.strong, ids);
  const check = rows(source.check, ids);
  const lead = source.lead === undefined ? undefined : model(source.lead);
  const { access, concurrent, maxTasks, attempts, onLimit, checkCommand } = source;
  if (!work || !strong || !check || (source.lead !== undefined && !lead)) return undefined;
  if (access !== 'read' && access !== 'write' && access !== 'full') return undefined;
  if (onLimit !== 'wait' && onLimit !== 'others') return undefined;
  if (!whole(concurrent, 1, MAX_SWARM_CONCURRENT) || !whole(maxTasks, 1, MAX_SWARM_TASKS) || !whole(attempts, 1, MAX_SWARM_ATTEMPTS)) return undefined;
  if (checkCommand !== undefined && typeof checkCommand !== 'string') return undefined;
  if (!work.some((row) => available.includes(row.harness))) return undefined;
  return {
    ...(lead ? { lead } : {}),
    work,
    strong,
    check,
    access,
    concurrent,
    maxTasks,
    attempts,
    onLimit,
    ...(checkCommand ? { checkCommand } : {}),
  };
}

export function rememberRecipe(recipe: SwarmRecipeV2, storage: Pick<Storage, 'setItem'> | undefined = undefined): void {
  try {
    (storage ?? localStorage).setItem(SWARM_RECIPE_MEMORY_KEY, JSON.stringify(recipe));
  } catch {
    // Remembering is a convenience only.
  }
}

/** A stable key, to drop answers about an older recipe. */
export const recipeKey = (recipe: SwarmRecipeV2): string => JSON.stringify(recipe);

/** A recipe with another access; a read recipe has no check command. */
export function withAccess(recipe: SwarmRecipeV2, access: SwarmAccessV2): SwarmRecipeV2 {
  const { checkCommand, ...rest } = recipe;
  return { ...rest, access, ...(access !== 'read' && checkCommand ? { checkCommand } : {}) };
}
