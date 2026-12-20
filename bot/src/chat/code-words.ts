// docs/chat-style.md "Reason codes in a line": the reason codes the skills and the processes return (`container_full`,
// `no_item`, `next_to_liquid` ...) are the code's and the log's words. A line a player reads says them in words:
// Chat.say passes every line (a `!say` text excepted) through `codeWords`, so a code a command forgot to word never
// reaches the game chat, the panel or Discord raw. Track RF55 (Realm check 51): `put: no 1 dirt went into the chest at
// 20208 95 -463: container_full`. The words are short (they stand inside a line, often in brackets); a command that
// knows more says more itself (tasks/process/result.ts reasonWords: a job's whole why). A guard test
// (test/unit/rf55.test.ts) fails on a `reason: '<code>'` or a member of an exported `...Reason` union in bot/src with no
// words here, and on a key that is an item name.

/** Each reason code in a few words, to stand where the code stood. */
export const CODE_WORDS: Readonly<Record<string, string>> = {
  // containers and items
  container_full: 'it is full',
  inventory_full: 'my inventory is full',
  no_item: 'none carried',
  empty_source: 'that slot was empty',
  bad_destination: 'that slot holds something else',
  bad_slot: 'no such hotbar slot',
  move_failed: 'the item move failed',
  request_failed: 'the server refused the item move',
  no_window: 'no window was open',
  not_open: 'the window was closed',
  open_failed: 'it did not open',
  no_contents: 'its contents were not read',
  no_inventory_window: 'my inventory did not open',
  no_containers: 'containers are not ready',
  // blocks, digging and placing
  no_block: 'nothing there',
  unknown_block: 'a block I do not know',
  not_instant: 'it does not break at once',
  not_natural: 'it is no natural terrain',
  no_tool: 'no tool for it',
  no_pickaxe: 'no pickaxe for it',
  no_silk_touch: 'no Silk Touch pickaxe',
  ender_chest_kept: 'my ender chest stays (only Silk Touch picks it up)',
  no_digger: 'digging is not ready',
  no_hotbar: 'no hotbar',
  no_placer: 'placing is not ready',
  no_face: 'no face to place it against',
  no_headroom: 'no head room',
  in_body: 'a body stands there',
  no_scaffold_item: 'no scaffold blocks carried',
  block_budget: 'more blocks than allowed',
  too_far: 'too far',
  out_of_reach: 'out of reach',
  server_range: "past the server's reach",
  // the break rules (nav/baritone/helper.ts BreakReason) and the reach rules (nav/reach.ts)
  protected_area: 'in the base',
  under_feet: 'under my feet',
  next_to_liquid: 'beside water or lava',
  gravity_above: 'under sand or gravel',
  gravity_beside: 'beside loose sand or gravel',
  dig_budget: 'the dig budget',
  // using blocks
  not_usable: 'nothing to use there',
  toggle_only: 'it only toggles',
  already_pressed: 'it is pressed already',
  no_user: 'using blocks is not ready',
  // walks and flights
  walk_failed: 'the walk failed',
  no_progress: 'no progress',
  no_action: 'no move to make',
  gate_crowded: 'the gate stayed crowded',
  no_home: 'no home set',
  no_elytra: 'no elytra',
  elytra_worn: 'the elytra is worn',
  no_rockets: 'out of rockets',
  landed_off: 'landed off the goal',
  // food, beds, crafting, cooking, brewing, enchanting
  no_food: 'no food carried',
  not_hungry: 'not hungry',
  nothing_to_cook: 'nothing raw to cook',
  no_pair: 'no pair to breed',
  no_bed: 'no bed near',
  no_bed_item: 'no bed carried',
  no_bed_support: 'no floor for a bed',
  not_a_bed: 'no bed there',
  not_night: 'not night yet',
  no_sleeper: 'sleeping is not ready',
  no_recipe: 'no recipe for it',
  no_table: 'no table',
  no_anvil: 'no anvil',
  no_lapis: 'no lapis carried',
  no_fuel: 'no fuel',
  no_furnace: 'no furnace near',
  no_furnace_item: 'no furnace carried',
  no_spot: 'no room to set it down',
  place_failed: 'it could not be set down',
  no_site: 'no place for it',
  no_stand: 'no brewing stand there',
  stand_busy: 'the brewing stand is in use',
  no_bottles: 'no bottles carried',
  no_ingredient: 'an ingredient is missing',
  not_brewing: 'the stand does not brew it',
  // fights
  no_target: 'no target',
  refused_player: 'that is a player',
  refused_protected: 'that one is protected',
  // the `...Reason` unions' codes (crafting, flights, animals, the unload's keeps, the shaft, the walk's replans)
  table_left: 'my crafting table was left standing',
  no_landing: 'no place to land',
  no_glide: 'no glide',
  in_water: 'in water',
  glide_lost: 'the glide was lost',
  no_hand: 'the food did not come to hand',
  no_furnace_near: 'no furnace near',
  furnace_busy: 'the furnace is in use',
  no_eggs: 'no eggs',
  drops_left: 'drops left lying',
  no_bucket: 'no bucket carried',
  no_mob: 'no animal near',
  no_shears: 'no shears carried',
  no_sheep: 'no sheep near',
  stash_box: 'the stash box',
  flight_kit: 'the flight kit',
  named_box: 'a named box',
  unknown_box: 'a box not read',
  food_reserve: 'the food reserve',
  milk_reserve: 'the milk reserve',
  rocket_reserve: 'the rocket reserve',
  build_box: "a build's box",
  build_loose: "a build's material",
  world_floor: "the world's floor",
  liquid_below: 'liquid below',
  dripstone_below: 'dripstone below',
  no_floor_below: 'no floor below',
  off_path: 'off the path',
  not_started: 'it did not start',
  no_cell: 'no cell for it',
  // the rest
  not_found: 'not found',
  not_ready: 'not ready yet',
  no_entities: 'no entity tracking',
  none_left: 'none left near',
  low_health: 'my health is low',
  timed_out: 'it took too long',
  unsupported_version: 'an unsupported version',
  protocol_mismatch: 'another protocol',
};

const CODES = Object.keys(CODE_WORDS).sort((a, b) => b.length - a.length);
// (a code as a whole word: not inside a longer snake_case word, a path, a URL or `rule:...`)
const CODE_RE = new RegExp(`(?<![\\w./:-])(${CODES.join('|')})(?![\\w])`, 'g');
/** `not_a_container:<block>` (ChestSkill.open): the block named. */
const NOT_CONTAINER_RE = /(?<![\w./-])not_a_container:([a-z_]+)/g;

/** `text` with every reason code in it said in words (CODE_WORDS). */
export function codeWords(text: string): string {
  if (!text.includes('_')) return text;
  return text.replace(NOT_CONTAINER_RE, (_m, b: string) => `${b.replace(/_/g, ' ')} is no container`).replace(CODE_RE, (c) => CODE_WORDS[c] ?? c);
}
