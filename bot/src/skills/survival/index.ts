// Survival kit (docs/survival.md): eating, armour, tool wear, inventory
// keeping, and mob / spawner avoidance in the planner, as one controller on top of the movement stack.
//
//   const kit = new SurvivalKit({ skills, world, loop, hotbar, containers, source, combat: pve.combat, logger });
//   kit.eat(); kit.equip(); kit.drop('rotten_flesh', 8); kit.summary();
//
// Every 10 ticks (when spawned and alive), one inventory action at a time, in this order:
//   armour  a better piece is in the inventory (checked after inventory changes and on spawn)
//   eat     food < 18, or health < 10 and food < 20 (eat.ts), unless fighting (health >= 6), digging,
//           placing, or walking while not urgent (food above 10 and health >= 10; it was food 6 and up once)
//   keeper  throwaway blocks to the hotbar, junk out when full (keeper.ts), not while fighting
// Hooks it installs: `toolOk` on the Digger and the CombatController (tools.ts), `cellCost` on the
// Navigator (nav/avoidance.ts). Settings come through an injected getter (`toolWearLimit`,
// `throwawayMin`, `avoidMobRadius`, `avoidSpawnerRadius`), so a settings registry can drive them.
import { serviceKey } from '../../core/services.ts';
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { EntityInfo, ItemStack, PacketSource, Vec3 } from '../../world/types.ts';
import { Avoidance, DEFAULT_AVOID_MOB_RADIUS, DEFAULT_AVOID_SPAWNER_RADIUS, SpawnerIndex, type SpawnerWorld } from '../nav/avoidance.ts';
import { wireItemOf } from '../place/place.ts';
import { exchangeFor, setExchange } from '../container/exchange.ts';
import { maxStackOf } from '../container/chest.ts';
import { pickupLevel, pickupLine, setThrown, thrownFor, throwSpots, ThrownItems } from '../inventory/thrown.ts';
import { isOwnDrop, LootMarks, lootMarksOf, setLootMarks } from '../inventory/owned.ts';
import { strayGear } from '../inventory/junk.ts';
import { ARMOUR_SLOT_NAMES, ArmourController, type EquipResult, type WearResult } from './armour.ts';
import { chooseFood, EatController, effectiveFood, HungerWatch, wantsToEat, type EatResult, type EatState } from './eat.ts';
import { DEFAULT_JUNK, DEFAULT_THROWAWAY_MIN, hotbarThrowaway, InventoryKeeper, pickHotbarToolVictim, pickHotbarVictim, THROWAWAY_BLOCKS, type DropResult } from './keeper.ts';
import { inventorySlot, StackRequests, sureInventory, type ScreenContainers } from './screen.ts';
import { RESYNC_WAIT_MS } from '../../world/resync.ts';
import type { OpenGate } from '../../world/containers.ts';
import { DEFAULT_MEND_AT, DEFAULT_TOOL_WEAR_LIMIT, durabilityLeft, hasMending, makeToolOk, maxDurability } from './tools.ts';

export * from './armour.ts';
export * from './eat.ts';
export * from './keeper.ts';
export * from './screen.ts';
export * from './tools.ts';

export interface SurvivalSettings {
  /** A tool with this many uses left or fewer is not chosen. Default 10. */
  toolWearLimit: number;
  /** A Mending item at or under this percent of its durability is set aside (mendAt). Default 10. */
  mendAt: number;
  /** Throwaway blocks to keep in the hotbar. Default 16. */
  throwawayMin: number;
  /** Planner penalty radius around hostile mobs (0 = off). Default 4. */
  avoidMobRadius: number;
  /** Planner penalty radius around spawners (0 = off). Default 8. */
  avoidSpawnerRadius: number;
  throwaway: readonly string[];
  junk: readonly string[];
  /** Automatic behaviours (the commands work regardless). Default true. */
  autoEat: boolean;
  autoArmour: boolean;
  autoKeep: boolean;
}

export const DEFAULT_SURVIVAL_SETTINGS: Readonly<SurvivalSettings> = Object.freeze({
  toolWearLimit: DEFAULT_TOOL_WEAR_LIMIT,
  mendAt: DEFAULT_MEND_AT,
  throwawayMin: DEFAULT_THROWAWAY_MIN,
  avoidMobRadius: DEFAULT_AVOID_MOB_RADIUS,
  avoidSpawnerRadius: DEFAULT_AVOID_SPAWNER_RADIUS,
  throwaway: THROWAWAY_BLOCKS,
  junk: DEFAULT_JUNK,
  autoEat: true,
  autoArmour: true,
  autoKeep: true,
});

/** The world model as the kit reads it (`World` satisfies it). */
export interface SurvivalWorld extends SpawnerWorld {
  readonly inventory: {
    readonly slots: readonly (ItemStack | null)[];
    readonly selected: number;
    window(id: number): { slots: readonly (ItemStack | null)[] } | undefined;
    rawItem(window: number, slot: number): ItemV4 | undefined;
    setItem(window: number, slot: number, item: ItemStack | null, raw?: ItemV4): void;
    freeSlots(): number[];
    onChange(fn: (window: number, slot: number | undefined) => void): () => void;
    /** world/inventory.ts: the model's sureness after a lost packet; absent in some test doubles. */
    readonly unsure?: string | undefined;
    readonly lostPackets?: number;
    readonly contentGeneration?: number;
    requestResync?(reason: string): void;
    whenSure?(timeoutMs: number): Promise<boolean>;
    /** world/inventory.ts: one stream of stack requests at a time; absent in some test doubles. */
    readonly owned?: boolean;
    own?(): () => void;
  };
  readonly self: { readonly food: number; readonly health: number; readonly runtimeId: bigint };
  readonly entities: ReadonlyMap<bigint, EntityInfo>;
  /** the entity adds (the bot's own throws are matched to its drops: skills/inventory/thrown.ts). */
  readonly entityTracker?: { onAdd(fn: (e: EntityInfo) => void): () => void; onTake?(fn: (e: EntityInfo, by: bigint) => void): () => void };
}

/** BotSkills as the kit uses it. */
export interface SurvivalSkills {
  readonly nav: { readonly busy: boolean; cellCost: (() => ((x: number, y: number, z: number) => number) | undefined) | undefined };
  readonly digger?: { readonly busy: boolean; toolOk: (item: ItemStack) => boolean } | undefined;
  readonly placer?: { readonly busy: boolean } | undefined;
  /** the skill running now (BotSkills.status: `collect` names what it gains in its own line). */
  status?(): { running?: string | undefined };
}

export interface SurvivalLoop {
  readonly state: { pos: Vec3; ready: boolean };
  waitTicks(n: number): Promise<void>;
  onBeforeStep(fn: (tick: bigint, state: { pos: Vec3; ready: boolean }) => void): () => void;
}

export interface SurvivalHotbar {
  select(slot: number): boolean;
  rawItem(slot: number): ItemV4 | undefined;
  noteRaw?(slot: number, item: ItemV4 | undefined): void;
}

export interface SurvivalContainers extends ScreenContainers {
  move(src: { window: number; slot: number }, dst: { window: number; slot: number }, count: number): Promise<{ ok: boolean; reason?: string }>;
  /** Track RF55: a job's container open waits for the kit's bite (Containers.openGate; the kit sets it). */
  openGate?: OpenGate | undefined;
  /** Track RF55: a job's container open under way (Containers.opening): no automatic bite starts. */
  readonly opening?: boolean;
}

export interface SurvivalDeps {
  skills: SurvivalSkills;
  world: SurvivalWorld;
  loop: SurvivalLoop;
  hotbar: SurvivalHotbar;
  containers: SurvivalContainers;
  source: Pick<PacketSource, 'on' | 'queue'>;
  /** The PvE combat controller (fight state, weapon choice hook). */
  combat?: { readonly busy: boolean; readonly target: { runtimeId: bigint } | undefined; toolOk: (item: ItemStack) => boolean; readonly puller?: { swap: ((a: number, b: number) => Promise<{ ok: boolean; reason?: string }>) | undefined } };
  /**
   * Track BW4: the bow shoots now (`mobBow`'s episode): a fight as the sword's is (no bite, armour or keeper pass starts
   * while health is 6 or more). RC19: a bite fetched in the ticks the bow was pulled took the hand (`not shot: no bow to
   * hold`, then `eat: carrot from slot 3`).
   */
  shooting?: () => boolean;
  /** Dead or not spawned: do nothing. */
  inactive?: () => boolean;
  /** Settings getter (a settings registry); unknown keys fall back to the defaults. */
  settings?: () => Partial<SurvivalSettings>;
  /** The carried-box supply (skills/supply/supply.ts; registered later by the home logistics): food out of a box. */
  supply?: () => { carried(names: readonly string[]): number; ensure(names: readonly string[], n: number): Promise<{ ok: boolean }> } | undefined;
  logger?: Logger;
}

/**
 * The kit starts no pass of its own (armour, a bite, the keeper) while the hands are busy: a dig or a placement under
 * way, or (decision 0136) another job that sends stack requests of its own and predicts their slots
 * (`Inventory.owned`: a craft). The keeper stocked the hotbar in the ticks of a craft: the craft's output was lost to
 * the model, or the model disagreed with the server about a slot from then on (every later move `error`).
 */
export function handsBusy(sk: { digger?: { busy: boolean } | undefined; placer?: { busy: boolean } | undefined }, inventory: { readonly owned?: boolean }): boolean {
  return (sk.digger?.busy ?? false) || (sk.placer?.busy ?? false) || (inventory.owned ?? false);
}

/** the automatic bite counts as urgent (it goes in during a walk) from this food down; a body below 7 cannot sprint. */
export const EAT_BEFORE_SPRINT_LOST = 10;
/** the automatic bite goes in during a walk (it waits for the walk's end otherwise). */
export function eatWhileWalking(food: number, health: number): boolean {
  return food <= EAT_BEFORE_SPRINT_LOST || health < 10;
}
const STEP_TICKS = 10;
/**
 * Track RF55 (Realm check 51): at most this many ticks a job's container open waits for a bite under way
 * (Containers.openGate; a bite takes 32 to 40 ticks, its fetch and settle up to 30 more).
 */
export const OPEN_BITE_WAIT_TICKS = 80;
/**
 * Track RF45 (Realm check 42): a container window another job opened (a chest, a furnace; not the kit's own inventory
 * screen) holds the kit's background passes this long at most (ms; a close never seen does not hold them for good). On
 * the Realm the bite's hotbar fetch went out while the tidy's chest window was open and closing (StackRequests.withScreen
 * takes an open window for its screen): `hotbar: swapping carrot (slot 29) with cobblestone (hotbar slot 1) failed: the
 * swap was refused (49)`, 49 being the server's `no inventory screen`.
 */
export const OTHERS_WINDOW_MS = 20_000;

/** Track RF45: a window of another job's is open (see OTHERS_WINDOW_MS). */
export function othersWindow(open: { type: string; openedAt?: number } | undefined, now: number): boolean {
  if (!open || open.type === 'inventory') return false;
  return open.openedAt === undefined || now - open.openedAt < OTHERS_WINDOW_MS;
}
/** Track RF44: a drop first seen this long ago (ms) and still lying there is not being picked up (the bite does not wait for it). */
export const PICKUP_FRESH_MS = 1500;
/** Track RF44: the server's pickup reach across, the farm's PICKUP_RANGE. */
export const PICKUP_REACH = 2;
const KEEPER_EVERY = 100;
/**
 * Track RF37: a walk that ended this many ticks ago or less still counts as walking for the automatic bite. A job's
 * walks follow each other with a gap of a tick or two (the farm: a stand, the next); a bite that started in the gap
 * went on through the next walk, which the server slows (an item in use) and the movement model does not: on the
 * Realm 5 corrections in a row on a terrace of the owner's field, each 0.8 off (food 16, a carrot).
 */
export const WALK_GAP_TICKS = 20;

/** Track RF37: whether the body walks for the automatic bite: now, or WALK_GAP_TICKS ago at most (a job's next walk). */
export class WalkGap {
  private n = 0;
  private at = -Infinity;
  /** each tick: whether the navigator walks now. */
  tick(busy: boolean): void {
    this.n++;
    if (busy) this.at = this.n;
  }
  walking(busy: boolean): boolean {
    return busy || this.n - this.at <= WALK_GAP_TICKS;
  }
}
const HIT_PAUSE_TICKS = 60;


/** How long `queued` waits for a running survival op (ms). */
export const QUEUE_WAIT_MS = 5_000;

/** Wait until `op()` is undefined (each op settling, ok or not), at most `waitMs`; false on the timeout. */
export async function awaitIdle(op: () => Promise<unknown> | undefined, waitMs: number): Promise<boolean> {
  const until = performance.now() + waitMs;
  for (let cur = op(); cur; cur = op()) {
    const left = until - performance.now();
    if (left <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([cur.then(() => undefined, () => undefined), new Promise<void>((r) => { timer = setTimeout(r, left); })]);
    clearTimeout(timer);
  }
  return true;
}

/**
 * `!inv`'s items part: the 8 biggest kinds by count, then how many kinds more there are (without it the line reads as
 * everything carried).
 */
export function itemsSummary(slots: readonly (ItemStack | null)[], max = 8): string {
  const counts = new Map<string, number>();
  for (const s of slots) if (s) counts.set(s.name, (counts.get(s.name) ?? 0) + s.count);
  const kinds = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const more = kinds.length > max ? `, and ${kinds.length - max} more kind${kinds.length - max === 1 ? '' : 's'}` : '';
  return kinds.length ? `${kinds.slice(0, max).map(([k, v]) => `${k} x${v}`).join(', ')}${more}` : '';
}

/**
 * `!inv`'s tools: every carried item with durability, its uses, Mending and wear. Track RF5: not a mob's bow or crossbow
 * (strayGear): the bot has no ranged attack, so it is no tool of its own; it shows among the items.
 */
export function inventoryTools(slots: readonly (ItemStack | null | undefined)[], toolOk: (s: ItemStack) => boolean): string[] {
  const mark = (s: ItemStack): string => (hasMending(s) ? ' (Mending)' : '');
  return slots
    .filter((s): s is ItemStack => !!s && maxDurability(s.name) !== undefined && !strayGear(s.name))
    .map((s) => `${s.name} ${durabilityLeft(s)}/${maxDurability(s.name)}${mark(s)}${toolOk(s) ? '' : hasMending(s) ? ' (worn: !mend)' : ' (worn)'}`);
}

/**
 * Whether the automatic eat waits now: in a fight (health 6 or more), with the hands busy, on a walk unless the hunger
 * is urgent (eatWhileWalking). Track FR4 (F5): in the air always (a rocket's slot change cuts the bite, and a bite held
 * the hand through a takeoff: the Realm, round 9, a takeoff spoiled and flown again), and while a flight is readied
 * unless urgent (the takeoff then waits for the bite: tasks/process/fly.ts EAT_WAIT_TICKS). Track RF49: while a box step
 * holds it (SurvivalKit.holdEat) unless urgent.
 */
export function autoEatBlocked(o: { fighting: boolean; health: number; busy: boolean; walking: boolean; urgent: boolean; flight?: 'prepare' | 'air' | undefined; held?: boolean }): boolean {
  return (o.fighting && o.health >= 6) || o.busy || (o.walking && !o.urgent) || o.flight === 'air' || (o.flight === 'prepare' && !o.urgent) || ((o.held ?? false) && !o.urgent);
}

export const SURVIVAL = serviceKey<SurvivalKit>('survival');

export class SurvivalKit {
  readonly eater: EatController;
  readonly armour: ArmourController;
  readonly keeper: InventoryKeeper;
  readonly avoidance: Avoidance;
  readonly spawners: SpawnerIndex;
  readonly requests: StackRequests;
  readonly toolOk: (item: ItemStack) => boolean;
  private readonly d: SurvivalDeps;
  private readonly log: Logger;
  private readonly unsubs: (() => void)[] = [];
  private n = 0;
  private armourDirty = true;
  /** Track EV1: holders that keep the automatic armour step off (the vault's fill carries armour into a box). */
  private armourHolds = 0;
  /** Track RF49: holders that keep the automatic bite off unless it is urgent (a box step: holdEat). */
  private eatHolds = 0;
  private keeperDirty = true;
  private lastKeeper = 0;
  private op: Promise<unknown> | undefined;
  private lastHealth: number | undefined;
  private pauseEatUntil = 0;
  /** Track RF37: a gap between two walks is no stop for the automatic bite. */
  private readonly walkGap = new WalkGap();
  /** the item actors the bot threw (undefined without an entity tracker). */
  thrown: ThrownItems | undefined;
  /** Track RF36: the mob gear the bot picked up that is not its own (skills/inventory/owned.ts; with an entity tracker). */
  loot: LootMarks | undefined;
  /**
   * Track RF9 (W15): the job running now (a user process's name), if any: a pickup during one is logged at debug, one
   * with nothing running at info (chat/commands-home.ts wires the process manager).
   */
  jobNow: (() => string | undefined) | undefined;
  /**
   * Track FR4 (F5): a flight is being readied (`prepare`: from the ask to the takeoff) or in the air (`air`, a corridor
   * window too); chat/commands-fly.ts wires it. No automatic eat starts in the air; before the takeoff only an urgent one
   * (eatWhileWalking: food 10 or under, health under 10), and the takeoff waits for it.
   */
  flightNow: (() => 'prepare' | 'air' | undefined) | undefined;
  /** the Hunger effect on the bot (rotten flesh): what it will still take is counted by the eating rules. */
  readonly hunger: HungerWatch;
  readonly stats = { passes: 0 };

  constructor(deps: SurvivalDeps) {
    this.d = deps;
    this.log = deps.logger ?? silentLogger;
    const { world, loop, hotbar, containers, source } = deps;
    this.toolOk = makeToolOk(
      () => this.settings().toolWearLimit,
      () => this.settings().mendAt,
    );
    this.requests = new StackRequests({ source, containers, loop, runtimeId: () => world.self.runtimeId, ...sureInventory(world.inventory) });
    this.hunger = new HungerWatch(source, () => world.self.runtimeId);
    this.eater = new EatController({
      loop,
      inventory: world.inventory,
      self: world.self,
      hotbar,
      source,
      toHotbar: async (slot) => {
        const r = await this.toHotbar(slot);
        return typeof r === 'number' ? r : undefined;
      },
      fromBoxes: async (names, n) => {
        const s = deps.supply?.();
        if (!s || s.carried(names) <= 0) return false;
        this.log.info(`eat: no food loose; taking up to ${n} out of a carried box`);
        return (await s.ensure(names, n)).ok;
      },
      canStop: () => {
        const st = loop.state as { onGround?: boolean; inWater?: boolean };
        return st.onGround !== false && st.inWater !== true && !deps.combat?.busy && !(deps.shooting?.() ?? false);
      },
      hunger: () => this.hunger.loss(),
      // Track RF44: the bite waits while a drop of its food is about to be picked up into the stack it clicks with
      pickupNear: (name) => this.pickupNear(name),
      maxStack: maxStackOf,
      logger: this.log,
    });
    this.armour = new ArmourController({ inventory: world.inventory, requests: this.requests, toolOk: this.toolOk, logger: this.log });
    this.keeper = new InventoryKeeper({
      inventory: world.inventory,
      requests: this.requests,
      mover: containers,
      settings: () => {
        const s = this.settings();
        return { throwawayMin: s.throwawayMin, throwaway: s.throwaway, junk: s.junk };
      },
      noteHotbar: (slot) => hotbar.noteRaw?.(slot, wireItemOf(world.inventory.slots[slot], undefined)),
      thrown: () => this.thrown,
      logger: this.log,
    });
    // the bot's own throws, skipped by every collect (skills/inventory/thrown.ts)
    if (world.entityTracker) {
      const t = new ThrownItems({ position: () => (loop.state.ready ? loop.state.pos : undefined) });
      this.thrown = t;
      setThrown(world.inventory, t);
      this.unsubs.push(world.entityTracker.onAdd((e) => t.added(e)));
      // Track RF36: the mob gear picked up that is not the bot's own (the junk rule throws only that)
      const loot = new LootMarks({ slots: () => [...world.inventory.slots.slice(0, 36), ...(world.inventory.window(120)?.slots ?? []), ...(world.inventory.window(119)?.slots ?? [])], log: this.log });
      loot.ownDrop = (item) => isOwnDrop(world.inventory, item); // the stacks the bot's own death dropped
      this.loot = loot;
      setLootMarks(world.inventory, loot);
      this.unsubs.push(world.inventory.onChange((window) => (window === 0 || window === 119 || window === 120 ? loot.update() : undefined)));
      const offTake = world.entityTracker.onTake?.((e, by) => {
        const mine = by === world.self.runtimeId;
        if (mine && e.item) loot.picked(e.item, t.has(e.runtimeId));
        // Track RF9 (W15): every pickup has a line (a lead came into the inventory with none); Track RF10 (F4, W9): an own
        // throw back always at info, at debug inside a collect or a job that picks up its own work, at info otherwise
        const own = t.has(e.runtimeId);
        const line = mine ? pickupLine(e, own) : undefined;
        if (line) {
          if (pickupLevel(own, deps.skills.status?.().running === 'collect', this.jobNow?.(), e.item?.name) === 'debug') this.log.debug(line);
          else this.log.info(line);
        }
        t.taken(e.runtimeId, mine, e.item); // a throw picked back up (Track RF12, W10: or another item, counted apart)
      });
      if (offTake) this.unsubs.push(offTake);
    }
    this.spawners = new SpawnerIndex(world, () => (loop.state.ready ? loop.state.pos : undefined));
    this.avoidance = new Avoidance({
      entities: () => world.entities,
      spawners: () => this.spawners.spawners(),
      mobRadius: () => this.settings().avoidMobRadius,
      spawnerRadius: () => this.settings().avoidSpawnerRadius,
      exclude: () => {
        const t = deps.combat?.target?.runtimeId;
        return t !== undefined ? [t] : [];
      },
      origin: () => (loop.state.ready ? loop.state.pos : undefined),
      lavaWorld: world, // lava proximity costs (nav/avoidance.ts LavaIndex)
      // Track RF11: every walk keeps off the bot's own throws from the first one on (the stash step's, the room chore's),
      // not only after a throw at home set it (nav/avoidance.ts THROWN_WEIGHT)
      ...(this.thrown ? { throws: () => throwSpots(this.thrown, world.entities) } : {}),
    });
    deps.skills.nav.cellCost = () => this.avoidance.costFn();
    if (deps.combat) deps.combat.toolOk = this.toolOk;
    if (deps.combat?.puller) deps.combat.puller.swap = this.exchange; // a pull into a full hotbar with no free slot exchanges (hotbar-moves.ts)
    setExchange(world.inventory, this.exchange); // the place skill's and the farm click's fetch into a full inventory (container/exchange.ts)
    // Track RF55 (Realm check 51): a job's container open (a chest's, a cooker's, a table's click) waits for a bite under
    // way; on the Realm the home unload's open cut a bite twice in one trip (`eat: carrot interrupted`)
    deps.containers.openGate = this.openGate;
    this.installDiggerHook();
    this.unsubs.push(
      world.inventory.onChange((window) => {
        if (window === 0 || window === 120) {
          this.armourDirty = true;
          this.keeperDirty = true;
        }
      }),
      loop.onBeforeStep((_t, s) => {
        if (!s.ready) return;
        this.walkGap.tick(this.d.skills.nav.busy); // (Track RF37: a gap between two walks is no stop)
        this.watchHits();
        if (++this.n % STEP_TICKS === 0) this.step();
      }),
    );
  }

  dispose(): void {
    if (exchangeFor(this.d.world.inventory) === this.exchange) setExchange(this.d.world.inventory, undefined);
    if (this.thrown && thrownFor(this.d.world.inventory) === this.thrown) setThrown(this.d.world.inventory, undefined);
    if (this.loot && lootMarksOf(this.d.world.inventory) === this.loot) setLootMarks(this.d.world.inventory, undefined);
    if (this.d.containers.openGate === this.openGate) this.d.containers.openGate = undefined;
    for (const u of this.unsubs.splice(0)) u();
    this.hunger.dispose();
    this.eater.cancel();
    this.requests.dispose();
    this.spawners.dispose();
    if (this.d.skills.nav.cellCost) this.d.skills.nav.cellCost = undefined;
  }

  /** Local overrides on top of the injected settings (tests; until a settings registry drives them). */
  readonly overrides: Partial<SurvivalSettings> = {};

  settings(): SurvivalSettings {
    return { ...DEFAULT_SURVIVAL_SETTINGS, ...this.d.settings?.(), ...this.overrides };
  }

  get busy(): boolean {
    return this.op !== undefined;
  }

  /**
   * Track EV1: no automatic armour change until the returned release is called (the vault's fill takes armour out of
   * the chests at home for its emergency box; worn on the way, it would never reach the box). Releases are idempotent.
   */
  holdArmour(): () => void {
    this.armourHolds++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.armourHolds--;
      this.armourDirty = true;
    };
  }

  /**
   * Track RF49 (Realm check 45): no automatic bite starts until the returned release is called, unless it is urgent
   * (eatWhileWalking: food 10 or under, health under 10). A box step holds it from the place to the pickup: on the Realm
   * a bite started in the gap between the box's close and its dig, the dig timed out under it and a box of 16 stacks of
   * carrots stayed standing in the open. Releases are idempotent; holds count.
   */
  holdEat(): () => void {
    this.eatHolds++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.eatHolds--;
    };
  }

  /**
   * Track RF55: what a job's container open waits for (Containers.openGate): a bite under way, OPEN_BITE_WAIT_TICKS at
   * most; the wait logged.
   */
  private readonly openGate: OpenGate = {
    busy: () => this.eater.busy,
    wait: async () => {
      let n = 0;
      for (; n < OPEN_BITE_WAIT_TICKS && this.eater.busy; n++) await this.d.loop.waitTicks(1);
      if (n > 0) this.log.info(`eat: a container open waited ${n} ticks for the bite${this.eater.busy ? ' (still under way: opening all the same)' : ''}`);
    },
  };

  /** Track RF49: a bite under way (the eater's fetch, settle, clicks and the use). */
  get biting(): boolean {
    return this.eater.busy;
  }

  /** the food bar and the health as the eating rules read them, the Hunger effect counted. */
  eatState(): EatState {
    const self = this.d.world.self;
    return { food: self.food, health: self.health, hunger: this.hunger.loss() };
  }

  /**
   * Track FR6 (F5): the automatic bite the next pass would start is an urgent one (eatWhileWalking: food 10 or under,
   * health under 10) with food at hand: a takeoff waits for it (tasks/process/fly.ts FlyDeps.hungry). False with the
   * automatic eat off, paused after a hard hit, or in a fight it waits for.
   */
  urgentBite(): boolean {
    const self = this.eatState();
    if (!this.settings().autoEat || this.n < this.pauseEatUntil || !wantsToEat(self)) return false;
    if (!eatWhileWalking(effectiveFood(self), self.health) || (this.fighting() && self.health >= 6)) return false;
    return chooseFood(this.d.world.inventory.slots, self) !== undefined;
  }

  /** the food bar less what the Hunger effect on the bot will still take. */
  foodLeft(): number {
    return effectiveFood(this.eatState());
  }

  /**
   * `!eat`: eat now (best food), even above the automatic threshold (the server refuses at food 20). `item` (Track M15,
   * W5): that food (eat.ts boundedBite's choice).
   */
  eat(o: { item?: string } = {}): Promise<EatResult> {
    return this.exclusive<EatResult>(() => this.eater.eat({ force: true, ...(o.item !== undefined ? { item: o.item } : {}) }), { ok: false, reason: 'busy' });
  }

  /** drink a carried milk bucket (or another drink the eater knows how to use), whatever the hunger. `metadata` picks a kind (a fire resistance potion). */
  drink(name: string, metadata?: readonly number[]): Promise<EatResult> {
    return this.exclusive<EatResult>(() => this.eater.drink(name, {}, metadata), { ok: false, reason: 'busy' });
  }

  /** `!equip`: an armour pass now. `reset` (the command) forgets the manual choices first: the best armour again. */
  equip(opts: { reset?: boolean } = {}): Promise<EquipResult> {
    return this.exclusive<EquipResult>(
      () => {
        // Track RF8: an elytra worn by hand comes off for the best chestplate (`!equip` is the undo of `!equip slot <n>`)
        const r = opts.reset ? this.armour.reset() : { elytraOff: false };
        return this.armour.equip(r);
      },
      { ok: false, equipped: [], failed: [], reason: 'busy' },
    );
  }

  /** `!equip slot <n>` / `!equip <item>` (the panel's "Wear this"): that piece or the elytra on, kept on by the automatic pass (armour.ts pins). */
  wear(from: number): Promise<WearResult> {
    return this.exclusive<WearResult>(() => this.armour.wearSlot(from), { ok: false, reason: 'busy' });
  }

  /** `!drop <item> [n]`. */
  drop(name: string, n?: number, skip?: ReadonlySet<number>): Promise<DropResult> {
    return this.queued<DropResult>(() => this.keeper.drop(name, n, skip), { ok: false, item: name, dropped: 0, reason: 'busy' }); // skip; waits out a keeper pass
  }

  /** Move a main-inventory stack into the hotbar (the stash step's box); its hotbar slot, undefined when busy or refused. */
  hotbar(slot: number): Promise<number | undefined> {
    return this.queued(async () => {
      const r = await this.toHotbar(slot);
      return typeof r === 'number' ? r : undefined;
    }, undefined);
  }

  /**
   * `hotbar` with the reason when the stack did not come in (the room chore's and the Supply's box: the Realm
   * said only `the box is not in the hotbar`): its hotbar slot, or why not. A busy kit is waited out once more.
   */
  async hotbarWhy(slot: number): Promise<number | string> {
    const busy = 'the survival kit stayed busy (a keeper pass, a meal or the armour)';
    for (let i = 0; i < 2; i++) {
      const r = await this.queued(() => this.toHotbar(slot), busy);
      if (r !== busy) return r;
    }
    return busy;
  }

  /**
   * `!test mobs ... bare`: a whole stack from one player slot (0..35) into an empty one, with the inventory screen
   * open (the predicted `place` move of world/containers.ts, which keeps the item's own data: enchantments stay). Waits out
   * a keeper pass or a meal like `hotbar`.
   */
  moveSlot(from: number, to: number): Promise<{ ok: boolean; reason?: string }> {
    return this.queued(async () => {
      const inv = this.d.world.inventory;
      const it = inv.slots[from];
      if (!it || it.count <= 0) return { ok: false, reason: `slot ${from} is empty` };
      if (inv.slots[to]) return { ok: false, reason: `slot ${to} is not empty` };
      const r = await this.requests.withScreen(() => this.d.containers.move({ window: 0, slot: from }, { window: 0, slot: to }, it.count));
      if (!r.ok) return { ok: false, reason: 'reason' in r && r.reason ? r.reason : 'refused' };
      for (const s of [from, to]) if (s < 9) this.d.hotbar.noteRaw?.(s, wireItemOf(inv.slots[s], undefined));
      return { ok: true };
    }, { ok: false, reason: 'busy' });
  }

  /**
   * the room chore's merge: `count` items of the stack in player slot `from` onto the partial stack of the same
   * item in slot `to` (0..35), with the inventory screen open (the predicted `place` move of world/containers.ts: the
   * target keeps its own wire item). Waits out a keeper pass or a meal like `hotbar`.
   */
  merge(from: number, to: number, count: number): Promise<{ ok: boolean; reason?: string }> {
    return this.queued(async () => {
      const inv = this.d.world.inventory;
      const a = inv.slots[from];
      const b = inv.slots[to];
      if (!a || a.count <= 0) return { ok: false, reason: `slot ${from} is empty` };
      if (b?.name !== a.name || b.metadata !== a.metadata) return { ok: false, reason: `slot ${to} holds no ${a.name}` };
      const n = Math.min(count, a.count);
      const r = await this.requests.withScreen(() => this.d.containers.move({ window: 0, slot: from }, { window: 0, slot: to }, n));
      if (!r.ok) return { ok: false, reason: 'reason' in r && r.reason ? r.reason : 'refused' };
      for (const s of [from, to]) if (s < 9) this.d.hotbar.noteRaw?.(s, wireItemOf(inv.slots[s], inv.rawItem(0, s)));
      return { ok: true };
    }, { ok: false, reason: 'busy' });
  }

  /**
   * two player slots' stacks (0..35) exchanged by one `swap` item_stack_request with the inventory screen open,
   * the request `hotbar` uses to bring a box into a full hotbar. Predicted with each stack's own wire item (its NBT: the
   * enchantments stay) and rolled back when refused. Nothing is dropped or needs a free slot.
   */
  swapSlots(a: number, b: number): Promise<{ ok: boolean; reason?: string }> {
    return this.queued(async () => {
      const r = await this.requests.withScreen(() => this.exchange(a, b));
      return r.ok ? { ok: true } : { ok: false, reason: 'reason' in r && r.reason ? r.reason : 'refused' };
    }, { ok: false, reason: 'busy' });
  }

  /**
   * The exchange of `swapSlots` itself, for a caller that holds the inventory screen (the hotbar puller's full-inventory
   * pull, hotbar-moves.ts): the `swap` request, predicted with each stack's wire item, rolled back when refused.
   */
  readonly exchange = async (a: number, b: number): Promise<{ ok: boolean; reason?: string }> => {
    const inv = this.d.world.inventory;
    const A = inv.slots[a];
    const B = inv.slots[b];
    if (!A || A.count <= 0 || !B || B.count <= 0) return { ok: false, reason: 'an empty slot' };
    const rawA = inv.rawItem(0, a);
    const rawB = inv.rawItem(0, b);
    const predA = { ...B };
    const predB = { ...A };
    inv.setItem(0, a, predA, rawB);
    inv.setItem(0, b, predB, rawA);
    const res = await this.requests.send([{ type_id: 'swap', legacy_type_id: 2, source: inventorySlot(a, A.stackId), destination: inventorySlot(b, B.stackId) }]);
    if ('lost' in res && res.lost) {
      // world/resync.ts: no response, and a packet was lost meanwhile (on the Realm the response itself): the
      // server's own inventory says whether the swap was done; no rollback over it
      const sure = (await inv.whenSure?.(RESYNC_WAIT_MS)) ?? false;
      const at = (s: number) => inv.slots[s] ?? null;
      if (sure && sameStack(at(a), B) && sameStack(at(b), A)) {
        this.log.info(`hotbar: the swap of slots ${a} and ${b} got no response (a packet was lost); the server's inventory shows it done`);
        for (const s of [a, b]) if (s < 9) this.d.hotbar.noteRaw?.(s, wireItemOf(inv.slots[s], inv.rawItem(0, s)));
        return { ok: true };
      }
      if (!sure && at(a) === predA && at(b) === predB) {
        inv.setItem(0, a, A, rawA);
        inv.setItem(0, b, B, rawB);
      }
      return { ok: false, reason: sure ? 'no response (a packet was lost); the server did not swap' : 'no response (a packet was lost) and no inventory from the server' };
    }
    if (res.status !== 'ok' && res.status !== 0) {
      inv.setItem(0, a, A, rawA);
      inv.setItem(0, b, B, rawB);
      return { ok: false, reason: `the swap was refused (${String(res.status)})` };
    }
    for (const s of [a, b]) if (s < 9) this.d.hotbar.noteRaw?.(s, wireItemOf(inv.slots[s], undefined));
    return { ok: true };
  };

  /** `!drop all`: the worn armour and the offhand too. */
  dropWorn(): Promise<{ dropped: string[]; refused: string[] }> {
    return this.exclusive(() => this.keeper.dropWorn(), { dropped: [], refused: ['busy'] });
  }

  /** One-line inventory summary for `!inv`. */
  summary(): string {
    const inv = this.d.world.inventory;
    const slots = inv.slots.slice(0, 36);
    const used = slots.filter(Boolean).length;
    const held = inv.slots[inv.selected];
    const top = itemsSummary(slots);
    const pins = this.armour.pinned();
    // a piece with Mending says so; a worn-out one without Mending cannot be mended
    const mark = (s: ItemStack): string => (hasMending(s) ? ' (Mending)' : '');
    const worn = this.armour.worn().map((w, i) => `${ARMOUR_SLOT_NAMES[i]} ${w ? `${w.name}${mark(w)}` : '-'}${pins.has(i as 0 | 1 | 2 | 3) ? ' (by hand)' : ''}`);
    const tools = inventoryTools(slots, this.toolOk);
    const food = chooseFood(slots, { food: 0, health: 20 });
    const s = this.settings();
    return (
      `inv ${used}/36, held ${inv.selected} ${held ? `${held.name} x${held.count}` : 'empty'}; armour ${worn.join(', ')}; ` +
      `food ${this.d.world.self.food}${food ? ` (best ${food.name})` : ' (none)'}; throwaway ${hotbarThrowaway(slots, s.throwaway)} in hotbar; ` +
      `tools ${tools.join(', ') || 'none'}; items ${top || 'none'}`
    );
  }

  status(): Record<string, unknown> {
    return {
      busy: this.busy,
      eat: this.eater.stats,
      armour: { ...this.armour.stats, pinned: Object.fromEntries([...this.armour.pinned()].map(([s, n]) => [ARMOUR_SLOT_NAMES[s], n])) },
      keeper: this.keeper.stats,
      avoidance: this.avoidance.last,
      spawnerScans: this.spawners.scans,
    };
  }

  // ---- internals ---------------------------------------------------------------------------------

  private installDiggerHook(): void {
    const dg = this.d.skills.digger;
    if (dg && dg.toolOk !== this.toolOk) dg.toolOk = this.toolOk;
  }

  /** After a hard hit (4 or more at once) automatic eating waits 3 s (the eater itself stops on it). */
  private watchHits(): void {
    const h = this.d.world.self.health;
    const prev = this.lastHealth;
    this.lastHealth = h;
    if (prev !== undefined && prev - h >= 4) this.pauseEatUntil = this.n + HIT_PAUSE_TICKS;
  }

  private fighting(): boolean {
    return (this.d.combat?.busy ?? false) || (this.d.shooting?.() ?? false);
  }

  /**
   * Like `exclusive`, but a caller that needs the result (the stash step's drop and box-to-hotbar) waits
   * up to `waitMs` for the running op (a keeper pass, a meal) instead of failing `busy` at once: on the
   * Realm 2026-11-05 a keeper pass held the lock, the stash gave up "busy", the mine stopped with a full
   * inventory and the bot idled far from home until it died.
   */
  private async queued<T, B = T>(fn: () => Promise<T>, busy: B, waitMs = QUEUE_WAIT_MS): Promise<T | B> {
    if (!(await awaitIdle(() => this.op, waitMs))) return busy;
    return this.exclusive(fn, busy);
  }

  private exclusive<T, B = T>(fn: () => Promise<T>, busy: B): Promise<T | B> {
    if (this.op) return Promise.resolve(busy);
    // the kit's own stack requests own the inventory's slots meanwhile (Inventory.owned: a craft waits)
    const release = this.d.world.inventory.own?.();
    const p: Promise<T> = fn().finally(() => {
      release?.();
      if (this.op === p) this.op = undefined;
    });
    this.op = p;
    return p;
  }

  /** Track RF44: item drops by first sighting (ms): a drop still lying there after PICKUP_FRESH_MS is not being picked up. */
  private readonly dropSeen = new Map<bigint, number>();

  /**
   * Track RF44: a fresh drop of `name` lies within the server's pickup reach of the body (the farm's box: 2 across, 1.5
   * down, 2.8 up), so a pickup into the stack the bite clicks with is on its way.
   */
  private noteDrops(): void {
    const now = performance.now();
    for (const [id, e] of this.d.world.entities) if (e.type === 'minecraft:item' && !this.dropSeen.has(id)) this.dropSeen.set(id, now);
  }

  private pickupNear(name: string): boolean {
    const st = this.d.loop.state as { pos?: Vec3; ready?: boolean };
    const p = st.pos;
    if (!p) return false;
    const now = performance.now();
    const bare = name.replace(/^minecraft:/, '');
    let near = false;
    for (const [id, e] of this.d.world.entities) {
      if (e.type !== 'minecraft:item') continue;
      const seen = this.dropSeen.get(id) ?? now;
      if (!this.dropSeen.has(id)) this.dropSeen.set(id, now);
      if (now - seen > PICKUP_FRESH_MS || e.item?.name.replace(/^minecraft:/, '') !== bare) continue;
      if (Math.abs(e.pos.x - p.x) <= PICKUP_REACH && Math.abs(e.pos.z - p.z) <= PICKUP_REACH && e.pos.y > p.y - 1.5 && e.pos.y < p.y + 2.8) near = true;
    }
    if (this.dropSeen.size > 512) for (const id of [...this.dropSeen.keys()]) if (!this.d.world.entities.has(id)) this.dropSeen.delete(id);
    return near;
  }

  private step(): void {
    this.installDiggerHook();
    this.noteDrops();
    if (this.d.inactive?.() || this.op) return;
    this.stats.passes++;
    const s = this.settings();
    const sk = this.d.skills;
    const busy = handsBusy(sk, this.d.world.inventory) || othersWindow(this.d.containers.open, performance.now()) || (this.d.containers.opening ?? false); // (Track RF45; Track RF55: an open under way)
    const self = this.eatState(); // the Hunger effect counted
    if (s.autoArmour && this.armourHolds === 0 && this.armourDirty && !this.fighting() && !busy) {
      this.armourDirty = false;
      if (this.armour.plan().length > 0) {
        void this.exclusive(() => this.armour.equip(), undefined);
        return;
      }
    }
    if (s.autoEat && wantsToEat(self) && this.n >= this.pauseEatUntil) {
      // from food 10 down the bite goes in even while walking: below 7 the body cannot sprint (a flight on foot at
      // food 6 was caught by zombies in bare idle nights)
      const urgent = eatWhileWalking(effectiveFood(self), self.health);
      const blocked = autoEatBlocked({ fighting: this.fighting(), health: self.health, busy, walking: this.walkGap.walking(sk.nav.busy), urgent, flight: this.flightNow?.(), held: this.eatHolds > 0 });
      if (!blocked && chooseFood(this.d.world.inventory.slots, self)) {
        void this.exclusive(() => this.eater.eat(), undefined);
        return;
      }
    }
    if (s.autoKeep && !this.fighting() && !busy && (this.keeperDirty || this.n - this.lastKeeper >= KEEPER_EVERY)) {
      this.keeperDirty = false;
      this.lastKeeper = this.n;
      if (this.keeper.plan().length > 0) void this.exclusive(() => this.keeper.pass(), undefined);
    }
  }

  /** Move a main-inventory stack into the hotbar (an empty slot) with the inventory screen open. */
  private async toHotbar(slot: number): Promise<number | string> {
    const inv = this.d.world.inventory;
    const it = inv.slots[slot];
    if (!it) return `slot ${slot} is empty`;
    if (slot < 9) return slot;
    let dst = -1;
    for (let i = 0; i < 9 && dst < 0; i++) if (!inv.slots[i]) dst = i;
    if (dst < 0) {
      // swap with the hotbar slot that is least useful: junk, else the last non-tool slot (keeper.ts pickHotbarVictim)
      dst = pickHotbarVictim(inv.slots, inv.selected, this.settings().junk);
      // Track B21: else a tool kept back for wear, a second one of a kind, any but a weapon (keeper.ts pickHotbarToolVictim)
      if (dst < 0) dst = pickHotbarToolVictim(inv.slots, inv.selected, this.toolOk);
      if (dst < 0) {
        this.log.warn(`hotbar: no slot to swap ${it.name} (slot ${slot}) into: every hotbar slot is a tool or the selected one`);
        return 'every hotbar slot is a tool or the selected one (no slot to swap the box into)';
      }
      const other = inv.slots[dst]!;
      // the kit's exchange (each stack's wire item kept: the box's contents stay known; rolled back when refused)
      const r = await this.requests.withScreen(() => this.exchange(slot, dst));
      if (!r.ok) {
        const why = 'reason' in r && r.reason ? r.reason : 'refused';
        this.log.warn(`hotbar: swapping ${it.name} (slot ${slot}) with ${other.name} (hotbar slot ${dst}) failed: ${why}`);
        return `the swap with the ${other.name} in hotbar slot ${dst} failed (${why})`;
      }
      this.log.info(`hotbar: ${it.name} moved from slot ${slot} to ${dst} (${other.name} exchanged into ${slot})`);
      return dst;
    } else {
      const r = await this.requests.withScreen(() => this.d.containers.move({ window: 0, slot }, { window: 0, slot: dst }, it.count));
      if (!r.ok) {
        this.log.warn(`hotbar: moving ${it.name} (slot ${slot}) into hotbar slot ${dst} failed: ${r.reason ?? 'refused'}`);
        return `the move into hotbar slot ${dst} failed (${r.reason ?? 'refused'})`;
      }
    }
    this.d.hotbar.noteRaw?.(dst, wireItemOf(inv.slots[dst], inv.rawItem(0, dst)));
    return dst;
  }
}

/** the same stack (name, count, and the stack id when both have one): a swap moves the stacks with their ids. */
export function sameStack(x: ItemStack | null, y: ItemStack | null): boolean {
  if (!x || !y) return x === y;
  if (x.name !== y.name || x.count !== y.count) return false;
  return x.stackId === undefined || y.stackId === undefined || x.stackId === y.stackId;
}
