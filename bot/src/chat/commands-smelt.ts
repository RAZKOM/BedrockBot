// The furnace and smelting (docs/dev/early-game.md "The iron age", decision 0099), owner-only like every command:
//   !furnace         a furnace set down where the cooker looks: within 16 blocks of home (the bot walks home first) or
//                    next to the bot without a home; crafted first from 8 cobblestone when none is carried; nothing
//                    placed when one stands there (`furnace: one stands at x y z already`)
//   !furnace status  the furnaces the cooker would use
//   !smelt [item] [n] the raw iron, gold and copper and the sand carried (or n of the item named: `!smelt iron 9`,
//                    `!smelt raw_iron 9`, `!smelt glass 4`, `!smelt beef 32`) smelted in that furnace with the cooker's
//                    fuel rule; the bot waits by it and takes the ingots out; no furnace there: it places one first, as
//                    `!furnace` does. Track SM2: more than 8 items go into up to `smeltCookers` (4) cookers of the bot's
//                    own, crafted and set down near home, picked up at the end (skills/food/smelter.ts)
// Also wired here: the food job's cook step after a hunt sets a furnace down when none is near and the `cookFurnace`
// rule allows it (a furnace carried, or crafted from the cobblestone beyond the 16 the night shell keeps; near home
// only when the bot is within 64 of home). Registered by the afk task after the crafter and the obtain job
// (tasks/registry.ts).
import type { Vec3 } from '../connection/types.ts';
import { carried, planChain } from '../skills/craft/chain.ts';
import { foodControllerOf } from './commands-food.ts';
import { craftControlOf } from './commands-craft.ts';
import { cookTicksOf, drainLine, type CookResult } from '../skills/food/cook.ts';
import { COOKED, cookerMachine, fuelValue, rawFoodCounts } from '../skills/food/finder.ts';
import { chestMachine } from '../skills/container/machine.ts'; // Track RF59: the one machine-chest rule (a double chest by either half)
import { FURNACE, furnaceReasonText, furnacesCarried, placeFurnace, type FurnaceResult } from '../skills/food/furnace.ts';
import { cookerTakes, PLANNED_SMELTS, SMELTS, smeltableCounts, smeltInputsOf } from '../skills/food/smelt.ts';
import { planWords, Smelter, type SmelterPlan } from '../skills/food/smelter.ts';
import { cookerWeight } from '../skills/food/split.ts';
import { secondsWords } from '../tasks/xp-plan.ts';
import { plural } from '../core/style.ts';
import { buildKindsOf, buildNeedOf } from '../tasks/process/build.ts';
import { resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { FURNACE_RECALL, placedOf } from '../skills/items/placed.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { HOME_RETURN_NEAR } from '../tasks/process/food.ts';
import { fuelNeedWords, SmeltJob, SmeltProcess, type SmeltDeps, type SmeltJobResult } from '../tasks/process/smelt.ts';
import type { ItemStack } from '../world/types.ts';
import { SmeltShell } from '../tasks/smelt-shell.ts';
import { isShulkerBox } from '../skills/container/chest.ts';
import { claimItems } from '../skills/inventory/claims.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import type { ChestRecord } from '../world/cache/chests.ts';
import { homeControlOf } from './commands-home.ts';
import { NightProcess } from '../tasks/process/night.ts';
import { JOB_HOME_AT, JOB_HOME_MAX } from '../tasks/pve.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

/** Cobblestone the automatic furnace leaves carried (the night shell's 10 cells and a few pillars: the stone kit's 16). */
export const FURNACE_KEEP_COBBLE = 16;
/** Track RF37: the materials of the bot's cookers a split takes out of the home chests at home. */
/** Track RF37: what a `!smelt` claims beside its input while it runs (its fuel, its cookers and their materials). */
export const SMELT_CLAIMS: readonly string[] = ['coal', 'charcoal', 'coal_block', 'furnace', 'smoker', 'blast_furnace', 'cobblestone', 'smooth_stone'];
/** Track RF57: the cookers a split sets down, taken out of the home chests before any is crafted. */
export const COOKER_ITEMS = /^(furnace|blast_furnace|smoker)$/;
/** Track RF57: the fuel a smelt counts before it takes coal out of the home chests for its input. */
const isSmeltFuel = (name: string): boolean => /^(coal|charcoal|coal_block)$|_planks$|_log$/.test(name);

/**
 * Track RF63: the fuel a smelt of `items` takes out of the home chests (fetchFuel's rule: coal, else charcoal, until the
 * carried fuel, worth `carried` items, smelts them all), from their loose `stock`; for a plan made before the take.
 */
export function homeFuelTake(items: number, carried: number, stock: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  let have = carried;
  for (const f of ['coal', 'charcoal']) {
    if (have >= items) break;
    const take = Math.min(Math.ceil((items - have) / fuelValue(f)), stock.get(f) ?? 0);
    if (take <= 0) continue;
    out.set(f, take);
    have += take * fuelValue(f);
  }
  return out;
}
export const COOKER_MATERIALS = /^(cobblestone|smooth_stone|iron_ingot|(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak)_log)$/;
/**
 * Most items one `!smelt` takes: the inventory's worth (36 stacks). It was a furnace's input stack (64), but the cooker
 * refills the furnace until the raw items are gone, and smelting turns one item into one, so it never fills the inventory.
 */
export const MAX_SMELT = 2304;

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/** Track RF57: a `!smelt <item>` with no count and none carried takes at most this many out of the home chests (a stack). */
export const SMELT_HOME_DEFAULT = 64;
/** Track RF57: the start line's estimate of a split's own time: crafting or taking its cookers, setting them down, picking them up. */
export const SPLIT_SETUP_S = 15;

/**
 * Track RF57 (Realm check 53): how many of a named input a `!smelt` takes out of the home chests first: the count asked
 * (what is smelted in all) less what is carried, at most what the chests hold loose (`home`, 0 away from home). With no
 * count what is carried is smelted (nothing taken), or with none carried up to SMELT_HOME_DEFAULT.
 */
export function smeltFromHome(carried: number, asked: number | undefined, home: number): number {
  const want = Math.min(asked ?? (carried > 0 ? carried : SMELT_HOME_DEFAULT), MAX_SMELT);
  return Math.max(0, Math.min(want - carried, home));
}

/**
 * Track RF57: about how long a smelt of `n` items takes in these cookers (the start line): an item's time (10 s in a
 * furnace, 5 s in a blast furnace or smoker) over the cookers side by side, and SPLIT_SETUP_S for a split's own cookers.
 */
export function smeltEta(n: number, kinds: readonly string[], split: boolean, extra = 0): string {
  const w = kinds.reduce((a, k) => a + cookerWeight(k), 0) || 1;
  return secondsWords((n * 10) / w + (split ? SPLIT_SETUP_S : 0) + extra);
}

/** Track RF58: the start line's estimate of the take out of the home chests before a smelt (a walk to a chest and back). */
export const SMELT_FETCH_S = 10;

/**
 * Track RF58 (Realm check 54): the estimate of a `!smelt` whose input comes out of the home chests first: the cookers are
 * chosen once the input is carried, so the estimate plans them as if it were (`kinds`: the split's cookers; undefined:
 * one furnace) and adds SMELT_FETCH_S for the take. On the Realm `!smelt raw_iron 12` with nothing carried said no time
 * at all (it took 47 s: the take, 2 blast furnaces out of the chests, 33 s of smelting).
 */
export function smeltHomeEta(n: number, kinds: readonly string[] | undefined): string {
  return kinds?.length ? smeltEta(n, kinds, true, SMELT_FETCH_S) : smeltEta(n, [FURNACE], false, SMELT_FETCH_S);
}

/**
 * Track RF39: a `!smelt` that started within HOME_RETURN_NEAR of home and ended farther than JOB_HOME_AT from it (the
 * stand of its own cookers) walks home at once, as the other jobs near home do (food, repair, rockets): on the Realm
 * the bot stood idle at the stand until the idle walk home (`jobHome`, 60 s). Not after a stopped smelt.
 */
export function smeltWalksHome(o: { from: Vec3 | undefined; end: Vec3 | undefined; home: Vec3 | undefined; reason: string }): boolean {
  const h = o.home;
  if (!h || !o.from || !o.end || o.reason === 'interrupted') return false;
  const off = (p: Vec3): number => Math.hypot(h.x + 0.5 - p.x, h.z + 0.5 - p.z);
  return off(o.from) <= HOME_RETURN_NEAR && off(o.end) > JOB_HOME_AT;
}

/**
 * `!smelt` arguments -> the inputs to smelt and the count (undefined: all carried), or an error. `iron`, `raw_iron`,
 * `iron_ingot` and `iron_ore` all smelt the iron carried (raw first); `glass` and `sand` the sand.
 */
export function parseSmeltArgs(args: readonly string[]): { names: readonly string[] | undefined; label: string; n: number | undefined } | { error: string } {
  const s = splitItemCount(args); // the shared item grammar (catalog.ts): either order
  if ('error' in s) return s;
  const { words } = s;
  const n = s.count;
  if (n !== undefined && (n < 1 || n > MAX_SMELT)) return { error: `n is 1..${MAX_SMELT}` };
  if (words.length === 0) return { names: undefined, label: 'everything smeltable', n };
  const w = resolveItemWord(words.join('_'), (x) => /^(raw_)?(iron|gold|copper)(_ingot|_ore)?$/.test(x.replace(/^deepslate_/, '')) || x === 'sand' || x === 'red_sand' || smeltInputsOf(x) !== undefined || SMELTS[x] !== undefined || COOKED[x] !== undefined);
  const metal = /^(raw_)?(iron|gold|copper)(_ingot|_ore)?$/.exec(w.replace(/^deepslate_/, ''));
  const output = metal ? `${metal[2]}_ingot` : w === 'sand' || w === 'red_sand' ? 'glass' : w;
  const inputs = smeltInputsOf(output);
  if (inputs) return { names: inputs, label: output, n };
  if (SMELTS[w]) return { names: [w], label: SMELTS[w], n };
  // Track SM2: raw food too (`!smelt beef 32`: smokers in a split)
  if (COOKED[w]) return { names: [w], label: COOKED[w], n };
  return { error: `I smelt ${Object.keys(PLANNED_SMELTS).join(', ')} (raw ore or sand carried) and raw food` };
}

/** The end line of `!furnace`. */
export function furnaceLine(r: SmeltJobResult): string {
  const f = r.furnace;
  if (!f) return `furnace: ${r.reason}`;
  if (!f.ok) return `furnace: ${furnaceReasonText(f.reason, f.detail)}${r.crafted ? ' (one was crafted)' : ''}`;
  if (f.already) return `furnace: one stands at ${fmt(f.pos)} already`;
  return `furnace placed at ${fmt(f.pos)}${f.walked ? ' by home' : ''}${r.crafted ? ' (crafted from 8 cobblestone)' : ''}`;
}

/**
 * The end line of `!smelt`. Track RF62: `cook`, the cook's words (`!cook`, the food chore's cook at home): `cooked`,
 * `cook:`, the cooker set down by its own block name, and why no cooker of the bot's own was used.
 */
export function smeltLine(r: SmeltJobResult, cook = false): string {
  const did = cook ? 'cooked' : 'smelted';
  const head = cook ? 'cook' : 'smelt';
  const own = cook && r.ownWhy ? ` (${r.ownWhy})` : '';
  const f = r.furnace;
  if (f && !f.ok) return `${head}: ${furnaceReasonText(f.reason, f.detail)}`;
  // (Track RF37: a one-furnace smelt's own furnace is picked up after it, or said left standing)
  const pk = r.pickUp;
  const pickWords = pk ? `${pk.picked ? ' and picked up again' : ''}${pk.kept ? ', kept standing (smelterKeep)' : ''}${pk.left.length ? `; left standing: ${pk.left.join(', ')}` : ''}` : '';
  const placedName = cook ? (r.cook?.block ?? 'furnace').replace(/^lit_/, '').replace(/_/g, ' ') : 'furnace';
  const placed = f?.ok && !f.already ? `; ${placedName} placed at ${fmt(f.pos)}${r.crafted ? ' (crafted)' : ''}${pickWords}` : '';
  // Track RF37: nothing went in because the input left the inventory first (an unload, a throw): said
  const goneWords = r.gone?.length ? `nothing to ${head}: I no longer carry the ${r.gone.map((g) => `${g.n} ${g.name}`).join(', ')} I had when asked` : undefined;
  const c: CookResult | undefined = r.cook;
  // Track RF57: the take out of the home chests brought none of the input
  if (r.reason === 'not_fetched' && r.fetch) return `${head}: no ${r.fetch.names[0]} came out of the chests at home (!stock ${r.fetch.names[0]} says where some is)`;
  // (Track RF62: a cook with no fuel carried or at home sets nothing down and says the fuel it lacks)
  if (!c && r.reason === 'no_fuel' && r.noFuel) return `${head}: ${noFuelWords(r.noFuel)}`;
  if (!c) return `${head}: ${cook ? r.reason.replace(/_/g, ' ') : r.reason}${own}${placed}`;
  const out = Object.entries(c.cooked).map(([k, v]) => `${v} ${k}`);
  const fuel = Object.entries(c.fuel).map(([k, v]) => `${v} ${k}`);
  // Track SM2: a split smelt: its cookers, its time, what was picked up or left
  if (r.split) {
    const sp = r.split;
    const pu = sp.pickUp;
    const tail = `${pu?.picked ? `; picked up ${pu.picked}${pu.back ? ` (${pu.back} back in the chests at home)` : ''}` : ''}${pu?.kept ? `; ${pu.kept} kept standing (smelterKeep)` : ''}${pu?.left.length ? `; left standing: ${pu.left.join(', ')}` : ''}${sp.out?.length ? `; out of the run: ${sp.out.join(', ')}` : ''}`;
    const label = `${sp.label} (${sp.seconds} s${fuel.length ? `, fuel ${fuel.join(', ')}` : ''})`;
    if (c.ok) return `${did} ${out.join(', ') || 'nothing'} in ${label}${tail}`;
    const why = c.reason === 'no_fuel' ? 'no fuel (coal, charcoal, planks or logs)' : c.reason.replace(/_/g, ' ');
    return `${head}: ${why}${out.length ? ` (${did} ${out.join(', ')} first)` : ''} in ${label}${tail}`;
  }
  const where = c.furnace ? ` in the ${(c.block ?? 'furnace').replace(/^lit_/, '')} at ${fmt(c.furnace)}` : '';
  // Track RF8 (W8): a collect (a `!mend` take of output already there) is no smelt (it read `smelted 64 copper_ingot ... (0 s)`)
  // Track RF9 (W8): an empty furnace opened for its output held nothing (it read `smelted nothing ... (0 s)`)
  if (r.take && c.ok && !out.length) return `the ${(c.block ?? 'furnace').replace(/^lit_/, '')}${c.furnace ? ` at ${fmt(c.furnace)}` : ''} held nothing to take`;
  if (r.take && c.ok && out.length) return `took ${out.join(', ')} out of the ${(c.block ?? 'furnace').replace(/^lit_/, '')}${c.furnace ? ` at ${fmt(c.furnace)}` : ''} (already smelted; nothing put in)${placed}`;
  // Track RF12 (W3): filled and gone from (the mend chore's smelt): the output is taken later
  if (c.reason === 'left') return `put ${c.put ?? 0}${where}${fuel.length ? ` with ${fuel.join(', ')}` : ''}: it smelts by itself, ready in ${Math.round((c.readyTicks ?? 0) / 20)} s${out.length ? ` (took ${out.join(', ')} out first)` : ''}${placed}`;
  // (Track RF18, F5: what the furnace still holds is said: the next !mend takes it)
  const l = c.leftIn;
  const rest = l ? `; left in the furnace: ${[l.input ? `${l.input.count} ${l.input.name}` : undefined, l.output ? `${l.output.count} ${l.output.name}` : undefined].filter(Boolean).join(', ')}${cook ? '' : ' (the next !mend takes it)'}` : '';
  // (Track SB2: a cooker the input left by itself is said, wherever the rest went)
  const drained = c.drained ? `; ${drainLine(c.drained)}` : '';
  if (c.ok && !out.length && goneWords) return `${head}: ${goneWords}${where}${placed}`;
  // (Track RF62: a cook in a cooker not its own says why it had none of its own)
  if (c.ok) return `${did} ${out.join(', ') || 'nothing'}${where} (${Math.round(c.ticks / 20)} s${fuel.length ? `, fuel ${fuel.join(', ')}` : ''})${rest}${drained}${placed}${own}`;
  if (c.reason === 'drained' && c.drained) return `${head}: ${drainLine(c.drained)}${out.length ? ` (${did} ${out.join(', ')} first)` : ''}${rest}${placed}`;
  // Track RF60 (Realm check 56): no fuel names the fuel missing, not the furnace (`no fuel (...) in the furnace at x`)
  if (c.reason === 'no_fuel' && r.noFuel) return `${head}: ${noFuelWords(r.noFuel)}${out.length ? ` (${did} ${out.join(', ')} first)` : ''}${rest}${placed}`;
  const why = c.reason === 'no_fuel' ? 'no fuel (coal, charcoal, planks or logs)' : c.reason === 'nothing_to_cook' ? (goneWords ?? `nothing to ${head}`) : c.reason === 'no_furnace' ? (cook ? 'no furnace or smoker free within 16 blocks of home' : 'no furnace within 16 blocks of home') : c.reason === 'furnace_busy' ? 'the furnaces there hold things that are not mine' : c.reason.replace(/_/g, ' ');
  return `${head}: ${why}${own}${out.length ? ` (${did} ${out.join(', ')} first)` : ''}${where}${rest}${drained}${placed}`;
}

/**
 * Track RF60: the fuel a smelt lacked, in words: `no fuel for 8 raw_iron: 1 coal or charcoal (or 6 planks or logs) wanted;
 * none carried and none loose in the chests at home` (away from home: `none carried (the chests at home are not in reach)`).
 */
export function noFuelWords(f: { items: number; name: string; home: number | undefined }): string {
  const where = f.home === undefined ? 'none carried (the chests at home are not in reach)' : f.home > 0 ? 'none carried and the coal at home did not come out' : 'none carried and none loose in the chests at home';
  return `no fuel for ${f.items} ${f.name}: ${fuelNeedWords(f.items)} wanted; ${where}`;
}

/** Inputs carried among `names` (all planned smeltables without names). */
function inputsFor(names: readonly string[] | undefined): (slots: readonly (ItemStack | null)[]) => Map<string, number> {
  return (slots) => {
    if (!names) return smeltableCounts(slots);
    const out = new Map<string, number>();
    for (let i = 0; i < Math.min(slots.length, 36); i++) {
      const s = slots[i];
      if (s && s.count > 0 && names.includes(s.name)) out.set(s.name, (out.get(s.name) ?? 0) + s.count);
    }
    // the raw metal first (the order of `names`)
    return new Map([...out].sort((a, b) => names.indexOf(a[0]) - names.indexOf(b[0])));
  };
}

export interface SmeltControl {
  /** The furnaces where the cooker looks (16 of home, else of the bot). */
  furnaces(): Vec3[];
  /** Start `!furnace` / `!smelt` as a process. */
  /** Track RF57: `fetch`, the input to take out of the home chests first until that many of `names` are carried. */
  start(kind: 'furnace' | 'smelt', names?: readonly string[], n?: number, fetch?: number): SmeltProcess;
  /** the furnace the last smelt left its input in (stopped by a flee, a fight, a death), if it did not finish. */
  held(): Vec3 | undefined;
  /** back to that furnace: wait out what is in it and take the output (nothing more is put in). */
  collect(at: Vec3): SmeltProcess;
  /**
   * a smelt (or with `at` and limit 0 a collect) run inside the caller's own process, with no process of its own:
   * the mend chore (an auto process) would be pre-empted by a user process it started and stop it.
   */
  inline(o: { names?: readonly string[]; n?: number; at?: Vec3; leave?: boolean }, cancelled: () => boolean): Promise<SmeltJobResult>;
  /**
   * Track RF12 (W3): ms until the furnace at `at` that an inline smelt with `leave` filled has smelted it all (0: ready;
   * undefined: no such furnace known).
   */
  readyIn?(at: Vec3): number | undefined;
  /** Track FR8 (W10): what that furnace smelts (the input left in it: its output's experience), or undefined. */
  leftOutput?(at: Vec3): { item: string; n: number } | undefined;
  /**
   * Track SB1: the fast cookers where the cooker looks (16 of home, else of the bot): a blast furnace (`ores`: raw metal
   * and ore in half a furnace's time) and a smoker (`food`). The mend's offers price those smelts at that rate.
   */
  fastCookers?(): { ores: boolean; food: boolean };
  /** Track SM2: the split a `!smelt` of these inputs (name -> carried) and n items makes now, or undefined (one furnace). */
  splitPlan?(have: ReadonlyMap<string, number>, n: number): SmelterPlan | undefined;
}

const controls = new WeakMap<object, SmeltControl>();

/** The smelt control of a task (the obtain job, tests). */
export function smeltControlOf(task: object): SmeltControl | undefined {
  return controls.get(task);
}

/** Register `!furnace` and `!smelt` (tasks/registry.ts, after the crafter and the food commands). */
export function registerSmeltCommands(d: CommandDeps): SmeltControl | undefined {
  const food = foodControllerOf(d.task);
  const craft = craftControlOf(d.task);
  const { processes, skills, world, mobility, pve } = d;
  if (!food || !craft || !processes || !skills || !world || !mobility || !pve) {
    for (const name of ['furnace', 'smelt']) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return undefined;
  }
  const log = d.log;
  const cooker = food.d.cooker;
  const home = (): Vec3 | undefined => d.task.home?.get();
  const mover = settingsMover(skills, d.settings);
  // the furnaces the bot set down itself, used again while within FURNACE_RECALL of it (no home: it walked off)
  const placed = placedOf(d.task);
  /** Where the cooker looks (16 of home, else of the bot): `!furnace`, `!cook` and its set-down. */
  const near = (): Vec3[] => cooker.furnaces(16).filter((p) => (world.blockAt(p)?.name ?? FURNACE).replace(/^lit_/, '') === FURNACE);
  /** Those, then the ones the bot set down within FURNACE_RECALL of it: the smelt walks back to one (the obtain job's plan too). */
  const furnaces = (): Vec3[] => {
    const n = near();
    const own = placed.near(FURNACE, mobility.loop.state.pos, FURNACE_RECALL, (p) => world.blockAt(p)).filter((p) => !n.some((q) => q.x === p.x && q.y === p.y && q.z === p.z));
    return [...n, ...own];
  };
  const place =
    (recall: boolean) =>
    async (cancelled: () => boolean): Promise<FurnaceResult> => {
      const r = await placeFurnace({ world, loop: mobility.loop, skills: { place: (p, o) => skills.place(p, o), dig: (p) => skills.dig(p), goto: (g, o) => mover.goto(g, o) }, home, furnaces: recall ? furnaces : near, walkMax: JOB_HOME_MAX, log }, cancelled); // (Track RF62: no walk to a far home)
      if (r.ok && !r.already) placed.record(FURNACE, r.pos);
      return r;
    };
  /** The craft plan for `n` of `item` carried, `keep` cobblestone left over (the craft's reserve too). */
  const chainFor = (item: string, n: number, keep: number) => {
    const slots = world.inventory.slots;
    const base = craft.chainOptions();
    const reserve = (x: string): number => (base.reserve?.(x) ?? 0) + (x === 'cobblestone' ? keep : 0);
    return planChain(craft.recipes, [{ item, n }], slots, { ...base, reserve });
  };
  /** Crafted until `n` of `item` are carried, its chain first (planks, the table); `keep` cobblestone left over. */
  const makeItem = async (item: string, n: number, cancelled: () => boolean, keep = 0): Promise<boolean> => {
    const plan = chainFor(item, n, keep);
    if (plan.missing.length > 0) {
      log.info(`${item === FURNACE ? 'furnace' : 'smelter'}: ${item === FURNACE ? 'none carried and none craftable' : `${n} ${item} not craftable`} (${plan.missing.map((m) => `${m.n} ${m.item}`).join(', ')} missing${keep ? `, ${keep} cobblestone kept` : ''})`);
      return false;
    }
    for (const s of plan.steps) {
      if (cancelled()) return false;
      const r = await craft.crafter.craft(s.item, s.n, cancelled);
      if (r.crafted < s.n) {
        log.info(`${item === FURNACE ? 'furnace' : 'smelter'}: crafting ${s.n} ${s.item} made ${r.crafted} (${r.reason})`);
        return false;
      }
    }
    return carried(world.inventory.slots, item) >= n;
  };
  // Track RF37: at home, the cooker materials out of the home chests (never a machine's chest, a shulker box block or a
  // kind a build keeps; loose stacks only)
  const machineChest = (r: ChestRecord): boolean => chestMachine(world, { x: r.x, y: r.y, z: r.z }) !== undefined;
  /** Track RF57: the loose stock of the home chests a smelt may take, of the items `which` accepts (undefined: not at home). */
  const homeLoose = (which: (name: string) => boolean, atHome = true): ReadonlyMap<string, number> | undefined => {
    const hc = homeControlOf(d.task);
    if (!hc || !home() || (atHome && !hc.logistics.inReach().inReach)) return undefined;
    const keeps = new Set(buildKindsOf(d.task).items);
    const out = new Map<string, number>();
    for (const r of hc.logistics.records()) {
      if (r.readAt <= 0 || r.unreachable || isShulkerBox(r.kind) || machineChest(r)) continue;
      for (const [name, n] of Object.entries(r.contents)) if (n > 0 && which(name) && !keeps.has(name)) out.set(name, (out.get(name) ?? 0) + n);
    }
    return out;
  };
  const homeStock = (): ReadonlyMap<string, number> | undefined => homeLoose((name) => COOKER_MATERIALS.test(name));
  // Track RF57: the cookers themselves (taken before any is crafted)
  const homeCookers = (): ReadonlyMap<string, number> | undefined => homeLoose((name) => COOKER_ITEMS.test(name));
  /** Track RF57: of `names`, what the home chests hold loose (`atHome` false: wherever the bot is). */
  const homeInputs = (names: readonly string[], atHome = true): number => [...(homeLoose((x) => names.includes(x), atHome)?.values() ?? [])].reduce((a, b) => a + b, 0);
  /** what crafting `n` of `item` takes of `extra` beside the carried materials (the night shell's 16 cobblestone kept). */
  const canHaveWith = (item: string, n: number, extra: ReadonlyMap<string, number>): Map<string, number> | undefined => {
    const slots = world.inventory.slots;
    const have = new Map<string, number>();
    for (const st of slots.slice(0, 36)) if (st && st.count > 0) have.set(st.name, (have.get(st.name) ?? 0) + st.count);
    const carriedOf = new Map(have);
    for (const [k, v] of extra) have.set(k, (have.get(k) ?? 0) + v);
    const virtual: ItemStack[] = [...have].slice(0, 36).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 }));
    const base = craft.chainOptions();
    const reserve = (x: string): number => (base.reserve?.(x) ?? 0) + (x === 'cobblestone' ? FURNACE_KEEP_COBBLE : 0);
    const plan = planChain(craft.recipes, [{ item, n }], virtual, { ...base, reserve });
    if (plan.missing.length > 0) return undefined;
    const uses = new Map<string, number>();
    for (const [k, v] of extra) {
      const pool = Math.max(0, (have.get(k) ?? 0) - reserve(k));
      const used = pool - (plan.left?.get(k) ?? 0);
      const fromHome = Math.min(v, used - Math.max(0, (carriedOf.get(k) ?? 0) - reserve(k)));
      if (fromHome > 0) uses.set(k, fromHome);
    }
    return uses;
  };
  const fetch = async (item: string, n: number, cancelled: () => boolean): Promise<boolean> => {
    const sp = supplyOf(d.task);
    if (!sp) return false;
    const before = sp.loose(item);
    await sp.ensure(item, before + n, { cancelled, home: true, boxes: false, pick: { skip: machineChest, looseOnly: true } });
    return sp.loose(item) >= before + n;
  };
  /**
   * Track RF60 (Realm check 56): the fuel for `items` out of the home chests when the carried fuel smelts fewer (coal,
   * else charcoal); the smelt value of the coal and charcoal loose there before (undefined: not at home).
   */
  const fetchFuel = async (items: number, cancelled: () => boolean): Promise<number | undefined> => {
    const stock = homeLoose((x) => x === 'coal' || x === 'charcoal');
    if (!stock) return undefined;
    const atHome = [...stock].reduce((a, [k, v]) => a + v * fuelValue(k), 0);
    const fuelItems = (): number => world.inventory.slots.slice(0, 36).reduce((a, s) => a + (s && isSmeltFuel(s.name) ? s.count * fuelValue(s.name) : 0), 0);
    for (const f of ['coal', 'charcoal']) {
      if (cancelled() || fuelItems() >= items) break;
      const short = Math.ceil((items - fuelItems()) / fuelValue(f));
      const there = stock.get(f) ?? 0;
      if (there > 0) {
        log.info(`smelt: ${Math.min(short, there)} ${f} out of the chests at home for ${items} items (fuel carried smelts ${fuelItems()})`);
        await fetch(f, Math.min(short, there), cancelled);
      }
    }
    return atHome;
  };
  /**
   * Track RF57: the input out of the home chests until `want` of `names` are carried (in their order: raw metal first),
   * then the fuel for them (coal, else charcoal) when the carried fuel smelts fewer; what is carried of `names` after.
   */
  const fetchInputs = async (names: readonly string[], want: number, cancelled: () => boolean): Promise<number> => {
    const carriedOf = (): number => names.reduce((a, x) => a + carried(world.inventory.slots, x), 0);
    for (const x of names) {
      if (cancelled() || carriedOf() >= want) break;
      if (homeInputs([x]) <= 0) continue;
      await fetch(x, want - carriedOf(), cancelled);
    }
    await fetchFuel(carriedOf(), cancelled);
    return carriedOf();
  };
  /** One furnace crafted from what is carried, its chain first (planks, the table); `keep` cobblestone left over. */
  const make = (cancelled: () => boolean, keep = 0): Promise<boolean> => makeItem(FURNACE, carried(world.inventory.slots, FURNACE) + 1, cancelled, keep);
  // Track SM2: the bot's own cookers for a split smelt (the night shell's 16 cobblestone kept)
  /**
   * Track RF63: the fuel a smelt or cook of `n` items will take out of the home chests before its cookers are chosen
   * (fetchFuel's rule), for its start line's plan; none away from home.
   */
  const plannedFuel = (n: number): ReadonlyMap<string, number> => {
    const carriedFuel = world.inventory.slots.slice(0, 36).reduce((a, st) => a + (st && isSmeltFuel(st.name) ? st.count * fuelValue(st.name) : 0), 0);
    return homeFuelTake(n, carriedFuel, homeLoose((x) => x === 'coal' || x === 'charcoal') ?? new Map());
  };
  const smelter = new Smelter({
    blockAt: (p) => world.blockAt(p),
    slots: () => world.inventory.slots,
    me: () => mobility.loop.state.pos,
    home,
    placed,
    unusable: (p) => cookerMachine(world, p) ?? (cooker.drainedAt(p) ? 'the input left it by itself before' : undefined),
    canHave: (item, n) => chainFor(item, n, FURNACE_KEEP_COBBLE).missing.length === 0,
    make: (item, n, cancelled) => makeItem(item, n, cancelled, FURNACE_KEEP_COBBLE),
    goto: (g, o) => mover.goto(g, o),
    place: (p, o) => skills.place(p, o),
    dig: (p) => skills.dig(p),
    collect: (r, t, o) => skills.collect(r, t, o),
    waitTicks: (n) => mobility.loop.waitTicks(n),
    buildBox: () => buildKindsOf(d.task).box,
    cookers: () => d.settings.get('smeltCookers'),
    keep: () => d.settings.get('smelterKeep'),
    needed: (name) => buildNeedOf(d.task, name),
    homeStock,
    canHaveWith,
    fetch,
    homeCookers,
    putBack: (kind, n, cancelled) => putBack(kind, n, cancelled), // Track RF63
    log,
  });
  /**
   * Track RF63 (Realm check 59: the 2 furnaces a `!cook` took from the home stock stayed carried): `n` of `kind` put into
   * the reachable home chest (no machine's, no shulker box block) that holds the most of it; how many went in. None
   * holding it: left to the unload.
   */
  const putBack = async (kind: string, n: number, cancelled: () => boolean): Promise<number> => {
    const hc = homeControlOf(d.task);
    if (!hc || !home() || !hc.logistics.inReach().inReach) return 0;
    const into = hc.logistics
      .records()
      .filter((r) => r.readAt > 0 && !r.unreachable && !isShulkerBox(r.kind) && !machineChest(r) && (r.contents[kind] ?? 0) > 0)
      .sort((a, b) => (b.contents[kind] ?? 0) - (a.contents[kind] ?? 0))[0];
    if (!into) return 0;
    const pick = (): { slot: number; count: number; name: string }[] => {
      const out: { slot: number; count: number; name: string }[] = [];
      let left = n;
      world.inventory.slots.slice(0, 36).forEach((st, slot) => {
        if (left <= 0 || st?.name !== kind || st.count <= 0) return;
        const c = Math.min(left, st.count);
        out.push({ slot, count: c, name: kind });
        left -= c;
      });
      return out;
    };
    const r = await hc.logistics.put(cancelled, { x: into.x, y: into.y, z: into.z }, pick);
    return r.moved[kind] ?? 0;
  };
  const deps = (keep: number, recall = true): SmeltDeps => ({
    cooker,
    smelter,
    now: () => Date.now(),
    needed: (name) => buildNeedOf(d.task, name),
    placeFurnace: place(recall),
    makeFurnace: (c) => make(c, keep),
    furnacesCarried: () => furnacesCarried(world.inventory.slots),
    slots: () => world.inventory.slots,
    cancel: () => {
      if (pve.mover.nav.busy) pve.mover.cancel();
      skills.cancel();
    },
    makeShell: () => shell(),
    fetchInputs,
    fetchFuel, // Track RF60
    // Track RF37: a `!smelt` sets its own down (picked up after) only when none stands there; Track RF60: one seen holding
    // another's things is none
    furnaceThere: () => furnaces().find((p) => !cooker.foreignAt(p)),
    ownCooker: (names) => ownCookerFor(names)?.p, // Track RF62: the cook's own cooker standing near home
    log,
  });
  /** Track RF62: the bot's own cooker standing near home that takes every one of `names`, the fastest first, not another's now. */
  const ownCookerFor = (names: readonly string[]): { p: Vec3; block: string } | undefined =>
    smelter
      .ownCookers(names)
      .filter((c) => !cooker.foreignAt(c.p))
      .sort((a, b) => cookerWeight(b.block) - cookerWeight(a.block))[0];
  /** Track RF62: the bot within HOME_RETURN_NEAR of home (or no home): the cook by the smelter's rules. */
  const cookNearHome = (): boolean => {
    const h = home();
    const me = mobility.loop.state.pos;
    return !h || Math.hypot(h.x - me.x, h.z - me.z) <= HOME_RETURN_NEAR;
  };
  // the smelt shell (smeltShell): the clock from the night process, the seal from PvE
  const shell = (): SmeltShell =>
    new SmeltShell({
      enabled: () => d.settings.get('smeltShell'),
      deps: () => pve.sealDeps(),
      time: () => processes.find('night').find((x): x is NightProcess => x instanceof NightProcess)?.timeOfDay(),
      shelters: () => [d.task.shelter?.get(), d.task.home?.get()].filter((v): v is Vec3 => v !== undefined),
      walkTo: async (cell, cancelled) => {
        const r = await mover.goto({ type: 'block', p: cell }, { timeoutTicks: 400 });
        return !cancelled() && r.ok;
      },
      blockAt: (q) => world.blockAt(q),
      log,
      dimension: () => world.self.dimension, // Track RF33
    });
  /** the last smelt process (an interrupted one left its input in a furnace). */
  let lastSmelt: SmeltProcess | undefined;
  /** Track RF12 (W3): the furnace an inline smelt with `leave` filled and went from, and when its output is all smelted (ms). */
  let leftIn: { at: Vec3; readyAt: number; item?: string; n?: number } | undefined;
  const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
  /**
   * Track RF18 (F5): a smelt that ended with items still in its furnace (cut short by a lost connection, the output not
   * all taken) leaves them as the bot's own furnace output: `held` names that furnace, so the next `!mend` (and the mend
   * chore) takes them first. RC18: 5 copper ingots stayed in the furnace and nothing remembered them.
   */
  const keepLeft = (r: SmeltJobResult): void => {
    const c = r.cook;
    const l = c?.leftIn;
    if (!c?.furnace || !l) return;
    const item = l.input?.name ?? Object.keys(SMELTS).find((k) => SMELTS[k] === l.output?.name) ?? l.output?.name;
    const n = (l.input?.count ?? 0) + (l.output?.count ?? 0);
    leftIn = { at: { ...c.furnace }, readyAt: Date.now() + (l.input?.count ?? 0) * cookTicksOf(c.block ?? FURNACE) * 50, ...(item ? { item, n } : {}) };
  };
  const control: SmeltControl = {
    furnaces,
    start: (kind, names, n, fetchWant) => {
      // `!furnace` sets one down where the cooker looks; a smelt walks back to one the bot set down
      // (Track SM2: a smelt of more than 8 items may be split across the bot's own cookers)
      const p = processes.add(new SmeltProcess(deps(0, kind === 'smelt'), new SmeltJob({ kind, ...(kind === 'smelt' ? { inputs: inputsFor(names), split: true, have: inputsFor(names)(world.inventory.slots), ...(names && fetchWant !== undefined ? { fetch: { names, want: fetchWant } } : {}) } : {}), ...(n !== undefined ? { limit: n } : {}) })));
      // Track RF37: the job's input, fuel and cooker materials are its own while it runs: the unload never stores them
      const release = claimItems(d.task, kind === 'smelt' ? [...(names ?? [...smeltableCounts(world.inventory.slots).keys()]), ...SMELT_CLAIMS] : [FURNACE, 'cobblestone']);
      void p.result.then(release, release);
      if (kind === 'smelt') {
        lastSmelt = p;
        void p.result.then(keepLeft);
      }
      return p;
    },
    held: () => (lastSmelt && !lastSmelt.job.over ? lastSmelt.job.heldAt : undefined) ?? leftIn?.at,
    readyIn: (at) => (leftIn && same(leftIn.at, at) ? Math.max(0, leftIn.readyAt - Date.now()) : undefined),
    leftOutput: (at) => (leftIn?.item !== undefined && leftIn.n !== undefined && same(leftIn.at, at) ? { item: leftIn.item, n: leftIn.n } : undefined),
    splitPlan: (have, n) => smelter.plan(have, n),
    fastCookers: () => {
      const kinds = new Set(cooker.furnaces(16).concat(cooker.furnaces(16, false, 'raw_iron')).map((p) => (world.blockAt(p)?.name ?? '').replace(/^lit_/, '')));
      return { ores: kinds.has('blast_furnace'), food: kinds.has('smoker') };
    },
    collect: (at) => {
      if (leftIn && same(leftIn.at, at)) leftIn = undefined; // (Track RF12: its output is taken now)
      // limit 0: nothing more goes in (the job plans the next smelt itself); what is in it is waited out and taken
      const p = processes.add(new SmeltProcess(deps(0), new SmeltJob({ kind: 'smelt', inputs: inputsFor(undefined), at, limit: 0 })));
      lastSmelt = p;
      void p.result.then(keepLeft);
      return p;
    },
    inline: async (o, cancelled) => {
      const job = new SmeltJob({ kind: 'smelt', inputs: inputsFor(o.at ? undefined : o.names), ...(o.at ? { at: o.at, limit: 0 } : o.n !== undefined ? { limit: o.n } : {}), ...(o.leave && !o.at ? { leave: true } : {}) });
      await job.run(deps(0), cancelled);
      const r = job.result();
      // Track RF12 (W3): a furnace filled and gone from is the bot's own output (held); a collect there takes it
      if (r.reason === 'left' && r.cook?.furnace) leftIn = { at: { ...r.cook.furnace }, readyAt: Date.now() + (r.cook.readyTicks ?? 0) * 50, ...(r.cook.input ? { item: r.cook.input.name, n: r.cook.input.count } : {}) };
      else if (o.at && leftIn && same(leftIn.at, o.at) && !cancelled()) leftIn = undefined;
      if (!cancelled()) keepLeft(r);
      return r;
    },
  };
  controls.set(d.task, control);

  // the food job's cook step (after a hunt, or the owner's !cook): a furnace where none is, when the rule allows it
  food.d.ensureFurnace = async (cancelled, typed) => {
    if (!d.settings.get('cookFurnace')) return false;
    // (the cook looks within 16: a furnace remembered farther off is no furnace for it)
    if ((!typed && cooker.furnaces(32, true).length > 0) || near().length > 0) return true;
    const h = home();
    const me = mobility.loop.state.pos;
    if (!typed && h && Math.hypot(h.x - me.x, h.z - me.z) > HOME_RETURN_NEAR) return false; // a hunt far from home: the raw food is kept
    const job = new SmeltJob({ kind: 'furnace' });
    await job.run(deps(typed ? 0 : FURNACE_KEEP_COBBLE, false), cancelled);
    const r = job.result();
    log.info(`food: ${furnaceLine(r)}`);
    return r.ok;
  };
  // Track RF62 (Realm check 58): the cook near home by the smelter's cooker rules (FoodDeps.smeltCook): its own cooker
  // (standing, else set down by the split's spot rules and picked up after; a smoker before a furnace), split over its own
  // cookers past 8 items, the fuel out of the home chests, others' cookers only when no own one can be had
  food.d.smeltCook = (o) => {
    if (!cookNearHome()) return undefined;
    const have = rawFoodCounts(world.inventory.slots);
    if (have.size === 0) return undefined;
    const job = new SmeltJob({ kind: 'smelt', inputs: rawFoodCounts, split: true, have, cook: { place: d.settings.get('cookFurnace') } });
    const sd = deps(o.typed ? 0 : FURNACE_KEEP_COBBLE, false);
    return {
      run: async (cancelled) => {
        // (the raw food, its fuel and the cookers are the cook's own while it runs: the unload never stores them)
        const release = claimItems(d.task, [...have.keys(), ...SMELT_CLAIMS]);
        try {
          return await job.run(sd, cancelled);
        } finally {
          release();
        }
      },
      result: () => {
        const r = job.result();
        const cook: CookResult = r.cook ?? { ok: false, reason: r.reason === 'no_fuel' ? 'no_fuel' : r.furnace && !r.furnace.ok ? 'no_furnace' : 'nothing_to_cook', cooked: {}, fuel: {}, ticks: 0 };
        return { cook, line: smeltLine(r, true) };
      },
      line: () => job.line(sd).replace(/^smelt(?=\b)/, 'cook').replace(/my furnaces?/, 'my cookers'),
    };
  };
  food.d.fuelHome = () => (homeLoose((x) => x === 'coal' || x === 'charcoal')?.size ?? 0) > 0;
  food.d.cookPlan = () => {
    if (!cookNearHome()) return undefined;
    const have = rawFoodCounts(world.inventory.slots);
    const n = [...have.values()].reduce((a, b) => a + b, 0);
    if (n === 0) return undefined;
    const names = [...have.keys()];
    // Track RF63 (Realm check 59): planned with the fuel the cook takes out of the home chests first (the line said `a
    // furnace of mine ..., about 2 min` from a plan with no fuel carried; the run split over 2 in 80 s)
    const sw = d.settings.get('cookFurnace') ? smelter.planWhy(have, n, { fuel: plannedFuel(n) }) : {};
    // Track RF64 (Realm check 60: `about 60 s` for a cook of 81 s: the fuel's take, the cooker's set-down and pick-up and
    // their walks, 19 s, were not counted): the take out of the home chests (SMELT_FETCH_S) and a cooker of its own
    // (SPLIT_SETUP_S) in the estimate
    const fetchS = plannedFuel(n).size > 0 ? SMELT_FETCH_S : 0;
    if (sw.plan) return `in ${planWords(sw.plan)}, ${smeltEta(n, sw.plan.kinds, true, fetchS)}`;
    const own = ownCookerFor(names);
    if (own) return `in my ${own.block.replace(/_/g, ' ')} at ${fmt(own.p)}, ${smeltEta(n, [own.block], false, fetchS)}`;
    if (!d.settings.get('cookFurnace')) return `in a free furnace or smoker near home, ${smeltEta(n, [FURNACE], false, fetchS)}`;
    const smoker = names.every((x) => cookerTakes('smoker', x)) && (carried(world.inventory.slots, 'smoker') > 0 || (homeCookers()?.get('smoker') ?? 0) > 0);
    return `in a ${smoker ? 'smoker' : 'furnace'} of mine set down near home and picked up after, ${smeltEta(n, [smoker ? 'smoker' : FURNACE], false, SPLIT_SETUP_S + fetchS)}`;
  };
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    food.d.ensureFurnace = undefined;
    food.d.smeltCook = undefined;
    food.d.fuelHome = undefined;
    food.d.cookPlan = undefined;
    stop();
  };

  d.chat.register({
    name: 'furnace',
    group: 'work',
    example: '!furnace',
    auto: 'the cooker sets one down when raw food waits and none stands near (cookFurnace); !get furnace and !get kit iron run it as a step',
    help: '[status] (set a furnace down where I cook and smelt: within 16 blocks of home, or here without a home; crafted from 8 cobblestone when I carry none)',
    run: ({ args, reply }) => {
      const a = (args[0] ?? '').toLowerCase();
      if (a === 'status') {
        const list = near();
        reply(list.length ? `furnace: ${list.length} where I cook (${list.slice(0, 4).map(fmt).join(', ')})${home() ? ' within 16 of home' : ' within 16 of me'}` : `furnace: none within 16 blocks of ${home() ? 'home' : 'me'}; ${furnacesCarried(world.inventory.slots)} carried`);
        return;
      }
      if (args.length > 0) return reply('usage: !furnace [status]');
      const there = near()[0];
      if (there) return reply(`furnace: one stands at ${fmt(there)} already`);
      reply(`furnace: ${furnacesCarried(world.inventory.slots) > 0 ? 'placing the one I carry' : 'crafting one from 8 cobblestone'}${home() ? ' by home' : ' here'}${processes.paused ? ' (held: !resume)' : ''}`);
      void control.start('furnace').result.then((r) => reply(furnaceLine(r), END_LINE));
    },
  });

  d.chat.register({
    name: 'smelt',
    group: 'work',
    example: '!smelt iron 9',
    auto: '!get iron_ingot, !get iron_pickaxe and !get kit iron run it as a step',
    help: '[item] [n] (smelt the raw iron, gold, copper, sand or raw food I carry, or n of one, in the furnace where I cook; one is set down first when none stands there; I wait by it. More than 8 items: up to smeltCookers furnaces, blast furnaces or smokers of my own, set down near home and picked up at the end)',
    run: ({ args, reply }) => {
      const p = parseSmeltArgs(args);
      if ('error' in p) return reply(`usage: !smelt [item] [n] (${p.error})`);
      const have = inputsFor(p.names)(world.inventory.slots);
      const total = [...have.values()].reduce((a, b) => a + b, 0);
      // Track RF57: an input named and not all carried: the rest out of the home chests (at home)
      const fromHome = p.names ? smeltFromHome(total, p.n, homeInputs(p.names)) : 0;
      if (total === 0 && fromHome <= 0) {
        const stored = p.names ? homeInputs(p.names, false) : 0;
        return reply(`smelt: nothing to smelt (${p.names ? `no ${p.names.join(' or ')} carried` : 'no raw iron, gold, copper or sand carried'}${stored > 0 && p.names ? `; ${stored} in the chests at home: ask me there, or !bring ${p.names[0]} ${Math.min(stored, MAX_SMELT)}` : ''})`);
      }
      const n = fromHome > 0 ? total + fromHome : Math.min(p.n ?? total, total, MAX_SMELT);
      const from = { ...mobility.loop.state.pos };
      const end = (r: SmeltJobResult): void => {
        reply(smeltLine(r), END_LINE);
        if (smeltWalksHome({ from, end: mobility.loop.state.pos, home: home(), reason: r.reason })) void pve.returnHome('smelt', { ifIdle: true, timeoutTicks: 6000 });
      };
      const held = processes.paused ? ' (held: !resume)' : '';
      if (fromHome > 0 && p.names) {
        // (the cookers are chosen once the input is carried: the take may bring the fuel too)
        // (Track RF58: the estimate plans the cookers as if the input were carried)
        const guess = smelter.planWhy(new Map([[p.names[0]!, n]]), n, { fuel: plannedFuel(n) }).plan;
        reply(`smelting ${n} ${p.names[0]}: ${total > 0 ? `${total} carried and ` : ''}${fromHome} out of the chests at home first, ${smeltHomeEta(n, guess?.kinds)}${held}`);
        void control.start('smelt', p.names, n, n).result.then(end);
        return;
      }
      // Track SM2: more than 8 items: the bot's own cookers, side by side (Track RF37: else why one furnace)
      const sw = smelter.planWhy(have, n, { fuel: plannedFuel(n) }); // (Track RF63: with the fuel the job takes from home)
      const split = sw.plan;
      if (split) {
        const stocked = (split.stock ?? []).reduce((a, s) => a + s.fetch, 0);
        reply(`smelting ${n} ${[...have.keys()].join(', ')} in ${planWords(split)}, ${smeltEta(n, split.kinds, true)}${stocked ? `; ${plural(stocked, 'cooker')} out of the chests at home` : ''}${held}`);
        void control.start('smelt', p.names ? [...have.keys()] : undefined, n).result.then(end);
        return;
      }
      const there = furnaces()[0];
      // Track SB1: the cooker the smelt starts in (a blast furnace standing there before the furnace)
      const fast = there ? cooker.furnaces(16, false, [...have.keys()][0]).find((q) => (world.blockAt(q)?.name ?? '').endsWith('blast_furnace')) : undefined;
      const start = fast ?? there;
      reply(`smelting ${n} ${[...have.keys()].join(', ')}${start ? ` in the ${fast ? 'blast furnace' : 'furnace'} at ${fmt(start)}` : '; setting a furnace down first'}, ${smeltEta(n, [fast ? 'blast_furnace' : FURNACE], false)}${sw.why ? ` (one furnace: ${sw.why})` : ''}${held}`);
      void control.start('smelt', p.names ? [...have.keys()] : undefined, n).result.then(end);
    },
  });
  return control;
}
