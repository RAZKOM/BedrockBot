// Cooking in a furnace, smoker or blast furnace (docs/dev/food.md "Furnace packets").
// Verified on BDS 1.26.60.6 (bds-food, probe and e2e):
//
//   open    look at the block, inventory_transaction item_use / click_block on it (the chest click of
//           skills/container/chest.ts) -> container_open { window_id: 2 (the next free id),
//           window_type: 'furnace' | 'smoker', coordinates, runtime_entity_id: -1 } + inventory_content
//           for that window: 3 slots, 0 input, 1 fuel, 2 output; container_set_data properties
//           0 cook progress, 1 burn time left, 2 burn duration of the current fuel (furnace: coal 1600,
//           smoker: 800), 3 (0)
//   input   item_stack_request place { source: hotbar|inventory slot, destination:
//           { container_id: 'furnace_ingredient' (smoker: 'smoker_ingredient'), slot: 0 } }
//   fuel    item_stack_request place { destination: { container_id: 'furnace_fuel', slot: 1 } } (both)
//   output  item_stack_request take  { source: { container_id: 'furnace_output', slot: 2 }, destination:
//           an empty or matching hotbar / inventory slot }
//   close   container_close { window_id, window_type, server: false } -> the server's container_close
//           (window_type 'none')
// Every request answered `ok` with the slots' new counts and stack ids; the server also sends
// inventory_slot for the window's slots on every change (one cooked item every 200 ticks in a furnace,
// 100 in a smoker). Main-inventory slots (9..35) work while the furnace window is open (no inventory
// screen needed, as with a chest).
// Track SB1, the blast furnace (BDS 1.26.65.1, bds-home e2e smelt-fast): window_type 'blast_furnace', its input
// `blast_furnace_ingredient`, fuel and output as a furnace's (`furnace_fuel`, `furnace_output`); one raw iron every 100
// ticks; a fuel burns half as long there as in a furnace, so it smelts as many items (the fuel plan counts items alike).
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { BlockInfo, ContainerView, ItemStack, PacketSource, Vec3 } from '../../world/types.ts';
import { clickBlockTransaction, maxStackOf } from '../container/chest.ts';
import { blockCenter, EYE_HEIGHT, faceToward, lookAngles } from '../dig/look.ts';
import type { NavGoal } from '../nav/goals.ts';
import { nearWay } from '../nav/nearway.ts';
import { wireItemOf } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { cookedOf, cookerMachine, findCookers, fuelRank, fuelValue, isCooker, rawFoodCounts, type CookerFinder } from './finder.ts';
import { cookerTakes, smeltedOf, smeltTicksOf } from './smelt.ts';

export const FURNACE_INPUT = 0;
export const FURNACE_FUEL = 1;
export const FURNACE_OUTPUT = 2;
/** fuellings a batch may add after its first once the slot runs empty (a kind each time it runs out). */
export const COOK_REFUELS = 3;
/**
 * Track RF17 (F5): while a batch smelts, what lies in the output is taken this often (ticks): a furnace pays its
 * experience at the take, and a `!mend` smelt of 58 raw copper stood 581 s by the furnace with nothing mended until the
 * last take (and the job could not end when the pieces were mended).
 */
export const COOK_TAKE_TICKS = 1200;
/** Track RF17 (F5): takes of one output at most (a matching stack with room, then another slot, ...). */
const TAKE_SPLITS = 4;
/** Track SB1: cookers one run goes on to after the first (what it does not take: the plain furnace after a blast furnace). */
export const COOK_STAGES = 2;

/** Ticks per item: furnace 200, smoker and blast furnace 100. */
export function cookTicksOf(block: string): number {
  return smeltTicksOf(block);
}

/** The item stack request container id of a cooker's input slot. */
export function inputSlotType(block: string): string {
  return block.includes('smoker') ? 'smoker_ingredient' : block.includes('blast_furnace') ? 'blast_furnace_ingredient' : 'furnace_ingredient';
}

/**
 * Track SB1: cookers in the order a run tries them: the fastest for the input first (a blast furnace for ores, a smoker
 * for food: 100 ticks an item against a furnace's 200), nearest first among those as fast. `lead` (the furnace the job set
 * down or found) goes before every cooker no faster than it, so a blast furnace or smoker standing by is still used.
 */
export function cookerOrder(found: readonly { p: Vec3; ticks: number; dist: number }[], lead?: { p: Vec3; ticks: number }): Vec3[] {
  const sorted = [...found].sort((a, b) => a.ticks - b.ticks || a.dist - b.dist);
  if (!lead) return sorted.map((c) => c.p);
  const rest = sorted.filter((c) => c.p.x !== lead.p.x || c.p.y !== lead.p.y || c.p.z !== lead.p.z);
  const at = rest.findIndex((c) => c.ticks >= lead.ticks);
  const out = rest.map((c) => c.p);
  out.splice(at < 0 ? out.length : at, 0, lead.p);
  return out;
}

export interface FuelPlan {
  /** Inventory slots and counts to put into the fuel slot (all the same item). */
  moves: { slot: number; count: number }[];
  name: string;
  count: number;
  /** Items the planned fuel smelts (with what is already in the fuel slot). */
  covers: number;
}

/**
 * The fuel to add for `items` more items: enough to smelt them all, counting what lies in the fuel
 * slot already. One kind (the slot holds one): of the kinds that can go into the slot (empty, or the same
 * item with room), the best (fuelRank) of those that cover the whole batch alone; when none
 * does, the one that covers most (measured: 3 planks chosen over 2 logs for 6 beef, 4.5 items, the cook
 * ended `no fuel` at 4 of 6 with the logs carried; the rest goes in once the slot is empty: the cooker's
 * second fuelling). Undefined when nothing is needed or nothing fits.
 */
export function planFuel(items: number, slots: readonly (ItemStack | null | undefined)[], inSlot: ItemStack | null | undefined, needed?: (name: string) => number): FuelPlan | undefined {
  const have = inSlot ? inSlot.count * fuelValue(inSlot.name) : 0;
  if (have >= items) return undefined;
  const byName = new Map<string, { slot: number; count: number }[]>();
  for (let i = 0; i < Math.min(slots.length, 36); i++) {
    const it = slots[i];
    if (!it || it.count <= 0 || fuelValue(it.name) <= 0) continue;
    if (inSlot && inSlot.name !== it.name) continue;
    const l = byName.get(it.name) ?? [];
    l.push({ slot: i, count: it.count });
    byName.set(it.name, l);
  }
  const roomOf = (n: string): number => maxStackOf(n) - (inSlot?.count ?? 0);
  const covers = (n: string): number => have + Math.min(roomOf(n), byName.get(n)!.reduce((a, s) => a + s.count, 0)) * fuelValue(n);
  // decision 0144: with `needed` (a running build's cells still to place), a kind the build does not place
  // burns first, then one carried beyond that need, a build's block only when nothing else burns: on a test server a
  // smelt of 3 cobblestone burned the house's last spruce planks (planks are fuel, the coal was parked) and the build
  // stopped `!get spruce_log 1 changed nothing`
  const carried = (n: string): number => byName.get(n)!.reduce((a, s) => a + s.count, 0);
  const all = [...byName.keys()];
  const free = needed ? all.filter((n) => needed(n) <= 0) : all;
  const over = needed ? all.filter((n) => carried(n) > needed(n)) : all;
  const kinds = free.length ? free : over.length ? over : all;
  const ranked = kinds.sort((a, b) => fuelRank(a) - fuelRank(b) || fuelValue(b) - fuelValue(a));
  const name = ranked.find((n) => covers(n) >= items) ?? [...ranked].sort((a, b) => covers(b) - covers(a))[0];
  if (!name) return undefined;
  const value = fuelValue(name);
  const room = roomOf(name);
  let want = Math.min(room, Math.ceil((items - have) / value));
  const moves: { slot: number; count: number }[] = [];
  let count = 0;
  for (const s of byName.get(name)!) {
    if (want <= 0) break;
    const n = Math.min(s.count, want);
    moves.push({ slot: s.slot, count: n });
    want -= n;
    count += n;
  }
  if (count === 0) return undefined;
  return { moves, name, count, covers: have + count * value };
}

// ---- requests ---------------------------------------------------------------------------------------

interface StackResponseLike {
  status: 'ok' | 'error' | number;
  request_id: number;
  containers?: { slot_type: { container_id: string | number }; slots: { slot: number; count: number; item_stack_id?: number }[] }[];
}

export const isOkResponse = (r: { status: unknown }): boolean => r.status === 'ok' || r.status === 0;

export function slotInfo(containerId: string, slot: number, stackId: number | undefined): Record<string, unknown> {
  return { slot_type: { container_id: containerId }, slot, stack_id: stackId ?? 0 };
}

const playerSlotType = (slot: number): string => (slot < 9 ? 'hotbar' : 'inventory');

/**
 * Item stack requests with their own ids (from -200001 down, a range the other senders never reach:
 * world/containers.ts counts from -1, skills/survival/screen.ts from -100001). Containers still
 * applies every ok response to the model.
 */
export class CookRequests {
  private next = -200001;
  private readonly pending = new Map<number, (r: StackResponseLike) => void>();
  private readonly off: () => void;
  private readonly source: Pick<PacketSource, 'on' | 'queue'>;
  private readonly waitTicks: (n: number) => Promise<void>;

  constructor(source: Pick<PacketSource, 'on' | 'queue'>, waitTicks: (n: number) => Promise<void>) {
    this.source = source;
    this.waitTicks = waitTicks;
    this.off = source.on('item_stack_response', (p) => {
      for (const r of (p as unknown as { responses?: StackResponseLike[] }).responses ?? []) {
        const fn = this.pending.get(r.request_id);
        if (fn) {
          this.pending.delete(r.request_id);
          fn(r);
        }
      }
    });
  }

  dispose(): void {
    this.off();
    this.pending.clear();
  }

  async send(action: Record<string, unknown>, timeoutTicks = 40): Promise<StackResponseLike | { status: 'timeout'; request_id: number }> {
    const id = this.next;
    this.next -= 2;
    let got: StackResponseLike | undefined;
    this.pending.set(id, (r) => {
      got = r;
    });
    this.source.queue('item_stack_request', { requests: [{ request_id: id, actions: [action], custom_names: [], cause: 'chat_public' }] });
    for (let i = 0; i < timeoutTicks && !got; i++) await this.waitTicks(1);
    this.pending.delete(id);
    return got ?? { status: 'timeout', request_id: id };
  }
}

// ---- the cooker -------------------------------------------------------------------------------------

export interface CookLoop {
  readonly state: { pos: Vec3; ready: boolean };
  setCommand(c: { yaw?: number; pitch?: number }): void;
  waitTicks(n: number): Promise<void>;
}

export interface CookWorld extends CookerFinder {
  blockAt(p: Vec3): BlockInfo | undefined;
  /** Track SB2: the hopper minecarts near a cooker (`World` has them; none without). */
  readonly entities?: CookerFinder['entities'];
  readonly chunks: { runtimeIdAt(x: number, y: number, z: number): number | undefined };
  readonly inventory: {
    readonly slots: readonly (ItemStack | null)[];
    readonly selected: number;
    window(id: number): ContainerView | undefined;
    setItem(window: number, slot: number, item: ItemStack | null, raw?: ItemV4): void;
  };
}

export interface CookContainers {
  readonly open: { id: number; type: string; pos: Vec3 } | undefined;
  onOpen(fn: (c: { id: number; type: string; pos: Vec3 }) => void): () => void;
  onClose(fn: (id: number, byServer: boolean) => void): () => void;
  close(id: number, type?: string): void;
  /** Track RF55: an open after any bite under way (Containers.opener); without it the click goes at once. */
  opener?<T>(fn: () => Promise<T>): Promise<T>;
}

export interface CookMover {
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
}

export interface CookerDeps {
  source: Pick<PacketSource, 'on' | 'queue'>;
  loop: CookLoop;
  world: CookWorld;
  containers: CookContainers;
  hotbar?: { rawItem(slot: number): ItemV4 | undefined; noteRaw?(slot: number, item: ItemV4 | undefined): void };
  mover: CookMover;
  /** Where furnaces are looked for (within `radius`); the bot's position without a home. */
  home: () => Vec3 | undefined;
  /**
   * tasks/mend-hand.ts: a damaged Mending piece the bot only carries is held while an output is taken (the
   * furnace pays its experience as orbs at the body then). `before` runs before the furnace opens (a piece in the main
   * inventory comes into the hotbar), `take` around each output take, `after` once the furnace is closed.
   */
  mend?: CookMend | undefined;
  /** how many of an item a running build still places (fuel of other kinds burns first). */
  needed?: (name: string) => number;
  log?: Logger;
}

/** the hold around a furnace's output takes (CookerDeps.mend). */
export interface CookMend {
  before(): Promise<unknown>;
  take<T>(handle: unknown, act: () => Promise<T>): Promise<T>;
  after(handle: unknown): Promise<void>;
}

export interface CookOptions {
  /** Furnaces within this radius of home. Default 16. */
  radius?: number;
  /**
   * Furnaces within this many blocks of the bot only, wherever home is (the food job after its hunt: a hunt
   * far from home keeps its raw food instead of walking home to cook it; `!cook` there cooks it later).
   */
  near?: number;
  /** Give up waiting this many ticks after the expected end. Default 200. */
  slackTicks?: number;
  /**
   * `!smelt`: what goes in, name -> count carried (default: the raw food, `rawFoodCounts`). The cookers
   * tried are the ones that take the first of these (`cookerTakes`: a smoker food only, a blast furnace ores only).
   */
  inputs?: (slots: readonly (ItemStack | null)[]) => Map<string, number>;
  /**
   * an input slot holding this is ours to wait out (default: a raw food; with `inputs`, anything a furnace
   * smelts). Anything else: `furnace_busy`.
   */
  accepts?: (name: string) => boolean;
  /** put at most this many items in all (default: everything `inputs` gives). */
  limit?: number;
  /**
   * the furnace of an interrupted run (a flee, a guard fight): tried first, and opened even with nothing left
   * to put in, to wait out the input still in it and take the output.
   */
  at?: Vec3;
  /** a furnace tried first when it is one (the one the job set down), with no other effect. */
  prefer?: Vec3;
  /**
   * Track RF12 (Realm round 11, W3): put the fuel and the input in and go (reason `left`, `readyTicks`): the furnace
   * smelts by itself and the output is taken later (`at`). The mend chore stood 53 s by a 320 s smelt and was pre-empted.
   */
  leave?: boolean;
  /**
   * Track SM2: this cooker only (one of the bot's own a split smelt fills or collects): never another, nor the next stage
   * of the run (COOK_STAGES).
   */
  only?: Vec3;
  /**
   * Track SM2: once its input is smelted and its output taken, the fuel left in the cooker is taken back too (the cooker is
   * picked up next, or stands empty as the bot's own).
   */
  emptyFuel?: boolean;
  /**
   * Track RF62 (Realm check 58): the cook's rules for others' cookers: one seen holding something not the bot's
   * (`foreignAt`) is not walked to again, and after COOK_FOREIGN_MAX such cookers in one run the rest are left alone (the
   * after-fish cook opened 7 of the owner's kitchen furnaces one by one, each holding its own coal blocks).
   */
  skipForeign?: boolean;
  /**
   * Track RF62: each walk to a cooker is a near walk (GotoOptions.maxWay `nearWay`, no digging): the same cook searched 38 s
   * with the dig search and 4x budgets for a furnace 2.4 off.
   */
  nearWalk?: boolean;
}

/** Track RF62: a run with `skipForeign` leaves the other cookers alone after this many held another's things. */
export const COOK_FOREIGN_MAX = 2;

export type CookReason = 'done' | 'left' | 'nothing_to_cook' | 'no_furnace' | 'no_furnace_near' | 'no_fuel' | 'unreachable' | 'open_failed' | 'furnace_busy' | 'drained' | 'request_failed' | 'timeout' | 'interrupted' | 'not_ready';

/** Track SB2: a cooker the run's input left by itself (a hopper or cart under it, out of sight): where, and what went. */
export interface CookDrain {
  at: Vec3;
  block: string;
  /** the input or its output that left the cooker, by name. */
  lost: Record<string, number>;
}

/** Track SB2: `the input left the blast furnace at x y z: something pulls from it (16 raw_iron gone)`. */
export function drainLine(d: CookDrain): string {
  const gone = Object.entries(d.lost).map(([k, v]) => `${v} ${k}`);
  return `the input left the ${d.block.replace(/^lit_/, '').replace(/_/g, ' ')} at ${d.at.x} ${d.at.y} ${d.at.z}: something pulls from it${gone.length ? ` (${gone.join(', ')} gone)` : ''}`;
}

export interface CookResult {
  ok: boolean;
  reason: CookReason;
  /** Cooked items taken out, by name. */
  cooked: Record<string, number>;
  furnace?: Vec3;
  block?: string;
  /** Fuel put in, by name. */
  fuel: Record<string, number>;
  /** items put into the input slot by this run (a limit across a pause counts them). */
  put?: number;
  /** Track RF12 (W3): `left`: ticks until what is in the input slot is smelted. */
  readyTicks?: number;
  /** Track FR8 (W10): `left`: what is in the input slot (the experience its output will pay: a trip's mend offer). */
  input?: { name: string; count: number };
  /**
   * Track RF18 (F5): a run that ended (not `left`) with items still in the furnace, as last seen (the window gone with a
   * lost connection: the last look before it): the input not smelted, the output not taken. Logged at the end; the smelt
   * keeps it as the bot's own furnace output (the next `!mend` takes it first).
   */
  leftIn?: { input?: { name: string; count: number }; output?: { name: string; count: number } };
  /** Track SB2: a cooker the input left by itself in this run (left alone from then on: Cooker.drainedAt). */
  drained?: CookDrain;
  /** Track SM2: fuel taken back out of the cooker at the end (`emptyFuel`), by name: not burned. */
  fuelBack?: Record<string, number>;
  ticks: number;
}

const samePos = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z;
const keyOf = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const SLOT_WORDS = ['input', 'fuel', 'output'] as const;

/**
 * Track SB2: what a cooker holds that the bot did not put there: `3 lava_bucket in its fuel`, or undefined. `mine`: the
 * items the bot put into it (an input's output counts as its own); `own`: the whole cooker is the bot's (the furnace an
 * interrupted run left its input in).
 */
export function foreignIn(slots: readonly (ItemStack | null | undefined)[], mine: ReadonlySet<string> | undefined, own = false): string | undefined {
  if (own) return undefined;
  for (let i = 0; i < 3; i++) {
    const it = slots[i];
    if (!it || it.count <= 0) continue;
    const ours = mine !== undefined && (mine.has(it.name) || (i === FURNACE_OUTPUT && [...mine].some((n) => smeltedOf(n) === it.name || cookedOf(n) === it.name)));
    if (!ours) return `${it.count} ${it.name} in its ${SLOT_WORDS[i]}`;
  }
  return undefined;
}

export class Cooker {
  private readonly d: CookerDeps;
  private readonly log: Logger;
  private readonly req: CookRequests;
  /** State line for !status. */
  phase = 'idle';
  private ticks = 0;
  /**
   * Track SB2: what the bot put into each cooker (its cell -> the item names): what a cooker holds of these, and their
   * outputs, is the bot's own; anything else there (the owner's input, fuel or output: a lava bucket in the fuel slot)
   * leaves the cooker alone. Forgotten when the cooker is closed empty; in memory (a restart: the cooker is anyone's).
   */
  private readonly mine = new Map<string, Set<string>>();
  /** Track SB2: the cookers the input left by itself (a hopper or cart out of sight): left alone until a restart. */
  private readonly drained = new Set<string>();
  /** Track RF60: the cookers last seen holding something not the bot's (left alone; seen with nothing foreign again: forgotten). */
  private readonly foreign = new Set<string>();

  constructor(deps: CookerDeps) {
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    this.req = new CookRequests(deps.source, (n) => this.wait(n));
  }

  dispose(): void {
    this.req.dispose();
  }

  /** the Mending hold around the output takes (chat/commands-mend.ts sets it once the hand exists). */
  setMend(m: CookMend | undefined): void {
    this.d.mend = m;
  }

  /**
   * Furnaces / smokers within the radius of home (else the bot; `near`: of the bot), nearest to the bot first.
   * `takes`, only the cookers that take that input (a smoker cooks food only, a blast furnace ores only), the fastest for
   * it first (Track SB1: cookerOrder).
   */
  furnaces(radius = 16, near = false, takes?: string): Vec3[] {
    const me = this.d.loop.state.pos;
    const origin = near ? me : (this.d.home() ?? me);
    const dist = (p: Vec3): number => Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z);
    // (Track SB2: never one that is part of a machine, findCookers; nor one the input left by itself, drainedAt)
    const ok = (p: Vec3): boolean => !this.drained.has(keyOf(p));
    if (takes === undefined) return findCookers(this.d.world, origin, radius).filter(ok).sort((a, b) => dist(a) - dist(b));
    const found: { p: Vec3; ticks: number; dist: number }[] = [];
    for (const p of findCookers(this.d.world, origin, radius, true).filter(ok)) {
      const b = this.d.world.blockAt(p);
      if (b !== undefined && !cookerTakes(b.name, takes)) continue;
      found.push({ p, ticks: cookTicksOf(b?.name ?? 'furnace'), dist: dist(p) });
    }
    return cookerOrder(found);
  }

  /** True when there is raw food to cook and a fuel item (in the inventory). */
  canCook(): boolean {
    const slots = this.d.world.inventory.slots;
    return rawFoodCounts(slots).size > 0 && slots.some((s) => s !== null && s.count > 0 && fuelValue(s.name) > 0);
  }

  /** The inputs of this run (default the raw food). */
  private inputsOf(o: CookOptions): Map<string, number> {
    return (o.inputs ?? rawFoodCounts)(this.d.world.inventory.slots);
  }

  /** Items put in so far in this run (the `limit`). */
  private put = 0;

  /**
   * Walk to the nearest furnace near home, cook every raw food carried, take the output. with `inputs`, the
   * same for any furnace input (`!smelt`: raw iron into ingots), at most `limit` items.
   */
  async cook(o: CookOptions, cancelled: () => boolean): Promise<CookResult> {
    const t0 = this.tick();
    const res: CookResult = { ok: false, reason: 'done', cooked: {}, fuel: {}, ticks: 0 };
    this.seen = undefined;
    const done = (reason: CookReason): CookResult => {
      this.phase = 'idle';
      // Track RF18 (F5): what the furnace still holds, as last seen, said and kept (RC18: a smelt cut by a lost
      // connection took 83 of 88 copper ingots and said nothing of the other 5)
      const seen = this.seen;
      if (reason !== 'left' && res.furnace && seen && (seen.input || seen.output)) {
        res.leftIn = { ...(seen.input ? { input: seen.input } : {}), ...(seen.output ? { output: seen.output } : {}) };
        const f = res.furnace;
        this.log.info(`cook: left in the ${(res.block ?? 'furnace').replace(/^lit_/, '')} at ${f.x} ${f.y} ${f.z} (${reason.replace(/_/g, ' ')}): ${[seen.input ? `${seen.input.count} ${seen.input.name} not smelted` : undefined, seen.output ? `${seen.output.count} ${seen.output.name} not taken` : undefined].filter(Boolean).join(', ')}`);
      }
      res.reason = reason;
      res.ok = reason === 'done' || reason === 'left';
      res.ticks = this.tick() - t0;
      res.put = this.put;
      return res;
    };
    const { world, loop } = this.d;
    this.put = 0;
    if (!loop.state.ready) return done('not_ready');
    const first = this.leadInput(o);
    const atBlock = o.at ? world.blockAt(o.at) : undefined;
    const back = o.at && atBlock && isCooker(atBlock) ? o.at : undefined;
    if (!back && (first === undefined || (o.limit !== undefined && o.limit <= 0))) return done('nothing_to_cook');
    // Track SB1: the cookers that take the first input, the fastest first (food too: a smoker before a furnace)
    // (Track SM2: `only`, that one cooker when it takes the input)
    const list = o.only ? this.onlyCooker(o.only, back ? undefined : first) : this.cookersFor(o, first, back);
    if (list.length === 0) return done(o.near !== undefined ? 'no_furnace_near' : 'no_furnace');
    // the Mending piece to hold at the takes comes into the hotbar before a furnace screen is open: at the
    // furnace, after the walk (cookAt). Asked where the smelt was started, a hostile with a line on the bot there refused
    // the hold for a furnace 50 blocks away and the take's points went to the bar (seen on a live world)
    this.mendHandle = undefined;
    try {
      let r = await this.cookAt(list, res, o, cancelled, done);
      // Track SB1: what that cooker does not take (sand after the ores in a blast furnace) goes on in one that does
      for (let k = 0; k < COOK_STAGES && r.reason === 'done' && !cancelled() && !o.only; k++) {
        const used = r.block;
        const at = r.furnace;
        if (!used || !at || (o.limit !== undefined && this.put >= o.limit)) break;
        const rest = [...this.inputsOf(o).keys()].find((n) => !cookerTakes(used, n));
        if (rest === undefined) break;
        const next = this.cookersFor(o, rest, undefined).filter((p) => !samePos(p, at));
        if (next.length === 0) break;
        this.log.info(`cook: ${rest} left that the ${used.replace(/^lit_/, '')} does not take: on to the next`);
        this.seen = undefined;
        r = await this.cookAt(next, res, o, cancelled, done);
      }
      return r;
    } finally {
      const h = this.mendHandle;
      this.mendHandle = undefined;
      if (this.d.mend && h !== undefined) await this.d.mend.after(h).catch(() => undefined);
    }
  }

  /**
   * Track SB1: the input a run starts with: the first (in the order `inputs` gives) of those the fastest cooker near takes
   * (raw iron before the sand when a blast furnace stands there: the sand then goes to the furnace, not both).
   */
  private leadInput(o: CookOptions): string | undefined {
    const names = [...this.inputsOf(o).keys()];
    if (names.length <= 1) return names[0];
    let best: { name: string; ticks: number } | undefined;
    for (const n of names) {
      const p = (o.near !== undefined ? this.furnaces(o.near, true, n) : this.furnaces(o.radius ?? 16, false, n))[0];
      const t = p ? cookTicksOf(this.d.world.blockAt(p)?.name ?? 'furnace') : Infinity;
      if (!best || t < best.ticks) best = { name: n, ticks: t };
    }
    return best?.name ?? names[0];
  }

  /**
   * Track SB1: the cookers a run tries for `first` (its first input): `back` (the furnace an interrupted run left its
   * input in) first, then the fastest that take it, `prefer` (the one the job set down or found) before those no faster.
   */
  private cookersFor(o: CookOptions, first: string | undefined, back: Vec3 | undefined): Vec3[] {
    const { world } = this.d;
    const all = o.near !== undefined ? this.furnaces(o.near, true, first) : this.furnaces(o.radius ?? 16, false, first);
    // (Track RF62: a cooker seen holding another's things is not walked to again by the cook)
    const found = o.skipForeign ? all.filter((p) => !this.foreign.has(keyOf(p))) : all;
    if (back) return [back, ...found.filter((p) => !samePos(p, back))];
    const prefBlock = o.prefer ? world.blockAt(o.prefer) : undefined;
    if (!o.prefer || !prefBlock || !isCooker(prefBlock) || (first !== undefined && !cookerTakes(prefBlock.name, first))) return found;
    const me = this.d.loop.state.pos;
    const ticks = (p: Vec3): number => cookTicksOf(world.blockAt(p)?.name ?? 'furnace');
    return cookerOrder(
      found.map((p) => ({ p, ticks: ticks(p), dist: Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z) })),
      { p: o.prefer, ticks: ticks(o.prefer) },
    );
  }

  /** Track SM2: `only` as a list: that cell when a cooker stands there that takes `first` (none: an empty list). */
  private onlyCooker(p: Vec3, first: string | undefined): Vec3[] {
    const b = this.d.world.blockAt(p);
    return b && isCooker(b) && (first === undefined || cookerTakes(b.name, first)) ? [p] : [];
  }

  /** the handle of the Mending hold for this run (CookerDeps.mend). */
  private mendHandle: unknown;
  /** Track RF18 (F5): the furnace's input and output as last seen this run (its window's slots). */
  private seen: { input?: { name: string; count: number }; output?: { name: string; count: number } } | undefined;

  /** Track RF18 (F5): note what the open furnace holds (nothing when its window is gone: the last look stands). */
  private look(w: { id: number }): void {
    const v = this.d.world.inventory.window(w.id)?.slots;
    if (!v) return;
    const of = (it: ItemStack | null | undefined): { name: string; count: number } | undefined => (it && it.count > 0 ? { name: it.name, count: it.count } : undefined);
    const input = of(v[FURNACE_INPUT]);
    const output = of(v[FURNACE_OUTPUT]);
    this.seen = { ...(input ? { input } : {}), ...(output ? { output } : {}) };
  }

  /** cook()'s walk to a furnace, the open and the batches (split off for the Mending hold around them). */
  private async cookAt(list: Vec3[], res: CookResult, o: CookOptions, cancelled: () => boolean, done: (r: CookReason) => CookResult): Promise<CookResult> {
    const { world } = this.d;
    let reached = false;
    let busy = false;
    let machine = false;
    let foreignSeen = 0;
    const kind = (p: Vec3): string => (world.blockAt(p)?.name ?? 'furnace').replace(/^lit_/, '');
    for (let i = 0; i < list.length; i++) {
      const p = list[i]!;
      if (cancelled()) return done('interrupted');
      // Track SB2: never a cooker that is part of a machine (a hopper, a hopper minecart or redstone at it), nor one the
      // input left by itself earlier; the interrupted run's own furnace (`at`) is still gone back to
      const own = o.at !== undefined && samePos(o.at, p);
      const why = own ? undefined : this.drained.has(keyOf(p)) ? 'the input left it by itself before' : cookerMachine(world, p);
      if (why) {
        this.log.info(`cook: the ${kind(p)} at ${p.x} ${p.y} ${p.z} is part of a machine (${why}): left alone`);
        machine = true;
        continue;
      }
      this.phase = `walking to the ${world.blockAt(p)?.name ?? 'furnace'} at ${p.x} ${p.y} ${p.z}`;
      const me = this.d.loop.state.pos;
      const walk = await this.d.mover.goto({ type: 'getToBlock', p, reach: 4 }, { timeoutTicks: 1200, ...(o.nearWalk ? { maxWay: nearWay(me, p), digWay: false } : {}) });
      if (cancelled()) return done('interrupted');
      if (!walk.ok) {
        this.log.info(`cook: furnace ${p.x} ${p.y} ${p.z} unreachable (${walk.reason ?? '?'})`);
        continue;
      }
      reached = true;
      // (Track SB2: looked at again by it: a cooker found in the world cache had no loaded neighbours)
      const near = own ? undefined : cookerMachine(world, p);
      if (near) {
        this.log.info(`cook: the ${kind(p)} at ${p.x} ${p.y} ${p.z} is part of a machine (${near}): left alone`);
        machine = true;
        continue;
      }
      if (this.mendHandle === undefined && this.d.mend) this.mendHandle = await this.d.mend.before().catch(() => undefined);
      if (cancelled()) return done('interrupted');
      const opened = await this.open(p);
      if (!opened) continue;
      // Track SB2: a cooker holding an input, fuel or output the bot did not put there is not the bot's to use (RC24: the
      // owner's lava bucket in the fuel slot, burned by the bot's smelt): closed again, the next one
      const foreign = foreignIn(world.inventory.window(opened.id)?.slots ?? [], this.mine.get(keyOf(opened.pos)), own);
      if (foreign) {
        this.foreign.add(keyOf(opened.pos));
        await this.close(opened);
        this.log.info(`cook: the ${opened.block.replace(/^lit_/, '')} at ${p.x} ${p.y} ${p.z} holds ${foreign} that is not mine: left alone`);
        busy = true;
        // (Track RF62: after COOK_FOREIGN_MAX of them the rest near are left alone too: a row of the owner's furnaces)
        if (o.skipForeign && ++foreignSeen >= COOK_FOREIGN_MAX && i < list.length - 1) {
          this.log.info(`cook: ${foreignSeen} cookers here hold things that are not mine: the other ${list.length - 1 - i} left alone`);
          break;
        }
        continue;
      }
      this.foreign.delete(keyOf(opened.pos));
      res.furnace = opened.pos;
      res.block = opened.block;
      const put0 = this.put;
      let r: CookReason | 'more';
      try {
        // whatever lies in the output slot first (ours from an interrupted run: Track SB2, nobody else's)
        await this.takeOutput(opened, res);
        for (;;) {
          if (cancelled()) return done('interrupted');
          r = await this.batch(opened, res, o, cancelled);
          // (Track RF18, F5: the furnace as it is at the end, while its window is open)
          this.look(opened);
          if (r !== 'more') break;
        }
        // Track SM2: the cooker emptied of its fuel too (a split smelt's last collect: picked up next)
        if (o.emptyFuel && r === 'done') {
          const v = world.inventory.window(opened.id)?.slots;
          const f = v?.[FURNACE_FUEL];
          if (v && !v[FURNACE_INPUT] && f) {
            const n = await this.take(opened, FURNACE_FUEL, 'furnace_fuel', f);
            if (n > 0) res.fuelBack = { ...res.fuelBack, [f.name]: (res.fuelBack?.[f.name] ?? 0) + n };
          }
        }
      } finally {
        this.forgetIfEmpty(opened);
        await this.close(opened);
      }
      // Track SB2: the input left the cooker by itself: said, the cooker left alone from now on, what is left carried goes
      // on to the next cooker that takes it
      if (r === 'drained') {
        this.drained.add(keyOf(opened.pos));
        this.seen = undefined;
        const left = this.inputsOf(o);
        const takes = [...left.keys()].some((n) => cookerTakes(opened.block, n));
        if (takes && (o.limit === undefined || this.put < o.limit) && list.slice(i + 1).length > 0) continue;
        return done('drained');
      }
      // Track SB1: one holding another's input (the owner's in the smoker) before anything of this run went in: the next
      // cooker that takes it (the fastest is tried first now, and a busy one ended the run with the furnace free)
      if (r === 'furnace_busy' && this.put === put0) this.foreign.add(keyOf(opened.pos)); // (Track RF60: another's input in it)
      if (r === 'furnace_busy' && this.put === put0 && i < list.length - 1) {
        this.log.info(`cook: the ${opened.block.replace(/^lit_/, '')} at ${p.x} ${p.y} ${p.z} holds something else: the next one`);
        this.seen = undefined;
        busy = true;
        continue;
      }
      return done(r);
    }
    if (res.drained) return done('drained');
    return done(busy ? 'furnace_busy' : reached ? 'open_failed' : machine ? 'no_furnace' : 'unreachable');
  }

  /**
   * Track RF60 (Realm check 56): the cooker at p held an input, fuel or output that is not the bot's when last opened (the
   * demo furnace's 1 coal): a smelt sets down its own rather than walk to it again.
   */
  foreignAt(p: Vec3): boolean {
    return this.foreign.has(keyOf(p));
  }

  /** Track SB2: the cooker the input left by itself this session (left alone until a restart). */
  drainedAt(p: Vec3): boolean {
    return this.drained.has(keyOf(p));
  }

  /** Track SB2: a cooker closed with nothing in it is nobody's (what the bot put there is forgotten). */
  private forgetIfEmpty(w: { id: number; pos: Vec3 }): void {
    const v = this.d.world.inventory.window(w.id)?.slots;
    if (v && [0, 1, 2].every((i) => !v[i] || v[i].count <= 0)) this.mine.delete(keyOf(w.pos));
  }

  /** Track SB2: the bot put `name` into the cooker at `p`. */
  private noteMine(p: Vec3, name: string): void {
    const k = keyOf(p);
    const s = this.mine.get(k) ?? new Set<string>();
    s.add(name);
    this.mine.set(k, s);
  }

  /** One input batch: put the largest raw stack kind in, fuel, wait, take out. */
  private async batch(w: { id: number; block: string; pos: Vec3 }, res: CookResult, o: CookOptions, cancelled: () => boolean): Promise<CookReason | 'more'> {
    const inv = this.d.world.inventory;
    const view = () => inv.window(w.id)?.slots ?? [];
    let input = view()[FURNACE_INPUT] ?? null;
    const accepts = o.accepts ?? (o.inputs ? (n: string) => smeltedOf(n) !== undefined : (n: string) => cookedOf(n) !== undefined);
    if (input && !accepts(input.name)) return 'furnace_busy';
    const raw = this.inputsOf(o);
    const room = (): number => (o.limit === undefined ? Infinity : o.limit - this.put);
    if (!input) {
      const kinds = [...raw.entries()].filter(([n]) => cookerTakes(w.block, n)).sort((a, b) => b[1] - a[1]);
      const pick = kinds[0];
      if (!pick || room() <= 0) return 'done';
      const n = Math.min(pick[1], room(), maxStackOf(pick[0]));
      this.phase = `${o.inputs ? 'smelting' : 'cooking'} ${n} ${pick[0]}`;
      // the fuel first. A furnace with fuel in its slot and nothing burning takes a fuel item the moment an
      // input goes in (measured on BDS: the slot's change came about 1 tick after the input's ok, after the bot's
      // fuel move had gone out naming the old stack: refused, 50). With the input slot empty nothing burns, so the
      // fuel slot holds still while the fuel goes in.
      const f = await this.addFuel(w, n, res, cancelled);
      if (f === 'failed') return 'request_failed';
      if (f === 'interrupted') return 'interrupted';
      // nothing to burn: the raw food stays carried
      if (f === 'none' && !view()[FURNACE_FUEL] && !this.burning(w)) return 'no_fuel';
      if (!(await this.putInput(w, pick[0], room()))) return 'request_failed';
    } else {
      // top up the stack that is cooking already
      if ((raw.get(input.name) ?? 0) > 0 && room() > 0 && !(await this.putInput(w, input.name, room()))) return 'request_failed';
      const now = view()[FURNACE_INPUT] ?? null;
      if (!now) return 'done';
      // this furnace may be burning: it can take a fuel item at any tick (the refusal and re-plan of addFuel)
      const f = await this.addFuel(w, now.count, res, cancelled);
      if (f === 'failed') return 'request_failed';
      if (f === 'interrupted') return 'interrupted';
      if (f === 'none' && !view()[FURNACE_FUEL] && !this.burning(w)) {
        // nothing to burn: take the raw food back and keep it
        await this.takeBack(w, FURNACE_INPUT, inputSlotType(w.block));
        return 'no_fuel';
      }
    }
    input = view()[FURNACE_INPUT] ?? null;
    if (!input) return 'done';
    // wait until the input is used up (or the fuel ran out), taking the output as it grows
    const per = cookTicksOf(w.block);
    // Track RF12 (W3): or go now and come back for the output (Track FR8: what it smelts, for its output's experience)
    if (o.leave) res.input = { name: input.name, count: input.count };
    if (o.leave) {
      res.readyTicks = input.count * per;
      return 'left';
    }
    let deadline = this.tick() + input.count * per + (o.slackTicks ?? 200);
    let lastCount = input.count;
    let lastChange = this.tick();
    let lastFuel = this.tick();
    let lastTake = this.tick();
    let refuels = 0;
    // Track SB2: the batch's items in the cooker (the input and the output, with what the bot took out since) stay as many
    // as smelting goes (one item into one); fewer, two looks running (the input's and the output's updates may come a tick
    // apart), and something else takes from it (RC24: hoppers under the owner's blast furnace took the 16 raw iron's
    // ingots and the run waited 81 s for nothing)
    const inName = input.name;
    const held = (): number => (view()[FURNACE_INPUT]?.count ?? 0) + (view()[FURNACE_OUTPUT]?.count ?? 0);
    const expect = held();
    let taken = 0;
    let short = 0;
    for (;;) {
      if (cancelled()) return 'interrupted';
      if (this.d.containers.open?.id !== w.id) return 'interrupted';
      await this.wait(10);
      // Track RF18 (F5): the window gone (a lost connection: the world's windows went with it) is no empty input: the run
      // ends `interrupted` with what it last saw left (RC18: it read an empty input, ended `done` and said nothing of the
      // 5 copper ingots still in the furnace)
      if (!inv.window(w.id)) return 'interrupted';
      this.look(w);
      const now = view()[FURNACE_INPUT] ?? null;
      const n = now?.count ?? 0;
      this.phase = `${o.inputs ? 'smelting' : 'cooking'} ${now ? `${n} ${now.name}` : 'done'} (${res.block ?? 'furnace'})`;
      if (n !== lastCount) {
        lastCount = n;
        lastChange = this.tick();
      }
      if (held() + taken < expect) {
        if (++short >= 2) return this.drain(w, res, inName, expect - held() - taken);
      } else short = 0;
      if (n === 0) break;
      // Track RF17 (F5): the output taken as it grows (its experience with it), every COOK_TAKE_TICKS while input is left
      if (this.tick() - lastTake >= COOK_TAKE_TICKS) {
        lastTake = this.tick();
        if (view()[FURNACE_OUTPUT]) taken += await this.takeOutput(w, res);
        if (cancelled()) return 'interrupted';
      }
      if (view()[FURNACE_FUEL]) lastFuel = this.tick();
      else {
        // docs/dev/food.md "Fuel for the whole batch": the fuel slot empty with input left. The slot takes one
        // kind, so the first kind ran out: once the furnace has gone out (unlit a second after the slot emptied) or
        // nothing has cooked for an item's time, a second fuelling for what is left, of another kind
        const out = (!this.burning(w) && this.tick() - lastFuel > 20) || this.tick() - lastChange > per + 20;
        if (out && refuels < COOK_REFUELS) {
          const f = await this.addFuel(w, n, res, cancelled);
          if (f === 'interrupted') return 'interrupted';
          if (f === 'failed') return 'request_failed';
          refuels++;
          if (f === 'ok') {
            this.log.info(`cook: the fuel ran out with ${n} ${now!.name} left: fuelled again`);
            lastChange = this.tick();
            lastFuel = this.tick();
            deadline = Math.max(deadline, this.tick() + n * per + (o.slackTicks ?? 200));
            continue;
          }
        }
        // no progress for 2 items' time, nothing in the slot and none carried that goes in: out of fuel
        if (this.tick() - lastChange > 2 * per) {
          await this.takeOutput(w, res);
          await this.takeBack(w, FURNACE_INPUT, inputSlotType(w.block));
          return 'no_fuel';
        }
      }
      if (this.tick() > deadline) {
        // the batch's time is up. With the fuel slot empty and the furnace out, the fuel ran out with the last
        // item in (nothing carried burns: the second fuelling found none), and that is `no fuel`. The check above needs
        // two items' time without progress, which for the last item ends at the deadline itself: when the server's cook
        // ran a poll behind the bot's clock the deadline came first and the reply was `timeout` with the cooked item
        // left in the furnace (seen on a river run: 2 beef on 1 plank, 30 s after the furnace opened). Either way what
        // cooked is taken and the raw input comes back, so a step tried again starts clean
        const out = !view()[FURNACE_FUEL] && !this.burning(w);
        this.log.info(`cook: ${n} ${now!.name} left at the batch's time (${out ? 'the fuel ran out, nothing carried burns' : `the furnace ${this.burning(w) ? 'still lit' : 'unlit'}, fuel ${view()[FURNACE_FUEL]?.count ?? 0}`})`);
        await this.takeOutput(w, res);
        await this.takeBack(w, FURNACE_INPUT, inputSlotType(w.block));
        return out ? 'no_fuel' : 'timeout';
      }
    }
    // the last item lands in the output slot with the input's last update
    await this.wait(2);
    taken += await this.takeOutput(w, res);
    // (Track SB2: an output a moment late is waited for before the batch is called short)
    for (let k = 0; k < 2 && held() + taken < expect && inv.window(w.id); k++) {
      await this.wait(10);
      taken += await this.takeOutput(w, res);
    }
    if (inv.window(w.id) && held() + taken < expect) return this.drain(w, res, inName, expect - held() - taken);
    const left = [...this.inputsOf(o).keys()].some((n) => cookerTakes(w.block, n));
    return left && room() > 0 ? 'more' : 'done';
  }

  /**
   * Track SB2: the batch's items left the cooker by themselves (`lost` of them): what is still in it is taken back, the
   * run says where the input went (`drainLine`) and leaves that cooker alone (cookAt).
   */
  private async drain(w: { id: number; block: string; pos: Vec3 }, res: CookResult, name: string, lost: number): Promise<'drained'> {
    await this.takeOutput(w, res);
    await this.takeBack(w, FURNACE_INPUT, inputSlotType(w.block));
    // (the fuel too: the cooker is left alone from now on)
    await this.takeBack(w, FURNACE_FUEL, 'furnace_fuel');
    const prev = res.drained && samePos(res.drained.at, w.pos) ? res.drained.lost : {};
    res.drained = { at: { ...w.pos }, block: w.block, lost: { ...prev, [name]: (prev[name] ?? 0) + lost } };
    this.log.info(`cook: ${drainLine(res.drained)}`);
    return 'drained';
  }

  /**
   * Fuel for `items` items (`planFuel`, counting what the fuel slot holds). a burning furnace takes its next
   * fuel item whenever its burn runs out, also while a fuel move is on its way, and the server refuses the move (it names
   * the old stack; measured `place 3 oak_planks -> furnace_fuel: 50` 1.3 s after a smelt at the same furnace). 
   * the slot's change reaches the model with or just after the refusal, and the refused guess is not put back over it
   * (`place`), so a second plan 10 ticks later is made from what the slot holds then.
   */
  private async addFuel(w: { id: number; block: string; pos: Vec3 }, items: number, res: CookResult, cancelled: () => boolean): Promise<'ok' | 'none' | 'failed' | 'interrupted'> {
    const inv = this.d.world.inventory;
    const fuelSlot = () => inv.window(w.id)?.slots[FURNACE_FUEL] ?? null;
    let fuel = planFuel(items, inv.slots, fuelSlot(), this.d.needed);
    if (!fuel) return 'none';
    for (let attempt = 0; fuel; attempt++) {
      let ok = true;
      for (const m of fuel.moves) {
        if (!(await this.place(w, m.slot, 'furnace_fuel', FURNACE_FUEL, m.count))) {
          ok = false;
          break;
        }
        res.fuel[fuel.name] = (res.fuel[fuel.name] ?? 0) + m.count;
      }
      if (ok) break;
      if (attempt >= 1) return 'failed';
      await this.d.loop.waitTicks(10);
      if (cancelled()) return 'interrupted';
      fuel = planFuel(items, inv.slots, fuelSlot(), this.d.needed);
    }
    return 'ok';
  }

  /** The cooker block is lit (fuel burning). */
  private burning(w: { pos: Vec3 }): boolean {
    return this.d.world.blockAt(w.pos)?.name.startsWith('lit_') ?? false;
  }

  /** Ticks waited by this cooker (its own clock: every wait goes through wait()). */
  private tick(): number {
    return this.ticks;
  }

  private async wait(n: number): Promise<void> {
    await this.d.loop.waitTicks(n);
    this.ticks += n;
  }

  /** Move every stack of `name` from the inventory into the input slot (up to a full stack, at most `limit` items). */
  private async putInput(w: { id: number; block: string; pos: Vec3 }, name: string, limit = Infinity): Promise<boolean> {
    const inv = this.d.world.inventory;
    const max = maxStackOf(name);
    let left = limit;
    for (let slot = 0; slot < 36 && left > 0; slot++) {
      const it = inv.slots[slot];
      if (it?.name !== name) continue;
      const cur = inv.window(w.id)?.slots[FURNACE_INPUT] ?? null;
      if (cur && cur.name !== name) return false;
      const room = max - (cur?.count ?? 0);
      if (room <= 0) break;
      const n = Math.min(room, it.count, left);
      if (!(await this.place(w, slot, inputSlotType(w.block), FURNACE_INPUT, n))) return false;
      left -= n;
      this.put += n;
    }
    return true;
  }

  /** place `count` from player slot `slot` into the furnace slot; the model is predicted and reconciled. */
  private async place(w: { id: number; pos: Vec3 }, slot: number, containerId: string, dst: number, count: number): Promise<boolean> {
    const inv = this.d.world.inventory;
    const it = inv.slots[slot];
    if (!it) return false;
    const cur = inv.window(w.id)?.slots[dst] ?? null;
    const before = cur;
    // predict the destination so the response's counts land on a known slot
    const predicted: ItemStack = cur ? { ...cur, count: cur.count + count } : { ...it, count };
    if (!cur) delete predicted.stackId;
    // (Track SB2: the bot's own from the request on: a refusal after the server took it still leaves it the bot's)
    this.noteMine(w.pos, it.name);
    inv.setItem(w.id, dst, predicted);
    const r = await this.req.send({ type_id: 'place', legacy_type_id: 1, count, source: slotInfo(playerSlotType(slot), slot, it.stackId), destination: slotInfo(containerId, dst, cur?.stackId) });
    if (!isOkResponse(r)) {
      // only the guess is undone; a slot the server rewrote meanwhile (inventory_slot: the furnace took the
      // fuel item the request named) keeps the server's state. Put back over it, the stale stack made the retry name
      // the same stack and be refused again (`place 3 oak_planks 9 -> furnace_fuel 1: 50` twice, 0.65 s apart)
      const now = inv.window(w.id)?.slots[dst] ?? null;
      const rewritten = now !== predicted;
      if (!rewritten) inv.setItem(w.id, dst, before);
      const held = (s: ItemStack | null) => (s ? `${s.count} ${s.name} (stack ${s.stackId ?? '?'})` : 'nothing');
      this.log.warn(`cook: place ${count} ${it.name} ${slot} -> ${containerId} ${dst}: ${String(r.status)} (named ${held(before)}${rewritten ? `; the server's slot now ${held(now)}` : ''})`);
      return false;
    }
    if (slot < 9) this.d.hotbar?.noteRaw?.(slot, wireItemOf(inv.slots[slot], undefined));
    return true;
  }

  /**
   * Take the output stack into the inventory (a matching stack with room, else an empty slot). Track RF17 (F5): all of
   * it, in more takes when one slot has not the room (RC17: 58 copper ingots and a carried stack of 18: 46 were taken and
   * 12 left in the furnace with their experience).
   */
  private async takeOutput(w: { id: number }, res: CookResult): Promise<number> {
    const first = this.d.world.inventory.window(w.id)?.slots[FURNACE_OUTPUT] ?? null;
    if (!first) return 0;
    const all = async (): Promise<number> => {
      let got = 0;
      for (let i = 0; i < TAKE_SPLITS; i++) {
        const out = this.d.world.inventory.window(w.id)?.slots[FURNACE_OUTPUT] ?? null;
        if (!out) break;
        const n = await this.take(w, FURNACE_OUTPUT, 'furnace_output', out);
        if (n <= 0) break;
        got += n;
        res.cooked[out.name] = (res.cooked[out.name] ?? 0) + n;
      }
      return got;
    };
    // a carried Mending piece held for the take (the orbs come at the body)
    const h = this.mendHandle;
    if (this.d.mend && h !== undefined) return this.d.mend.take(h, all);
    return all();
  }

  private async takeBack(w: { id: number }, slot: number, containerId: string): Promise<void> {
    const it = this.d.world.inventory.window(w.id)?.slots[slot] ?? null;
    if (it) await this.take(w, slot, containerId, it);
  }

  /** take from a furnace slot into the player inventory; returns the count moved. */
  private async take(w: { id: number }, src: number, containerId: string, item: ItemStack): Promise<number> {
    const inv = this.d.world.inventory;
    const max = maxStackOf(item.name);
    let dst = inv.slots.findIndex((s, i) => i < 36 && s !== null && s.name === item.name && s.metadata === item.metadata && s.count < max);
    if (dst < 0) dst = inv.slots.findIndex((s, i) => i < 36 && s === null);
    if (dst < 0) {
      this.log.warn(`cook: no room for ${item.count} ${item.name}`);
      return 0;
    }
    const cur = inv.slots[dst] ?? null;
    const n = Math.min(item.count, max - (cur?.count ?? 0));
    const predicted: ItemStack = cur ? { ...cur, count: cur.count + n } : { ...item, count: n };
    if (!cur) delete predicted.stackId;
    inv.setItem(0, dst, predicted);
    const r = await this.req.send({ type_id: 'take', legacy_type_id: 0, count: n, source: slotInfo(containerId, src, item.stackId), destination: slotInfo(playerSlotType(dst), dst, cur?.stackId) });
    if (!isOkResponse(r)) {
      if ((inv.slots[dst] ?? null) === predicted) inv.setItem(0, dst, cur); // the guess only, as in place
      this.log.warn(`cook: take ${n} ${item.name} ${containerId} ${src} -> ${dst}: ${String(r.status)}`);
      return 0;
    }
    if (dst < 9) this.d.hotbar?.noteRaw?.(dst, wireItemOf(inv.slots[dst], undefined));
    return n;
  }

  /** Click the furnace and wait for its window and contents (Track RF55: after any bite under way, Containers.opener). */
  open(pos: Vec3): Promise<{ id: number; type: string; block: string; pos: Vec3 } | undefined> {
    const c = this.d.containers;
    return c.opener ? c.opener(() => this.openNow(pos)) : this.openNow(pos);
  }

  private async openNow(pos: Vec3): Promise<{ id: number; type: string; block: string; pos: Vec3 } | undefined> {
    const { loop, world, containers, source } = this.d;
    const p = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    const block = world.blockAt(p);
    if (!block || !isCooker(block)) return undefined;
    const stale = containers.open;
    if (stale) await this.close({ id: stale.id, type: stale.type });
    const eye = () => ({ x: loop.state.pos.x, y: loop.state.pos.y + EYE_HEIGHT, z: loop.state.pos.z });
    loop.setCommand(lookAngles(eye(), blockCenter(p)));
    await this.wait(2);
    let opened: { id: number; type: string; pos: Vec3 } | undefined;
    const off = containers.onOpen((c) => {
      if (samePos(c.pos, p)) opened = c;
    });
    // Track SM2: a click that opens nothing is sent once more, with the block and the held item as they are by then (on
    // BDS a split smelt's second collect clicked a blast furnace the model still had lit while it went out: no window;
    // the same cooker opened at once a moment later)
    for (let click = 0; click < 2 && !opened; click++) {
      if (click > 0) {
        this.log.info(`cook: ${world.blockAt(p)?.name ?? block.name} at ${p.x} ${p.y} ${p.z}: no window after the click, clicking again`);
        loop.setCommand(lookAngles(eye(), blockCenter(p)));
        await this.wait(2);
      }
      const slot = world.inventory.selected;
      source.queue(
        'inventory_transaction',
        clickBlockTransaction({ pos: p, face: faceToward(eye(), p), hotbarSlot: slot, held: this.d.hotbar?.rawItem(slot), eye: eye(), blockRuntimeId: world.chunks.runtimeIdAt(p.x, p.y, p.z) ?? 0 }),
      );
      for (let i = 0; i < (click === 0 ? 20 : 40) && !opened; i++) await this.wait(1);
    }
    off();
    if (!opened) {
      const e = eye();
      const far = Math.hypot(p.x + 0.5 - e.x, p.y + 0.5 - e.y, p.z + 0.5 - e.z);
      this.log.info(`cook: ${block.name} at ${p.x} ${p.y} ${p.z} did not open (${far.toFixed(1)} from the eye${stale ? `, window ${stale.id} was open before` : ''}${containers.open ? `, window ${containers.open.id} open now` : ''})`);
      return undefined;
    }
    const id = opened.id;
    for (let i = 0; i < 20 && !world.inventory.window(id); i++) await this.wait(1);
    if (!world.inventory.window(id)) return undefined;
    const held = (s: ItemStack | null | undefined) => (s ? `${s.count} ${s.name}` : '-');
    const [inS, fuelS, outS] = [0, 1, 2].map((i) => world.inventory.window(id)?.slots[i]);
    this.log.info(`cook: opened ${block.name} at ${p.x} ${p.y} ${p.z} (window ${id}, ${opened.type}; input ${held(inS)}, fuel ${held(fuelS)}, output ${held(outS)})`);
    return { id, type: opened.type, block: block.name, pos: p };
  }

  async close(w: { id: number; type: string }): Promise<void> {
    const c = this.d.containers;
    if (c.open?.id !== w.id) return;
    let closed = false;
    const off = c.onClose((id) => {
      if (id === w.id) closed = true;
    });
    c.close(w.id, w.type);
    for (let i = 0; i < 20 && !closed; i++) await this.wait(1);
    off();
  }
}
