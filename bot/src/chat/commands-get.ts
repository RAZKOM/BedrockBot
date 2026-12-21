// `!get <item> [n]` (docs/get.md), owner-only like every command: one front door
// to gathering, mining, hunting and farming. The catalog (skills/items/catalog.ts) says how an item
// is got; the command runs the existing command for it as the owner (`!gather 16`, `!mine coal_ore 8`,
// `!food 6`, `!kill spider 6`, `!farm`), so the processes, their replies and !stop work as before:
//
//   !get <item> [n] | [n] <item>    getting 16 oak_log: gathering wood    (then the command's own replies)
//   !get stop                       stops whichever job `!get` started (or any gather / mine / food / farm)
//   !get status                     get: 4 coal via !mine coal_ore 4: mine coal_ore 2/4 (dig, 0 skipped); stash: ...
//   !get bread                      get: I do not know how to get bread; I can get: wood (...), ores (...), ...
//   !get iron 8 coal 16             several ores in one trip (`!mine iron_ore 8 coal_ore 16`)
//   !get ores 32                    every ore kind, 32 blocks in all (`!mine ores 32`)
//   !get bow | arrow [n]            Track BK1: the bow's kit out of the carried boxes and the home chests first
//                                   (`getting 1 bow: from the chests at home (51 there)`, the best bow by the bow
//                                   choice's ranking); what they lack is crafted as before (the obtain job)
//
// Farming runs one round of the field around the bot (until nothing is left to do), or until n of
// that crop were harvested, then the farm process is stopped. The stash step (skills/container/
// stash.ts) is built here once per bot on the task's shared Containers and registered for the work
// processes (mine and food find it through the ProcessManager, the gather task gets it set); a
// control change of the manager (guard, flee, night, a new command) cancels a running stash step.
import type { Containers } from '../world/containers.ts';
import type { Logger } from '../log.ts';
import { setStash, Stash, stashFor, stepLine } from '../skills/container/stash.ts';
import { heldBySave } from '../skills/test/guard.ts';
import { throwAway, throwDeps } from '../skills/inventory/thrown.ts';
import { breakBlocker } from '../skills/nav/actions.ts';
import { DEFAULT_COUNTS, lookup, lookupMulti, parseGetArgs, unknownReply, type Lookup } from '../skills/items/catalog.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import type { Process, ProcessManager } from '../tasks/process/manager.ts';
import { MineProcess } from '../tasks/process/mine.ts';
import { FarmProcess } from '../tasks/process/farm.ts';
import type { ChatLine } from '../core/text.ts';
import { END_LINE, type TagLike } from '../core/levels.ts';
import { survivalKitOf } from './commands-survival.ts';
import { smeltInputsOf } from '../skills/food/smelt.ts';
import { CHAT_END_BYTES, cutWords, endLines, plural, wireSize } from '../core/style.ts';
import { sourceRecords } from '../skills/home/bring.ts';
import type { ChestRecord } from '../world/cache/chests.ts';
import type { ItemStack } from '../world/types.ts';
import { durabilityLeft, maxDurability } from '../skills/survival/tools.ts';


/** The processes `!get` may start (by the command it runs). */
export const GET_PROCESSES: Record<string, string> = { gather: 'gather', mine: 'mine', food: 'food', kill: 'kill', farm: 'farm' };
/** Track BK1: the items `!get` takes from the carried boxes and the home chests before it makes them (the bow's kit). */
export const GET_STOCK_ITEMS: Readonly<Record<string, string>> = { bow: 'bow', bows: 'bow', arrow: 'arrow', arrows: 'arrow' };
/** Track BK1: `!get arrow` with no count takes up to this many in all (a stack: the bow's ARROW_KEEP). */
export const GET_ARROWS_DEFAULT = 64;
/**
 * Track RF42 (Realm check 40, decision 0040 addendum): within this many blocks of home (across) every `!get` of one item
 * takes it from the chests at home first; farther off the item is made where the bot is, as before (the bow's kit
 * keeps its own rule: from anywhere).
 */
export const GET_HOME_NEAR = 64;

/**
 * Track RF42: of a piece of gear, what the chests at home hold loose by the chest memory (read, reachable containers):
 * `plain`, with no enchantment (what a plain `!get` takes), and `enchanted` (`ChestRecord.enchanted`, never taken by
 * `!get`). A record read before its enchantments were kept counts all as plain (the take reads them at the chest).
 * Track RF59 (Realm check 55): with `ok` (the wear rule on the uses left), a plain piece whose uses were read
 * (`ChestRecord.gearLeft`) and that the rule calls worn is not counted but listed (`worn`): `!get iron_shovel 1` said
 * `from the chests at home (1 there)` for a 10/250 shovel it then left in the chest.
 */
export function homeGearCounts(records: readonly ChestRecord[], item: string, ok?: (left: number) => boolean): { plain: number; enchanted: number; worn: WornSeen[] } {
  let plain = 0;
  let enchanted = 0;
  const worn: WornSeen[] = [];
  const max = maxDurability(item) ?? 0;
  for (const r of sourceRecords(records)) {
    const all = r.contents[item] ?? 0;
    const e = Math.min(all, r.enchanted?.[item] ?? 0);
    const lefts = r.gearLeft?.[item];
    // (uses known for every plain piece: the worn ones out; else all count, the take reads them at the chest)
    if (ok && lefts?.length === all - e) {
      for (const left of lefts) {
        if (ok(left)) plain++;
        else worn.push({ left, max });
      }
    } else plain += all - e;
    enchanted += e;
  }
  return { plain, enchanted, worn };
}

/**
 * Track RF58 (Realm check 54): what a `!get` says before it makes an item the home chests hold but a build keeps (a
 * stopped build with cells left: commands-home.ts getKept, RF42): on the Realm `!get glass 2` with 112 glass at home
 * held for the stopped house went straight to `!mine sand 2` and failed, never saying the glass was there.
 */
export function keptLine(item: string, kept: number, n: number): string {
  const bring = `!bring ${item} ${n}`;
  return `get ${item}: the ${kept} at home ${kept === 1 ? 'is' : 'are'} kept for the stopped build (!build resume uses ${kept === 1 ? 'it' : 'them'}; ${bring} takes ${n === 1 ? 'one' : n} anyway); I get ${n} another way`;
}

/**
 * Track RF59 (Realm check 55): a `!get` whose walk to the chests at home found the start shut in ends with the words, the
 * shut-in why first (`get glass: I am shut in at x y z: no way out without digging; 2 short`); no gather, mine or craft
 * runs from the same pocket.
 */
export function shutGetLine(item: string, got: number, rest: number, why: string | undefined): string {
  return `get ${item}: ${why ?? 'I am shut in: no way out without digging'}${got > 0 ? `; took ${got}` : ''}; ${rest} short`;
}

/**
 * Track RF61 (Realm check 57): the game chat's form of shutGetLine, the shortfall kept: the cut at the first `; ` (style.ts
 * chatShort) left `get glass: I am shut in at x y z: no way out without digging` (the verbose copy had `(49 places to
 * stand); 2 short`). The places to stand go first, then an iron door's own words (`shut in by the iron door at x y z`),
 * then the cell; the first form that fits CHAT_END_BYTES.
 */
export function shutGetShort(item: string, got: number, rest: number, why: string | undefined): string {
  const tail = `${got > 0 ? `; took ${got}` : ''}; ${rest} short`;
  const w = (why ?? 'I am shut in: no way out without digging').replace(/ \(\d+ places to stand\)/, '');
  const door = /the iron door at (-?\d+ -?\d+ -?\d+)/.exec(w)?.[1];
  const at = /shut in at (-?\d+ -?\d+ -?\d+)/.exec(w)?.[1];
  const forms = [`get ${item}: ${w}${tail}`, ...(door ? [`get ${item}: shut in by the iron door at ${door}${tail}`] : []), ...(at ? [`get ${item}: shut in at ${at}${tail}`] : []), `get ${item}: shut in${tail}`];
  return forms.find((f) => wireSize(f) <= CHAT_END_BYTES) ?? forms[forms.length - 1]!;
}

/** Track RF58: a piece of gear the take left in its chest as worn (`gearPick`): its uses left and its maximum. */
export interface WornSeen {
  left: number;
  max: number;
}

/**
 * Track RF58 (Realm check 54): which stacks a `!get` of gear takes at the chest (logistics.ts WithdrawRequest `pick`):
 * the piece named, plain (no enchantment: an enchanted piece at home is the owner's), and not worn by the survival
 * kit's rule (`toolOk`: more than `toolWearLimit` uses left, a Mending piece more than its mending reserve), the most
 * uses left first. On the Realm `!get iron_shovel 1` with an 8/250 shovel carried took a 10/250 one from home, which the
 * kit's own rule (`left > limit`) refuses to dig with: the take had the plain rule and the rank only. Every worn piece
 * the pick turns down goes into `seen` (the end line's why, `wornWhy`).
 */
export function gearPick(item: string, toolOk: (st: ItemStack) => boolean, seen: WornSeen[]): { accept: (st: ItemStack) => boolean; rank: (st: ItemStack) => number; chest: (r: ChestRecord) => number; skip: (r: ChestRecord) => boolean; looseOnly: true } {
  const plain = (st: ItemStack): boolean => !(st.enchants ?? []).some((e) => (e.lvl ?? 1) > 0);
  const plainIn = (r: ChestRecord): number => Math.max(0, (r.contents[item] ?? 0) - (r.enchanted?.[item] ?? 0));
  return {
    accept: (st) => {
      if (st.name.replace(/^minecraft:/, '') !== item || !plain(st)) return false;
      if (toolOk(st)) return true;
      const max = maxDurability(st.name) ?? 0;
      for (let i = 0; i < Math.max(1, st.count); i++) seen.push({ left: durabilityLeft(st) ?? 0, max });
      return false;
    },
    rank: (st) => -(st.damage ?? 0),
    chest: plainIn,
    skip: (r) => plainIn(r) <= 0,
    looseOnly: true,
  };
}

/**
 * Track RF58: why a `!get` of gear took fewer than asked when the chests' pieces were worn (`gearPick`'s `seen`): `the
 * iron_shovel at home is worn (10/250 uses left; toolWearLimit 10)`, `the 2 iron_shovel at home are worn (10/250, 4/250
 * uses left; ...)`; undefined when none was turned down as worn.
 */
export function wornWhy(item: string, seen: readonly WornSeen[], limit: number): string | undefined {
  if (!seen.length) return undefined;
  const uses = [...seen].sort((a, b) => b.left - a.left).slice(0, 3).map((s) => `${s.left}/${s.max}`);
  const more = seen.length > 3 ? ', ...' : '';
  return seen.length === 1 ? `the ${item} at home is worn (${uses[0]} uses left; toolWearLimit ${limit})` : `the ${seen.length} ${item} at home are worn (${uses.join(', ')}${more} uses left; toolWearLimit ${limit})`;
}

/**
 * Track RF44 (Realm check 41): what the start line says the chests at home hold: the loose stock, the boxed apart
 * (`242 there, 5 192 more in boxes`). Before, `(5434 there)` counted 5 192 ingots inside shulker boxes as there.
 */
export function homeThere(home: number, boxed: number): string {
  const loose = Math.max(0, home - boxed);
  const n = (x: number): string => String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  if (boxed <= 0) return `${n(home)} there`;
  return loose > 0 ? `${n(loose)} there, ${n(boxed)} more in boxes` : `${n(boxed)} there in boxes`;
}

/**
 * Track RF44: the loose stock of the chests at home a `!get` may take for a craft's ingredients, by item: no shulker box,
 * no kind `skip` names (a build keeps it), and of gear (`gear` true: a tool, a weapon, armour) the plain pieces only (the
 * stock step's rules). Inside boxes is not counted: the chain takes from what lies loose.
 */
export function homeLooseCounts(records: readonly ChestRecord[], skip: (item: string) => boolean, gear: (item: string) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of sourceRecords(records)) {
    for (const [item, all] of Object.entries(r.contents)) {
      if (all <= 0 || item.endsWith('shulker_box') || skip(item)) continue;
      const n = gear(item) ? Math.max(0, all - (r.enchanted?.[item] ?? 0)) : all;
      if (n > 0) out.set(item, (out.get(item) ?? 0) + n);
    }
  }
  return out;
}

/** Track RF42: how a `!get` makes what the chests at home did not give (the words of the start line). */
const MADE: Readonly<Record<string, string>> = { gather: 'gathered', mine: 'mined', hunt: 'hunted', farm: 'farmed' };

/**
 * Track RF42: the stored item one `!get` names, and how it is made when the chests lack it: the catalog's item for a
 * gathered, mined, hunted or farmed kind (`!get iron` is raw iron; not `logs` or `food`, any of several kinds; not a
 * farm's round with no count), else the name itself (`white_bed` is `bed`: the obtain job's craft or smelt, or nothing;
 * a smelted item is itself, `iron_ingot` never raw iron, as `!get` smelts it).
 * `dflt`: a catalog kind's default count (that many more); a made item with no count wants one carried.
 */
export function stockItemOf(name: string, count: number | undefined): { item: string; dflt: number | undefined; made: string } | undefined {
  const n = name.toLowerCase().replace(/^minecraft:/, '');
  if (!n || n === 'kit') return undefined;
  if (smeltInputsOf(n)) return { item: n, dflt: undefined, made: 'made' };
  const f = lookup(n, count);
  if (f.strategy === 'unknown') return { item: /^[a-z_]+_bed$/.test(n) ? 'bed' : n, dflt: undefined, made: 'made' };
  if (f.item === 'logs' || f.item === 'food' || (f.strategy === 'farm' && f.count === 0) || !/^[a-z0-9_]+$/.test(f.item)) return undefined;
  return { item: f.item, dflt: count === undefined ? f.count : undefined, made: MADE[f.strategy] ?? 'made' };
}

/**
 * Track BK1: the source of the stock step (chat/commands-home.ts wires it on the task's Supply): what is carried loose
 * and what the carried boxes and the home chests hold, and the take as a user process.
 */
export interface GetStock {
  /**
   * Track RF42: for any other item, `home` counts what a `!get` may take there: none farther than GET_HOME_NEAR from home
   * or of a kind a build keeps; of gear (a tool, a weapon, armour) only the plain pieces lying loose, `enchanted` the
   * enchanted ones there (a plain `!get` never takes those: `!bring` does); `worn`: pieces of it worn.
   */
  have(item: string): { loose: number; boxes: number; home: number; enchanted?: number; worn?: number; homeBoxed?: number; kept?: number; homeWorn?: string };
  /**
   * `n` more of `item` loose (the carried boxes first, then the home chests; a bow: one that is not worn from the home
   * chests first, then the best there is by that route: Track BK2).
   */
  take(item: string, n: number): { process: Process; done: Promise<{ got: number; what?: string; why?: string; shut?: true } | undefined> };
  /**
   * Track RF44: the loose stock of the chests at home a craft's ingredients may come from (homeLooseCounts), by item;
   * empty farther than GET_HOME_NEAR from home.
   */
  homeLoose?(): ReadonlyMap<string, number>;
}

/** Farm: how often the round / crop count is checked (ms). */
const FARM_CHECK_MS = 1000;

export interface GetExtra {
  /** The afk task's shared Containers (the stash step counts its round trips on it). */
  containers?: Containers | undefined;
  /** Logger for the stash and get lines. */
  logger?: Logger | undefined;
}

type Found = Extract<Lookup, { command: string }>;

export interface GetJob {
  item: Found;
  /** `mine coal_ore 4` */
  command: string;
  process: Process | undefined;
  startedAt: number;
  timer?: ReturnType<typeof setInterval> | undefined;
}

/** `getting 16 oak_log: gathering wood (any log kind counts)` */
export function startLine(f: Found): string {
  const what = f.strategy === 'farm' && f.count === 0 ? f.item : `${f.count} ${f.item}`;
  const how = f.strategy === 'farm' && f.count === 0 ? `${f.doing} (one round of the field)` : f.doing;
  return `getting ${what}: ${how}${f.note ? ` (${f.note})` : ''}`;
}

/**
 * Track RF4: the item a one-kind mine names at its end (`mine cobblestone: 64/64 done`, not `mine stone`): the catalog's
 * item when it is not the block mined and is what is counted (flint and snow count the blocks dug: their block is named).
 */
export function asked(f: Found, multi = false): string | undefined {
  if (multi || f.strategy !== 'mine' || f.note || !f.target || f.target === 'ores' || f.item === f.target) return undefined;
  return f.item;
}

/**
 * Track RF52 (Realm check 48): a `!get` job's end line. It is the job's one end line, so it goes at the quiet level,
 * failed or not (a failure went at the normal level: a command typed on the panel got its end into the game only
 * through the job alerts' `reached no one` line), a failure with the alert priority; past CHAT_END_BYTES the chat gets
 * the short form and the panel and the log the whole line (core/style.ts endLines).
 */
export function sayEnd(reply: (m: string, tag?: TagLike) => void, line: string, short: string | undefined, failed: boolean): void {
  const e = endLines(line, short);
  if (e.full !== undefined) reply(e.full, 'verbose');
  reply(e.chat, failed ? { level: 'quiet', priority: 'alert' } : 'quiet');
}

/** Everything `!get` needs from the bot, faked in the unit tests. */
export interface GetHost {
  /** Run a chat command as the owner who typed `line` (`mine coal_ore 4`, no prefix). */
  dispatch(line: ChatLine, command: string): void;
  processes: Pick<ProcessManager, 'userProcesses' | 'stop' | 'find'>;
  stash?: Stash | undefined;
}

export class GetController {
  private readonly h: GetHost;
  job: GetJob | undefined;
  /** `getting 16 iron: the chests hold 128 (!bring iron 16 fetches it)` when the chests already hold enough (set by commands-bring.ts; `!get` still makes new ones). */
  stockHint: ((f: Found, typed: string) => string | undefined) | undefined;
  /**
   * items the catalog does not know but a recipe makes (`stone_pickaxe`, `bed`) and `!get kit`: the obtain
   * job (chat/commands-kit.ts). Returns false when it does not take the item (the catalog's reply then).
   */
  obtain: { run(line: ChatLine, name: string, n: number | undefined, reply: (m: string, tag?: TagLike) => void): boolean; stop(): string | undefined; status(): string | undefined; last?(): { line: string; at: number } | undefined } | undefined;

  /** Track BK1: the bow's kit from the stock first (undefined: `!get` never takes from a chest). */
  stock: GetStock | undefined;
  /**
   * Track NP1: `!get obsidian` by water on still lava (chat/commands-portal-build.ts, the setting `obsidianFromLava`):
   * the process it started, or false when the route does not apply (the mine then, as before). Track RF32: `mine(rest)`
   * mines the rest when the route ends short (the miner, never the lava route again).
   */
  lava: { run(n: number, reply: (m: string, tag?: TagLike) => void, mine?: (rest: number) => void): Process | false } | undefined;
  /** Track RF32: the miner's `!get obsidian` for what the lava route did not get (no lava route then). */
  private noLava = false;
  /** Track RF42: the rest of a take from home goes to the maker's route (no home step then). */
  private noStock = false;
  /** Track NP1: the lava route's process (`!get stop`, `!get status`). */
  private lavaProc: Process | undefined;
  /**
   * Track EC1 (decision 0175): `!get ender_chest [n]`: crafted from 8 obsidian and an eye of ender each, out of the inventory,
   * the carried boxes and the chests at home (chat/commands-home.ts); an error line when they hold too little. Only when
   * asked: nothing else ever crafts an ender chest or uses an eye of ender.
   */
  enderChest: ((n: number) => { process: Process; from: string; done: Promise<{ got: number; why?: string } | undefined> } | { error: string }) | undefined;
  /**
   * Track EV1 (decision 0176): `!get silk_touch_pickaxe`: a Silk Touch book out of the chests at home on a diamond
   * pickaxe at an anvil (chat/commands-vault.ts, tasks/process/silk.ts); an error line when no book can be there.
   * Track ST1: with no Silk Touch book at home, Silk Touch at an enchanting table (tasks/process/silk-table.ts): `start`
   * is its plan line (what it makes and what it spends), said before anything moves; `from` the status's words.
   * Track RF53: `have`, one is carried: the answer, and nothing starts (before: the anvil plan's start line, then `I carry
   * one already`).
   */
  silkPickaxe: (() => { process: Process; done: Promise<{ ok: boolean; line: string; short?: string } | undefined>; start?: string; from?: string } | { error: string } | { have: string }) | undefined;
  /** Track BK1: the stock step running (`!get stop`, `!get status`). */
  stockJob: { item: string; n: number; from: string; process: Process; startedAt: number } | undefined;

  constructor(h: GetHost) {
    this.h = h;
  }

  /**
   * Track BK1: `!get bow` / `!get arrow` out of the carried boxes and the home chests when they hold some; what they lack
   * goes to the obtain job (a craft) after. False: not taken here (another item, nothing stored, enough carried).
   */
  private runStock(line: ChatLine, name: string, count: number | undefined, reply: (m: string, tag?: TagLike) => void): boolean {
    const item = GET_STOCK_ITEMS[name];
    const src = this.stock;
    if (!item || !src) return false;
    const h = src.have(item);
    const n = count ?? Math.max(0, (item === 'arrow' ? GET_ARROWS_DEFAULT : 1) - h.loose);
    if (n <= 0 || h.boxes + h.home <= 0) return false;
    const take = Math.min(n, h.boxes + h.home);
    const boxes = h.boxes > 0 ? 'a carried box' : '';
    const home = h.home > 0 ? `the chests at home (${h.home} there)` : '';
    // (Track BK2: a bow from home first, one that is not worn: a box gives any)
    const from = (item === 'bow' ? [home, boxes] : [boxes, home]).filter(Boolean).join(', then ');
    this.obtain?.stop();
    this.stopStock();
    this.clearJob();
    reply(`getting ${n} ${item}: from ${from}${take < n ? `; ${n - take} more crafted after` : ''}`);
    const t = src.take(item, take);
    const job = { item, n, from, process: t.process, startedAt: Date.now() };
    this.stockJob = job;
    void t.done.then((r) => {
      if (this.stockJob === job) this.stockJob = undefined;
      if (!r) return; // stopped: `!get stop` said so
      const got = Math.max(0, r.got);
      const words = got > 0 ? `took ${got} ${item}${r.what ? ` (${r.what})` : ''}` : `took no ${item}${r.why ? ` (${r.why})` : ''}`;
      const rest = n - got;
      if (r.shut) return sayEnd(reply, shutGetLine(item, got, rest, r.why), shutGetShort(item, got, rest, r.why), true); // (Track RF59; Track RF61: the short keeps the shortfall)
      if (rest > 0 && this.obtain) {
        reply(`get ${item}: ${words}; ${rest} more to make`, 'quiet');
        if (this.obtain.run(line, item, rest, reply)) return;
      }
      sayEnd(reply, `get ${item}: ${words}${rest > 0 ? `; ${rest} short` : ''}`, undefined, rest > 0); // Track RF52: an end line is quiet (it reaches the owner)
    });
    return true;
  }

  /**
   * Track RF42 (Realm check 40): one item `!get` names, out of the chests at home (and the carried boxes) first when they
   * hold it; the rest the maker's route makes after (a craft, a gather, a mine, as before). On the Realm `!get
   * iron_leggings 1` felled a birch and dug for iron with plain iron leggings in a chest at home:
   * `!get` took from no chest but for the bow's kit (decision 0040). Gear is taken plain: with only enchanted pieces at
   * home the reply says so and the maker's route makes a plain one (`!bring` takes an enchanted one). False: not taken
   * here (none stored, enough carried, a kind of several, a farm round).
   */
  private runHome(line: ChatLine, name: string, count: number | undefined, reply: (m: string, tag?: TagLike) => void): boolean {
    const src = this.stock;
    const s = this.noStock || !src || GET_STOCK_ITEMS[name] ? undefined : stockItemOf(name, count);
    if (!s || !src) return false;
    const h = src.have(s.item);
    const n = count ?? s.dflt ?? Math.max(0, 1 - h.loose - (h.worn ?? 0));
    if (n <= 0) return false;
    const ench = h.enchanted ?? 0;
    const stored = h.boxes + h.home;
    if (stored <= 0) {
      if (h.kept) reply(keptLine(s.item, h.kept, n)); // (Track RF58: before the maker's route, not instead of it)
      else if (h.homeWorn) reply(`get ${s.item}: ${h.homeWorn}; I get ${n === 1 ? 'a fresh one' : `${n} fresh ones`}`); // (Track RF59: the worn ones by their last read)
      else if (ench > 0) reply(`get ${s.item}: ${ench === 1 ? 'the one' : `the ${ench}`} at home ${ench === 1 ? 'is' : 'are'} enchanted (!bring ${s.item} takes ${ench === 1 ? 'it' : 'one'}); I get ${n === 1 ? 'a plain one' : `${n} plain ones`}`);
      return false;
    }
    const take = Math.min(n, stored);
    const from = [h.boxes > 0 ? 'a carried box' : '', h.home > 0 ? `the chests at home (${homeThere(h.home, h.homeBoxed ?? 0)})` : ''].filter(Boolean).join(', then ');
    this.obtain?.stop();
    this.stopStock();
    this.clearJob();
    reply(`getting ${n} ${s.item}: from ${from}${take < n ? `; ${n - take} more ${s.made} after` : ''}${ench > 0 ? ` (${ench} enchanted there stay)` : ''}`);
    const t = src.take(s.item, take);
    const job = { item: s.item, n, from, process: t.process, startedAt: Date.now() };
    this.stockJob = job;
    void t.done.then((r) => {
      if (this.stockJob === job) this.stockJob = undefined;
      if (!r) return; // stopped: `!get stop` said so
      const got = Math.max(0, r.got);
      const words = got > 0 ? `took ${got} ${s.item}${r.what ? ` (${r.what})` : ''}` : `took no ${s.item}${r.why ? ` (${r.why})` : ''}`;
      const rest = n - got;
      if (rest <= 0) return sayEnd(reply, `get ${s.item}: ${words}`, undefined, false);
      // Track RF59 (Realm check 55): the walk to the chests found the start shut in: the job ends with the words; before,
      // `!get glass 2` from a pocket said `took no glass (the chests at home gave none (no chest with glass reached))`
      // and went on to `!mine sand`, which failed for the same pocket
      if (r.shut) return sayEnd(reply, shutGetLine(s.item, got, rest, r.why), shutGetShort(s.item, got, rest, r.why), true);
      reply(`get ${s.item}: ${words}; ${rest} more to get`, 'quiet');
      this.noStock = true;
      try {
        this.run(line, [name, String(rest)], reply); // (the name as typed: `iron` is mined, `raw_iron` is no catalog word)
      } finally {
        this.noStock = false;
      }
    });
    return true;
  }

  /** Track EV1: `!get silk_touch_pickaxe` (the stock step's job slot: `!get stop`, `!get status`). */
  private runSilk(reply: (m: string, tag?: TagLike) => void): void {
    const r = this.silkPickaxe!();
    if ('error' in r) return reply(r.error, { level: 'normal', priority: 'alert' });
    if ('have' in r) return reply(r.have, END_LINE); // Track RF53: nothing to do, nothing stopped
    this.obtain?.stop();
    this.stopStock();
    this.clearJob();
    reply(r.start ?? 'getting a silk_touch_pickaxe: a Silk Touch book from the chests at home on a diamond pickaxe at the anvil');
    const job = { item: 'silk_touch_pickaxe', n: 1, from: r.from ?? 'a book and an anvil', process: r.process, startedAt: Date.now() };
    this.stockJob = job;
    void r.done.then((x) => {
      if (this.stockJob === job) this.stockJob = undefined;
      if (!x) return;
      sayEnd(reply, x.line, x.short, !x.ok); // Track RF52: a failure's end at the quiet level too (RC48: `reached no one`), short in chat
    });
  }

  /** Track EC1: `!get ender_chest [n]` (the stock step's job slot: `!get stop`, `!get status`). */
  private runEnder(n: number, reply: (m: string, tag?: TagLike) => void): void {
    const r = this.enderChest!(n);
    if ('error' in r) return reply(r.error, { level: 'normal', priority: 'alert' });
    this.obtain?.stop();
    this.stopStock();
    this.clearJob();
    reply(`getting ${n} ender_chest: crafting from ${r.from}`);
    const job = { item: 'ender_chest', n, from: r.from, process: r.process, startedAt: Date.now() };
    this.stockJob = job;
    void r.done.then((x) => {
      if (this.stockJob === job) this.stockJob = undefined;
      if (!x) return;
      sayEnd(reply, x.got >= n ? `get ender_chest: made ${x.got}` : `get ender_chest: made ${x.got} of ${n}${x.why ? ` (${x.why})` : ''}`, undefined, x.got < n);
    });
  }

  /** Track BK1: stop the stock step; its line, or undefined when none runs. */
  private stopStock(): string | undefined {
    const j = this.stockJob;
    this.stockJob = undefined;
    if (!j || j.process.done) return undefined;
    this.h.processes.stop(j.process, 'stopped');
    return `stopped get ${j.item}: from ${j.from}`;
  }

  /** `!get <args>`: the reply (the command it runs then answers for itself); a line's tag goes through (cannot get it: an alert, decision 0164). */
  run(line: ChatLine, args: readonly string[], reply: (m: string, tag?: TagLike) => void): void {
    const a = (args[0] ?? '').toLowerCase();
    if (args.length === 0) return reply('usage: !get <item> [n] | stop | status');
    if (args.length === 1 && a === 'stop') {
      const st = this.stopStock(); // Track BK1
      if (st) return reply(st);
      const o = this.obtain?.stop();
      return reply(o ?? this.stop());
    }
    if (args.length === 1 && a === 'status') {
      const j = this.stockJob; // Track BK1
      if (j && !j.process.done) return reply(`get: ${j.n} ${j.item} from ${j.from} (running ${Math.round((Date.now() - j.startedAt) / 1000)} s)`);
      return reply(this.obtain?.status() ?? this.status());
    }
    const kit = a === 'kit' || (a === 'iron' && args.length === 2 && args[1]!.toLowerCase() === 'kit'); // `!get kit iron`, `!get iron kit`
    if (kit && this.obtain?.run(line, args.map((x) => x.toLowerCase()).join('_'), undefined, reply)) return;
    // Track EV1: a Silk Touch pickaxe from a book at home and an anvil (before the item lookup: no item has that name)
    if (this.silkPickaxe && /^(minecraft:)?silk_?(touch_?)?(pickaxe|pick)$/.test(args.join('_').toLowerCase())) return this.runSilk(reply);
    // several ores with a count each: one `!mine` job, one trip
    const multi = lookupMulti(args);
    if (multi && 'error' in multi) return reply(`usage: !get <item> n <item> n ... (${multi.error})`);
    const p = multi ? undefined : parseGetArgs(args);
    if (p && 'error' in p) return reply(`usage: !get <item> [n] (${p.error})`);
    // Track BK1: the bow's kit from the carried boxes and the home chests before a craft
    if (p && this.runStock(line, p.name.toLowerCase(), p.count, reply)) return;
    const ender = p !== undefined && /^(minecraft:)?ender_?chests?$/.test(p.name.toLowerCase());
    // Track RF42: any other one item from the chests at home first (near home), the rest made after. Track RF57 (Realm
    // check 53): an ender chest too, before its craft (`!get ender_chest` planned a craft with one stocked; only `!bring`
    // got it): the home step's rest comes back here with noStock and is crafted
    if (p && this.runHome(line, ender ? 'ender_chest' : p.name.toLowerCase(), p.count, reply)) return;
    // Track EC1: an ender chest from obsidian and an eye of ender, carried or at home
    if (p && this.enderChest && ender) return this.runEnder(p.count ?? 1, reply);
    // a smelted item (`iron_ingot`, `glass`) is mined or gathered, then smelted: the obtain job's (plain `!get iron` still mines raw iron)
    if (p && smeltInputsOf(p.name) && this.obtain?.run(line, p.name, p.count, reply)) return;
    // Track NP1: obsidian made from still lava when the setting and the kit allow it (else mined)
    if (p && this.lava && !this.noLava && /^obsidians?$/.test(p.name.toLowerCase().replace(/^minecraft:/, ''))) {
      this.obtain?.stop();
      this.stopStock();
      this.clearJob();
      const mine = (rest: number): void => {
        this.noLava = true;
        try {
          this.run(line, ['obsidian', String(rest)], reply);
        } finally {
          this.noLava = false;
        }
      };
      const started = this.lava.run(p.count ?? DEFAULT_COUNTS.mine, reply, mine);
      if (started) {
        this.lavaProc = started;
        return;
      }
    }
    const f: Lookup = multi ? { ...multi.items[0]!, item: multi.items.map((x) => `${x.count} ${x.item}`).join(', '), count: multi.items.reduce((a, x) => a + x.count, 0), command: multi.command, doing: `mining ${multi.items.map((x) => x.target).join(', ')} in one trip` } : lookup(p!.name, p!.count);
    if (f.strategy === 'unknown') {
      if (p && this.obtain?.run(line, p.name, p.count, reply)) return;
      return reply(unknownReply(f.name));
    }
    this.obtain?.stop();
    this.stopStock();
    this.clearJob();
    const hint = p ? this.stockHint?.(f, p.name) : undefined; // a single kind; a multi-kind job has no hint
    const cut = p?.count !== undefined && p.count > f.count ? ` (asked ${p.count}, at most ${f.count})` : ''; // the catalog clamps to the command's maximum
    reply((hint ? `${hint}; ${f.doing} anyway${f.note ? ` (${f.note})` : ''}` : multi ? `getting ${f.item}: ${f.doing}` : startLine(f)) + cut);
    const kind = f.command.split(' ')[0]!;
    const before = new Set(this.h.processes.userProcesses());
    this.h.dispatch(line, f.command);
    const started = this.h.processes.userProcesses().find((x) => !before.has(x) && x.name === GET_PROCESSES[kind]);
    // Track RF4: a mine for another item (`!get cobblestone` mines stone) ends naming the item asked for
    const label = asked(f, !!multi);
    if (label && started instanceof MineProcess) started.askedFor(label);
    // (Track RF13: the crop asked for stays carried: the farm's end puts no seed surplus in its chest)
    if (started instanceof FarmProcess) started.opts.stash = false;
    const job: GetJob = { item: f, command: f.command, process: started, startedAt: Date.now() };
    this.job = job;
    if (f.strategy === 'farm' && started) job.timer = setInterval(() => this.checkFarm(job, reply), FARM_CHECK_MS);
  }

  /** Farm: one round of the field, or n of the crop harvested: stop the farm process. */
  private checkFarm(job: GetJob, reply: (m: string) => void): void {
    const p = job.process;
    const task = (p as unknown as { task?: { state: string; stats: { harvested: number; harvestedByCrop: Record<string, number>; rounds: number }; extra?: { stats: { items: Record<string, number> } } } } | undefined)?.task;
    if (!p || p.done || !task) return this.clearJob(job);
    const st = task.stats;
    // Track FD1: a crop off farmland counts the items picked up (a melon gives 3 to 7 slices), the field's crops the harvests
    const alone = job.item.alone === true;
    const got = alone ? (task.extra?.stats.items[job.item.item] ?? 0) : (st.harvestedByCrop[job.item.target ?? ''] ?? 0);
    const want = job.item.count;
    const enough = want > 0 ? got >= want : task.state === 'waiting' && st.rounds >= 1;
    if (!enough) return;
    this.h.processes.stop(p, 'stopped');
    this.clearJob(job);
    reply(alone ? `get ${job.item.item}: ${got} picked up (${plural(st.harvestedByCrop[job.item.target ?? ''] ?? 0, 'harvest')})` : `get ${job.item.item}: ${got} ${job.item.target ?? ''} harvested (${st.harvested} crops in all)${want > 0 ? '' : ', the field is done'}`);
  }

  private clearJob(job: GetJob | undefined = this.job): void {
    if (job?.timer) clearInterval(job.timer);
    if (job) job.timer = undefined;
  }

  /** The process `!get` started, if it still runs; else any running gather / mine / food / farm. */
  private running(): Process | undefined {
    if (this.lavaProc && !this.lavaProc.done) return this.lavaProc; // Track NP1
    const p = this.job?.process;
    if (p && !p.done) return p;
    const names = new Set(Object.values(GET_PROCESSES));
    return this.h.processes.userProcesses().find((x) => names.has(x.name) && !x.done);
  }

  stop(): string {
    const p = this.running();
    this.clearJob();
    if (!p) return 'get: nothing to stop';
    const line = p.status().line;
    this.h.processes.stop(p, 'stopped');
    return `stopped ${line}`;
  }

  status(): string {
    const p = this.running();
    const s = this.h.stash;
    const last = s?.attempts[s.attempts.length - 1];
    const stash = s ? `; stash: ${s.stats.attempts} attempts (${s.stats.ok} ok, ${s.stats.full} full)${last ? `, last: ${last.steps.map(stepLine).join('; ') || 'nothing to move'}` : ''}` : '';
    // an obtain job that ended after the last plain `!get` is the last (seen: `get: idle (last: 8 oak_log via
    // !gather 8)` right after `get oak_planks: done in 111 s, 3 steps`)
    const ob = this.obtain?.last?.();
    if (!p && ob && (!this.job || ob.at >= this.job.startedAt)) return `get: idle (last: ${cutWords(ob.line, 160)})${stash}`;
    if (!p) return `get: idle${this.job ? ` (last: ${this.job.item.count || ''} ${this.job.item.item} via !${this.job.command})` : ''}${stash}`;
    const job = this.job;
    const j = job?.process === p ? `${job.item.count || ''} ${job.item.item} via !${job.command}: ` : '';
    return `get: ${j}${p.status().line}${stash}`;
  }

  dispose(): void {
    this.clearJob();
  }
}

/** Every controller by task (tests and !status). */
const controllers = new WeakMap<object, GetController>();

export function getControllerOf(task: object): GetController | undefined {
  return controllers.get(task);
}

/**
 * Register `!get` on the afk task (tasks/registry.ts, one line) and build the bot's stash step.
 * Without walking it answers `get needs a task that can walk`.
 */
export function registerGetCommands(d: CommandDeps, extra: GetExtra = {}): GetController | undefined {
  const { processes, mobility: mob } = d;
  if (!processes || !mob) {
    d.chat.register({ name: 'get', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('get')) });
    return undefined;
  }
  const log = extra.logger ?? d.log;
  const world = mob.world;
  const stash =
    stashFor(processes) ??
    new Stash({
      skills: settingsMover(mob.skills, d.settings),
      inventory: world.inventory,
      blockAt: (p) => world.blockAt(p),
      position: () => mob.position(),
      settings: d.settings,
      ...(extra.containers ? { containers: extra.containers } : {}),
      drop: (name, n) => survivalKitOf(d.task)?.drop(name, n) ?? Promise.resolve({ ok: false, dropped: 0, reason: 'no survival kit' }),
      log,
      say: (m) => d.chat.say(m),
      ...(d.pve ? { selectHotbar: (slot: number) => void d.pve!.hotbar.select(slot) } : {}), // the chosen box is the one placed
      toHotbar: (slot) => survivalKitOf(d.task)?.hotbar(slot) ?? Promise.resolve(undefined), // same-coloured boxes: the chosen one into the hotbar
      waitTicks: (n) => mob.loop.waitTicks(n), // a busy junk drop is tried again
      // Track RF49: the box step waits for a bite under way and holds the automatic bite off (BoxBite)
      bite: { busy: () => survivalKitOf(d.task)?.biting ?? false, hold: () => survivalKitOf(d.task)?.holdEat() ?? (() => undefined), waitTicks: (n) => mob.loop.waitTicks(n) },
      // junk thrown away from the job, walked away from; Track RF11: away from where the job walks next (its next work)
      throwAway: (drops) => throwAway({ ...throwDeps(mob, () => survivalKitOf(d.task)?.thrown, drops), goesTo: () => processes.nextWalk?.() }),
      cameBack: (n) => survivalKitOf(d.task)?.thrown?.cameBack(n) ?? false, // picked back up: not thrown again here
      breakBlocker: (p) => breakBlocker(mob.skills.nav.grid, p.x, p.y, p.z, mob.skills.nav.breakRules()), // a mine shaft: dig a cell for the box
      held: () => heldBySave(d.task, 'the stash step'), // no stash while a !test inv save waits
    });
  setStash(processes, stash);
  // a pre-emption (guard, flee, night) or a new command moves control: the stash step stops
  const offControl = processes.onHandover(() => { // Track RF7: before the new holder starts (its walk is not this step's)
    if (stash.busy) stash.cancel();
  });
  const g = d.task.gather?.task;
  if (g) g.stash = { ifFull: (job) => stash.ifFull(job) };
  const c = new GetController({
    dispatch: (line, command) => d.chat.handle({ ...line, body: `${d.chat.prefix}${command}`, message: `${d.chat.prefix}${command}` }),
    processes,
    stash,
  });
  controllers.set(d.task, c);
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    c.dispose();
    offControl();
    stop();
  };
  d.chat.register({
    name: 'get',
    help: '<item> [n] [<item> n ...] | ores n | kit | stop | status (makes wood, ore, stone, food, crops, what a recipe makes; from chests only bows and arrows)',
    tier: 'front', group: 'work', example: '!get wood 16', auto: 'the stash step: a full inventory during a job goes into stashChest, the job chest or a carried shulker box, then junk is dropped',
    run: ({ line, args, reply }) => {
      c.run(line, args, reply);
    },
  });
  log.info('get: !get and the stash step ready');
  return c;
}
