/**
 * Which bot a model is. The list with the reasons is docs/SWARM_BOTS_RU.md;
 * modelLooks.test.ts holds the two together.
 *
 * A row: the word of a model's name, then its shapes. The first shape is the
 * model's own; the next ones are for a second version of it in the same swarm.
 * The first row whose word is in the name wins, so a maker comes after its models.
 */
const FAMILIES: readonly (readonly [word: string, ...shapes: string[]])[] = [
  // Anthropic
  ['opus', 'witch-hat', 'flask', 'crystal'],
  ['sonnet', 'book', 'scroll', 'heart'],
  ['haiku', 'blossom', 'leaf', 'flower'],
  ['fable', 'fox', 'owl', 'frog'],
  // OpenAI
  ['sol', 'sun', 'burst', 'cookie'],
  ['terra', 'sprout', 'mountain', 'clover'],
  ['luna', 'moon', 'cloud', 'owl'],
  ['astra', 'star', 'sparkle', 'rocket'],
  ['oss', 'gear', 'octagon'],
  ['codex', 'scroll', 'book'],
  // Google
  ['orchestrator', 'note', 'bell'],
  ['neon', 'lightbulb', 'tv'],
  ['argon', 'flask', 'capsule'],
  ['helium', 'balloon', 'ufo'],
  ['hydrogen', 'drop', 'cloud'],
  ['carbon', 'gem', 'diamond'],
  ['gemma', 'crystal', 'gem'],
  // The rest, by the model or its maker
  ['deepseek', 'whale', 'fish', 'octopus'],
  ['nemotron', 'robot', 'tv', 'gear'],
  ['qwen', 'bear', 'bunny', 'frog'],
  ['glm', 'brain', 'hexagon', 'pentagon'],
  ['kimi', 'planet', 'ufo', 'moon'],
  ['minimax', 'controller', 'pie'],
  ['grok', 'rocket', 'ufo', 'bolt'],
  ['llama', 'llama', 'bull'],
  ['mistral', 'cat', 'loaf'],
  ['ministral', 'cat', 'loaf'],
  ['codestral', 'cat', 'loaf'],
  ['devstral', 'cat', 'loaf'],
  ['magistral', 'cat', 'loaf'],
  ['mimo', 'onigiri', 'loaf'],
  ['hy', 'bean', 'slime'],
  ['hunyuan', 'bean', 'slime'],
  ['ember', 'flame'],
  ['glimmer', 'sparkle'],
  ['muse', 'palette', 'paint-brush', 'note'],
  ['inkling', 'octopus', 'drop'],
  ['ling', 'bell'],
  ['step', 'stairs'],
  ['fugu', 'fish'],
  ['seed', 'acorn', 'egg'],
  ['nova', 'burst', 'sparkle'],
  ['ergo', 'lightbulb'],
  ['beam', 'camera'],
  ['arrow', 'arrow'],
  ['command', 'shield'],
  ['sonar', 'magnifier'],
  ['ernie', 'bear'],
  ['hermes', 'bird'],
  ['falcon', 'bird'],
  ['granite', 'mountain'],
  ['solar', 'sun'],
  ['mercury', 'drop'],
  ['aion', 'planet'],
  ['pickle', 'cactus'],
  ['flint', 'mountain'],
  // Names any maker uses, and the makers whose models have names of their own
  ['claude', 'cloud', 'cookie'],
  ['gemini', 'bolt', 'sparkle'],
  ['gpt', 'chat', 'mug', 'toast'],
  ['o', 'circle'],
  ['auto', 'gear'],
  ['smart', 'brain'],
  ['fast', 'bolt'],
  ['free', 'bird'],
];

/** The default model of a harness has no name: the harness gives the shape. */
const HARNESSES: Readonly<Record<string, string>> = {
  'claude-code': 'cloud',
  codex: 'scroll',
  pi: 'pie',
  hermes: 'bird',
  'prime-agent': 'hexagon',
  nano: 'robot',
  'acp:opencode': 'square',
  'acp:antigravity': 'ufo',
  'acp:gemini-cli': 'sparkle',
  'acp:qwen-code': 'bear',
  'acp:goose': 'bird',
};

/** For models nobody knows here: plain figures, one always the same for a name. */
const PLAIN = [
  'square', 'circle', 'triangle', 'hexagon', 'squircle', 'diamond', 'plus', 'cookie', 'capsule', 'pentagon', 'brick', 'heart', 'octagon', 'toast',
  'slime', 'egg', 'house', 'tv', 'mug', 'mushroom', 'cactus', 'ghost', 'bunny', 'frog', 'shield', 'flower', 'barbell', 'watering-can', 'owl', 'bull',
];

function hash(text: string): number {
  let value = 2_166_136_261;
  for (const character of text) value = Math.imul(value ^ character.charCodeAt(0), 16_777_619) >>> 0;
  return value;
}

/** Shapes for a model, the best first; the list never ends before the plain ones do. */
export function shapesFor(harness: string, modelName: string | undefined): readonly string[] {
  const name = (modelName ?? '').toLowerCase();
  const words = name.split(/[^\p{L}]+/u);
  const own = modelName === undefined ? HARNESSES[harness] : undefined;
  const family = own ? [own] : (FAMILIES.find(([word]) => words.includes(word))?.slice(1) ?? []);
  const from = hash(name || harness) % PLAIN.length;
  return [...family, ...PLAIN.slice(from), ...PLAIN.slice(0, from)];
}
