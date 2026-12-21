// Track EV1 (decision 0176, docs/home.md "The ender vault", docs/dev/home.md "The ender vault"): the bot's ender chest
// as its vault, wired to the bot.
//
//   !vault [status]        the kit against the vault (one line; `status`: per theme, the Silk Touch pickaxe, the chore)
//   !vault fill            up to VAULT_FILL_STEPS chore steps now (anywhere an ender chest is to hand; the items only
//                          out of the chests at home when in reach of them)
//   !vault stop            stops `!vault fill`
//   !get silk_touch_pickaxe  tasks/process/silk.ts (the GetController's hook)
//   the chore              tasks/process/vault.ts (`autoVault`, off)
//   the uses               (a) the re-kit after a death (the emergency box, after the trip home); (b) the rocket refill
//                          of a flight short of rockets (chat/commands-fly.ts craftHere asks vaultControlOf); (c) the
//                          stash step's swap (skills/container/stash.ts viaVault: a full box in, an empty one out)
// The owner's goods: the vault takes only what the kit names, loose (never a shulker box out of the owner's chests: an
// empty one with no name only), never out of a chest that is part of a machine (the hopper smelter's: skills/food/finder.ts
// cookerMachine), never an item a build keeps (tasks/process/build.ts buildKindsOf), plain armour and tools only.
import { isShulkerBox } from '../skills/container/chest.ts';
import { boxSpots, stashFor } from '../skills/container/stash.ts';
import { chestMachine } from '../skills/container/machine.ts'; // Track RF59: the one machine-chest rule (a double chest by either half)
import { carriedBoxes, carriedSpares } from '../skills/home/boxing.ts';
import { heldBack } from '../skills/home/unloader.ts';
import { ROCKET, themeBox, countIn, rekitPlan, foodSurplus, noneToTake, takeableIn, vaultCard, vaultLine, themeWords, bulkWords, vaultComplete, type VaultAvail } from '../skills/home/vault.ts';
import { parseVaultKit, DEFAULT_VAULT_KIT, type VaultKit } from '../skills/home/vault-kit.ts';
import { VaultOps, movedWords } from '../skills/home/vault-ops.ts';
import { THROWAWAY_BLOCKS } from '../skills/survival/keeper.ts';
import { anvilDistance, ANVIL_REACH } from '../skills/items/anvil-use.ts';
import { isAnvil } from '../skills/items/anvil.ts';
import { nearBlockBound, nearWalk } from '../skills/nav/nearway.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { heldBySave } from '../skills/test/guard.ts';
import { respawnClaimed } from '../skills/test/recovery.ts';
import { buildKindsOf } from '../tasks/process/build.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { WorkProcess } from '../tasks/process/recover.ts';
import { homeAnvil } from '../tasks/process/repair.ts';
import { ANVIL_IRON, fetchSilkPickaxe, isSilkBook, makeSilkPickaxe, silkAway, silkCarriedLine, silkLine, silkResult, silkStock, type SilkDeps, type SilkReport } from '../tasks/process/silk.ts';
import { silkTable } from './commands-silk-table.ts'; // Track ST1
import { runVault, setVaultControl, VAULT_FILL_STEPS, VAULT_THREAT, VaultChore, passWords, type VaultWork } from '../tasks/process/vault.ts';
import { choreThreatOf, fightThreatDeps } from '../tasks/mend-threat.ts';
import { RESPAWN_WALK_MAX, type RespawnHook } from '../tasks/respawn.ts';
import { afterDeathOf } from '../tasks/after-death.ts';
import { setGearWants } from '../skills/inventory/owned.ts';
import type { ChestRecord } from '../world/cache/chests.ts';
import type { Vec3 } from '../world/types.ts';
import { FOODS } from '../skills/survival/eat.ts';
import { plural } from '../core/style.ts';
import { craftControlOf } from './commands-craft.ts';
import { isChoreTime } from './commands-food.ts';
import { getControllerOf } from './commands-get.ts';
import { homeAreaOf, homeControlOf } from './commands-home.ts';
import { repairControlOf } from './commands-repair.ts';
import { survivalKitOf } from './commands-survival.ts';
import { silkSlot, type EnderMemory, type EnderSessionOptions } from '../skills/home/ender.ts';
import { KEEP_LOOSE } from '../skills/inventory/room.ts';
import { flightKitMemoryOf } from '../skills/fly/kit.ts';
import { craftLine } from '../skills/craft/crafter.ts';
import { CANE, GUNPOWDER, isPlainRocketRecipe, materialCounts, PAPER, recipeFlight, ROCKET_FLIGHT, rocketRecipe } from '../skills/fly/rockets.ts';
import { planVaultRockets, rocketMakeLine, VAULT_CRAFT_MS, type VaultRocketInput } from '../skills/home/vault-rockets.ts';
import type { VaultMade } from '../skills/home/vault-ops.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

export interface VaultCommandExtra {
  respawn?: { afterRespawn(hook: RespawnHook): void };
  clock?: { readonly time: number | undefined };
}

/** A name the home chests gave none of (the take refused every stack there) is not asked for again this long. */
export const HOME_MISS_MS = 60 * 60_000;
/** The vault's view of the chests at home is kept this long (ms). */
const RECORDS_MS = 2_000;
/** Track RF36: the emergency box's wants as the junk rule reads them are kept this long (ms). */
const GEAR_WANTS_MS = 2_000;
/** The ender chest for the vault's uses away from the chore: one standing within 16, the carried one with Silk Touch. */
const AWAY: EnderSessionOptions = { needSilk: true, walkR: 0 };
/** The stash step's: one standing within reach of where the job is, or the carried one with Silk Touch. */
const STASH: EnderSessionOptions = { needSilk: true, findR: 6, walkR: 0 };

const bare = (n: string): string => n.replace(/^minecraft:/, '');
/** Track RF47: the rocket recipe the vault crafts (as `!rockets`'s: 1 paper and 1 gunpowder for 3, no star). */
const plainRocket = { recipe: (r: Parameters<typeof isPlainRocketRecipe>[0]) => isPlainRocketRecipe(r) && recipeFlight(r) === ROCKET_FLIGHT };
/** Track RF47: after a craft for the vault that made nothing, no craft is tried again this long (the status says why). */
export const CRAFT_MISS_MS = HOME_MISS_MS;

/** `!vault` arguments. */
export function parseVaultArgs(args: readonly string[]): 'line' | 'status' | 'fill' | 'stop' | { error: string } {
  const a = (args[0] ?? '').toLowerCase();
  if (args.length === 0) return 'line';
  if (args.length === 1 && (a === 'status' || a === 'fill' || a === 'stop')) return a;
  return { error: 'usage: !vault [status|fill|stop]' };
}

export function registerVaultCommands(d: CommandDeps, extra: VaultCommandExtra = {}): VaultOps | undefined {
  const { pve, world, mobility, processes } = d;
  const hc = homeControlOf(d.task);
  if (!pve || !world || !mobility || !processes || !hc?.ender || !hc.enderMemory) {
    d.chat.register({ name: 'vault', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('vault')) });
    return undefined;
  }
  const task = d.task;
  const log = d.log;
  const inv = world.inventory;
  const ender = hc.ender;
  const enderMemory = (): EnderMemory => hc.enderMemory!();
  const logistics = hc.logistics;
  const pos = (): Vec3 => mobility.loop.state.pos;
  const kit = (): VaultKit => {
    try {
      return parseVaultKit(String(d.settings.get('vaultKit')));
    } catch {
      return { ...DEFAULT_VAULT_KIT };
    }
  };
  /** A chest that is part of a machine (the owner's hopper smelter): never opened for the vault. */
  const machine = (r: ChestRecord): boolean => chestMachine(world, { x: r.x, y: r.y, z: r.z }) !== undefined;
  /** Items a build keeps (its materials, its boxes). */
  const buildKeeps = (name: string): boolean => {
    const b = buildKindsOf(task);
    return b.items.includes(name) || b.boxes.includes(name);
  };
  const homeMiss = new Map<string, number>();
  // the chests the vault may take from (read, reachable, no shulker box block, no machine's), kept RECORDS_MS: the
  // chore's look asks it for every name of the kit
  let recs: { at: number; list: ChestRecord[] } | undefined;
  const records = (): ChestRecord[] => {
    const now = Date.now();
    if (recs && now - recs.at < RECORDS_MS) return recs.list;
    recs = { at: now, list: logistics.records().filter((r) => r.readAt > 0 && !r.unreachable && !isShulkerBox(r.kind) && !machine(r)) };
    return recs.list;
  };
  /** The chests at home are in reach (the vault never starts a trip home for its items). */
  const homeNear = (): boolean => logistics.inReach().inReach;
  const atHome = (name: string, plain = false): number => {
    if (buildKeeps(name) || Date.now() - (homeMiss.get(name) ?? -Infinity) < HOME_MISS_MS || !homeNear()) return 0;
    return records().reduce((a, r) => a + takeableIn(r, name, plain), 0); // Track RF36: plain needs count the plain ones
  };
  /** Track RF36: of `name`, what the chests at home hold in shulker boxes (never taken: `only in boxes at home`). */
  const boxedAtHome = (name: string): number => (buildKeeps(name) || !homeNear() ? 0 : records().reduce((a, r) => a + (r.inBoxes?.[name] ?? 0), 0));
  /** Track RF42: of `name`, the pieces the chests at home hold loose with an enchantment (a plain need takes none: `only enchanted at home`). */
  const enchantedAtHome = (name: string): number => (buildKeeps(name) || !homeNear() ? 0 : records().reduce((a, r) => a + Math.min(r.contents[name] ?? 0, r.enchanted?.[name] ?? 0), 0));
  /** Track RF36: the bot's own food keep in hunger points (the jobs' stock, the hunt's floor). */
  const foodKeep = (): number => Math.max(Number(d.settings.get('foodStock')) || 0, Number(d.settings.get('foodMin')) || 0);
  /** Of `name`, what the bot carries loose over its own keep: throwaway blocks over the unload's reserve, rockets over fireworksKeep. */
  const surplus = (name: string, planned?: ReadonlyMap<string, number>): number => {
    if (KEEP_LOOSE.has(name)) return 0;
    const flat = inv.slots.slice(0, 36).flatMap((s, i) => (s && s.count > 0 ? [{ slot: i, name: bare(s.name), count: s.count }] : []));
    const carried = flat.reduce((a, s) => a + (s.name === name ? s.count : 0), 0);
    if (carried <= 0) return 0;
    // Track RF36: food over the bot's own food keep (in hunger points over every food it carries, less what this pass
    // takes of its food already): on the Realm the kit's 32 cooked beef came out of the home's while the bot carried 32
    if (FOODS[name]) return foodSurplus(flat, name, foodKeep(), planned);
    if (name === ROCKET) return Math.max(0, inv.slots.slice(9, 36).reduce((a, s) => a + (s && bare(s.name) === ROCKET ? s.count : 0), 0) - Number(d.settings.get('fireworksKeep')));
    if (!THROWAWAY_BLOCKS.includes(name)) return 0;
    const min = Number(d.settings.get('throwawayMin'));
    const held = heldBack(flat, Number.isFinite(min) && min >= 0 ? { reserve: min } : {}).all.get(name) ?? 0;
    return Math.max(0, carried - held);
  };
  const keepName = (): string => logistics.keepName();
  const flightBoxSlot = (): number | undefined => flightKitMemoryOf(task).namedBoxSlot;

  // ---- Track RF47: the rockets the vault makes ---------------------------------------------------------------------
  // (skills/home/vault-rockets.ts): crafted from the loose paper, gunpowder and sugar cane of the chests at home the vault
  // may take (the same count as any of its items: never a box's, a machine's chest or a kind a build keeps), the flight
  // kit's round kept; a craft that made nothing is not tried again for CRAFT_MISS_MS
  let craftMiss: { at: number; why: string } | undefined;
  const missNow = (): { why: string; mins: number } | undefined => {
    if (!craftMiss) return undefined;
    const left = CRAFT_MISS_MS - (Date.now() - craftMiss.at);
    return left > 0 ? { why: craftMiss.why, mins: Math.max(1, Math.ceil(left / 60_000)) } : undefined;
  };
  const rocketInput = (short: number): VaultRocketInput => {
    const m = materialCounts(inv.slots);
    const cc = craftControlOf(task);
    const mine = (name: string, n: number): number => (buildKeeps(name) ? 0 : n);
    return {
      short,
      carried: { paper: mine(PAPER, m.paper), gunpowder: mine(GUNPOWDER, m.gunpowder), cane: mine(CANE, m.cane) },
      home: { paper: atHome(PAPER), gunpowder: atHome(GUNPOWDER), cane: atHome(CANE) },
      keep: Math.max(0, Number(d.settings.get('fireworksKeep')) || 0),
      table: inv.slots.slice(0, 36).some((x) => !!x && x.count > 0 && bare(x.name) === 'crafting_table') || (cc?.crafter.tablesAround().length ?? 0) > 0,
      recipe: !!cc && rocketRecipe(cc.recipes.byOutput(ROCKET)) !== undefined,
      free: inv.freeSlots().length,
    };
  };
  /** Rockets the vault could make now (0 while a failed craft's wait runs). */
  const canMake = (names: readonly string[]): number => (names.includes(ROCKET) && kit().rockets > 0 && !missNow() ? planVaultRockets(rocketInput(kit().rockets)).rockets : 0);
  const makeWhy = (names: readonly string[]): string | undefined => {
    if (!names.includes(ROCKET) || kit().rockets <= 0) return undefined;
    const miss = missNow();
    if (miss) return `the last craft made none: ${miss.why}; again in ${miss.mins} min`;
    const p = planVaultRockets(rocketInput(kit().rockets));
    return p.rockets > 0 ? undefined : (p.limit ?? 'nothing to make them from');
  };
  /** Up to `n` rockets crafted loose for the box (the materials out of the chests at home first). */
  const craftRockets = async (n: number, cancelled: () => boolean): Promise<VaultMade & { tried: boolean }> => {
    const s = supplyOf(task);
    const cc = craftControlOf(task);
    if (!s || !cc) return { got: 0, why: 'no supply layer or crafter', tried: false };
    const plan = planVaultRockets(rocketInput(n));
    if (plan.crafts <= 0) return { got: 0, why: plan.limit ?? 'nothing to make them from', tried: false };
    const end = Date.now() + VAULT_CRAFT_MS;
    const timeUp = (): boolean => Date.now() > end;
    const c = (): boolean => cancelled() || timeUp();
    const carried0 = materialCounts(inv.slots);
    const take = async (item: string, k: number): Promise<void> => {
      if (k <= 0 || c()) return;
      await s.ensure(item, s.loose(item) + k, { cancelled: c, home: true, boxes: false, pick: { skip: machine, looseOnly: true } });
    };
    await take(GUNPOWDER, plan.gunpowder);
    await take(PAPER, plan.paper);
    let cane = 0;
    if (plan.paperMade > 0 && !c()) {
      await take(CANE, plan.cane);
      const pr = c() ? undefined : await cc.crafter.craft(PAPER, plan.paperMade, c);
      if (pr) log.info(`vault: ${craftLine(pr)}`);
      cane = pr?.used[CANE] ?? 0;
    }
    if (cancelled()) return { got: 0, why: 'interrupted', tried: false };
    // never under the carried part of the flight kit's round (the crafter takes from every loose stack)
    const m = materialCounts(inv.slots);
    const crafts = Math.min(plan.crafts, m.gunpowder - Math.min(carried0.gunpowder, plan.round), m.paper - Math.min(carried0.paper, plan.round));
    if (crafts <= 0) return { got: 0, why: timeUp() ? 'out of time before the craft' : `the paper and gunpowder did not come out of the chests at home (${m.paper} paper, ${m.gunpowder} gunpowder carried)`, tried: true };
    const r = await cc.crafter.craft(ROCKET, crafts * 3, c, plainRocket);
    log.info(`vault: ${craftLine(r)}`);
    const used: Record<string, number> = {};
    for (const [k, v] of Object.entries(r.used)) used[bare(k)] = v;
    return { got: r.crafted, used, cane, tried: true, ...(r.crafted < crafts * 3 ? { why: r.crafted > 0 ? `${r.crafted} of ${crafts * 3} made (${r.reason.replace(/_/g, ' ')})` : `the craft: ${r.reason.replace(/_/g, ' ')}` } : {}) };
  };

  const ops = new VaultOps({
    ender,
    skills: {
      depositSlots: (v, m) => mobility.skills.chest?.depositSlots(v, m) ?? Promise.resolve({ ok: false, reason: 'no_containers', moved: {}, total: 0, requests: 0, errors: 0 }),
      take: (v, s, n, prefer) => mobility.skills.chest?.take(v, s, n, prefer) ?? Promise.resolve({ ok: false, reason: 'no_containers', moved: 0 }),
    },
    memory: enderMemory,
    get boxes() {
      return supplyOf(task)!.ops;
    },
    inventory: inv,
    kit,
    keepName,
    flightBoxSlot,
    mendingElytra: () => d.settings.get('vaultMendingElytra') === true,
    fromHome: async (name, n, accept, cancelled, plain) => {
      const s = supplyOf(task);
      if (!s) return { got: 0, why: 'no supply layer' };
      if (buildKeeps(name)) return { got: 0, why: 'kept for a build' };
      const before = s.loose(name);
      // Track RF36: a chest whose read says it holds none the vault may take (all of the name enchanted) is not opened
      const none = (r: ChestRecord): boolean => noneToTake(r, name, plain === true);
      const r = await s.ensure(name, before + n, { cancelled, home: true, boxes: false, pick: { accept, skip: (rec) => machine(rec) || none(rec), looseOnly: true } });
      const got = Math.max(0, s.loose(name) - before);
      if (got === 0 && !cancelled()) homeMiss.set(name, Date.now());
      return { got, why: r.reason };
    },
    surplus,
    atHome: (name, plain) => atHome(name, plain),
    make: async (name, n, cancelled) => {
      if (name !== ROCKET || n <= 0) return { got: 0 };
      const miss = missNow();
      if (miss) return { got: 0, why: `the last craft made none: ${miss.why}` };
      const r = await craftRockets(n, cancelled);
      if (r.tried && r.got <= 0 && !cancelled()) {
        craftMiss = { at: Date.now(), why: r.why ?? 'none made' };
        log.info(`vault: no rockets made for the box: ${craftMiss.why}; no craft for the vault for ${Math.round(CRAFT_MISS_MS / 60_000)} min`);
      }
      return { got: r.got, ...(r.why ? { why: r.why } : {}), ...(r.used ? { used: r.used } : {}), ...(r.cane ? { cane: r.cane } : {}) };
    },
    spareBox: (cancelled) => (homeNear() ? logistics.spareBox(cancelled, machine) : Promise.resolve('the chests at home are not in reach')),
    boxOk: (name) => !buildKeeps(bare(name)),
    holdArmour: () => survivalKitOf(task)?.holdArmour() ?? (() => undefined),
    log,
  });
  const avail = (): VaultAvail => ({
    have: (names, plain) => names.reduce((a, n) => a + surplus(n) + atHome(n, plain === true), 0) + canMake(names), // Track RF47: rockets it can make
    makeWhy, // Track RF47
    boxed: (names) => names.reduce((a, n) => a + boxedAtHome(n), 0),
    enchanted: (names) => names.reduce((a, n) => a + enchantedAtHome(n), 0), // Track RF42
    spareBox: carriedSpares(carriedBoxes(inv, keepName(), flightBoxSlot())).some((b) => !inv.slots[b.slot]?.customName && !buildKeeps(bare(b.name))) || (homeNear() && records().some((r) => r.boxes.empty > 0)),
  });

  // ---- the Silk Touch pickaxe -----------------------------------------------------------------------------------
  const anvilNear = (): Vec3 | undefined => {
    const find = (o: Vec3, r: number): Vec3[] => world.find((b) => isAnvil(b.name), { origin: { x: Math.floor(o.x), y: Math.floor(o.y), z: Math.floor(o.z) }, radius: r, max: 8 }).map((p) => ({ x: p.x, y: p.y, z: p.z }));
    const h = task.home?.get();
    return (h ? homeAnvil({ anvils: find, settings: d.settings }, h) : undefined) ?? find(pos(), 16)[0];
  };
  const silkDeps: SilkDeps = {
    inventory: inv,
    records: () => logistics.records(),
    skip: machine,
    level: () => world.self.level,
    take: async (name, pick, cancelled) => {
      const s = supplyOf(task);
      if (!s) return { why: 'no supply layer' };
      const before = inv.slots.slice(0, 36).map((x) => (x && x.count > 0 ? `${x.name}:${x.count}:${(x.enchants ?? []).map((e) => e.id).join('.')}` : ''));
      const r = await s.ensure(name, s.loose(name) + 1, { cancelled, home: true, boxes: false, pick: { accept: pick.accept, ...(pick.rank ? { rank: pick.rank } : {}), ...(pick.chest ? { chest: pick.chest } : {}), skip: (rec) => (pick.anyChest !== true && machine(rec)) || (pick.skip?.(rec) ?? false), looseOnly: true } }); // Track RF52: a take-back asks a machine's chest too
      const slot = inv.slots.slice(0, 36).findIndex((x, i) => !!x && x.count > 0 && bare(x.name) === name && pick.accept(x) && `${x.name}:${x.count}:${(x.enchants ?? []).map((e) => e.id).join('.')}` !== before[i]);
      return slot >= 0 ? { slot } : { why: r.reason ?? 'none came' };
    },
    anvil: anvilNear,
    makeAnvil: async (cancelled) => {
      const s = supplyOf(task);
      const cc = craftControlOf(task);
      if (!s || !cc) return { why: 'no supply layer or crafter' };
      const blocks = records().reduce((a, r) => a + (r.contents.iron_block ?? 0), 0);
      const need: [string, number][] = blocks >= 3 ? [['iron_block', 3], ['iron_ingot', 4]] : [['iron_ingot', ANVIL_IRON]];
      for (const [item, n] of need) {
        if (s.loose(item) >= n) continue;
        await s.ensure(item, n, { cancelled, home: true, boxes: false, pick: { skip: machine, looseOnly: true } });
        if (cancelled()) return { why: 'interrupted' };
        if (s.loose(item) < n) return { why: `only ${s.loose(item)} ${item} came out of the chests at home` };
      }
      const r = await cc.crafter.craft('anvil', 1, cancelled);
      if (inv.count('anvil') < 1) return { why: `the craft: ${r.reason.replace(/_/g, ' ')}` };
      const p = pos();
      const feet = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
      for (const at of boxSpots((q) => world.blockAt(q), feet)) {
        const pl = await mobility.skills.place(at, { item: 'anvil' });
        if (cancelled()) return { why: 'interrupted' };
        if (pl.ok && isAnvil(world.blockAt(at)?.name ?? '')) return { at };
      }
      return { why: 'no cell beside me to set it down' };
    },
    pickUpAnvil: async (at, cancelled) => {
      const r = await mobility.skills.dig(at);
      if (cancelled()) return 'interrupted';
      if (!r.ok) return `the dig: ${r.reason ?? 'failed'}`;
      await mobility.skills.collect(4, 100, { origin: { x: at.x + 0.5, y: at.y, z: at.z + 0.5 }, filter: (i) => isAnvil(i.name) });
      return undefined;
    },
    walkTo: async (p) => {
      const bound = nearBlockBound(pos(), p); // an anvil near the body: a near way only (nav/nearway.ts)
      return nearWalk(await mobility.skills.goto({ type: 'getToBlock', p, reach: ANVIL_REACH - 0.5 }, { allowBreak: false, timeoutTicks: 1200, ...bound }), bound.maxWay);
    },
    inReach: (p) => anvilDistance(pos(), p) <= ANVIL_REACH,
    use: (at, u, predict) => {
      const a = repairControlOf(task)?.d.anvil;
      return a ? a.use(at, u, predict) : Promise.resolve({ ok: false, slot: u.input, reason: 'no_anvil' as const });
    },
    log,
  };
  const cancelSkills = (): void => {
    if (pve.mover.nav.busy) pve.mover.cancel();
    d.skills?.cancel();
  };
  const table = silkTable(d, { machine, records, buildKeeps, homeNear, silkDeps });
  /** Track ST1: the chore's look at the enchanting table's plan holds this long. */
  const TABLE_DUE_MS = 10 * 60_000;
  /**
   * Track RF42: Silk Touch pickaxes lying in the chests at home (the chest memory). Track RF52 (Realm check 48): a
   * machine's chest too (the bot's own in a hopper line's chest was unseen and a new one was made from an owner's book).
   */
  const storedSilk = (): number => silkStock(logistics.records(), machine).stored ?? 0;
  /** Track RF52: recorded in chests at home no walk reaches (none is made while one lies there). */
  const awaySilk = (): number => silkStock(logistics.records(), machine).storedAway ?? 0;
  /** A Silk Touch book at home (one counted, books not read yet) or carried: the anvil's job, not the table's. */
  const bookPath = (): boolean => {
    const st = silkStock(logistics.records(), machine);
    return st.books + st.unread > 0 || inv.slots.slice(0, 36).some((x) => isSilkBook(x));
  };
  /**
   * The Silk Touch pickaxe's job is due: none carried, a book may be at home (one counted, or books not read yet); Track
   * ST1: with none there and silkByTable on, the enchanting table's job when its plan holds.
   */
  let tableDue: { at: number; ok: boolean } | undefined;
  const silkDue = (): boolean => {
    if (silkSlot(inv.slots) >= 0 || !homeNear()) return false;
    if (storedSilk() > 0) return true; // Track RF42: one in the chests at home is taken, no levels spent
    if (awaySilk() > 0) return false; // Track RF52: one out of reach: no other is made
    const st = silkStock(logistics.records(), machine);
    if (bookPath()) return st.picks > 0 && (world.self.level ?? 0) >= 4 && anvilNear() !== undefined;
    if (d.settings.get('silkByTable') !== true) return false;
    // the table's plan looks for a spot (tens of ms to a few hundred): once every TABLE_DUE_MS for the chore's looks
    const now = Date.now();
    if (!tableDue || now - tableDue.at >= TABLE_DUE_MS) tableDue = { at: now, ok: table.plan().plan.ok };
    return tableDue.ok;
  };
  /**
   * The job: the anvil's with a book at home, else (Track ST1) the table's; the anvil's that found no book goes on to the
   * table's when `byTable` (the command always, the chore with silkByTable on).
   */
  const silkJob = async (cancelled: () => boolean, byTable: boolean): Promise<SilkReport> => {
    // Track RF42: one in the chests at home first (RC40: the unload had stored the bot's own, the job planned a new one).
    // Track RF52 (RC48): any chest, a machine's too; one that stays where it lies (out of reach, or it did not come out)
    // ends the job with nothing made; only a record the take proved stale lets the make go on
    if (silkSlot(inv.slots) < 0 && storedSilk() + awaySilk() > 0) {
      const f = await fetchSilkPickaxe(silkDeps, cancelled);
      if (f) return f;
      log.info('silk: the stored one is gone from the chests at home: making one');
    }
    if (silkSlot(inv.slots) >= 0 || bookPath()) {
      const r = await makeSilkPickaxe(silkDeps, cancelled);
      if (r.ok || r.interrupted || cancelled() || bookPath() || !byTable) return r;
      const p = table.plan();
      if (!p.plan.ok || p.site.kind === 'none') return r;
      log.info(`silk: ${r.line}; ${p.plan.line}`);
      return table.run(p.plan, p.site, cancelled);
    }
    const p = table.plan();
    if (!p.plan.ok || p.site.kind === 'none') return { ok: false, line: p.plan.line };
    return table.run(p.plan, p.site, cancelled);
  };
  // Track RF42: the home chore takes a stored Silk Touch pickaxe back by itself while the bot carries an ender chest
  // (on the Realm the idle unload had stored the bot's own; only that pickaxe picks the ender chest up again)
  hc.silk = {
    due: () => silkSlot(inv.slots) < 0 && inv.count('ender_chest') > 0 && storedSilk() > 0,
    fetch: async (cancelled) => {
      const r = await fetchSilkPickaxe(silkDeps, cancelled);
      return r ? { took: r.ok, line: r.line } : undefined;
    },
  };
  const getC = getControllerOf(task);
  if (getC)
    getC.silkPickaxe = () => {
      // Track RF53 (Realm check 49: the start line named the anvil plan though one was carried): carried, the answer alone
      const have = silkSlot(inv.slots);
      if (have >= 0) return { have: silkCarriedLine(have) };
      // Track RF52: one recorded only where no walk gets to it: said, nothing made
      const away = silkSlot(inv.slots) < 0 ? silkAway(logistics.records()) : undefined;
      if (away) return { error: away.line };
      if (silkSlot(inv.slots) < 0 && storedSilk() > 0) {
        // Track RF42: the one in the chests at home (made only when it does not come out)
        const proc = processes.add(new WorkProcess('get', 'get silk_touch_pickaxe: the one in the chests at home', async (cancelled) => silkResult(await silkJob(cancelled, true)), cancelSkills));
        return { process: proc, done: proc.result, start: `getting a silk_touch_pickaxe: ${storedSilk() === 1 ? 'the one' : `one of the ${storedSilk()}`} in the chests at home`, from: 'the chests at home' };
      }
      if (silkSlot(inv.slots) < 0 && !bookPath()) {
        // Track ST1: no Silk Touch book at home: the enchanting table's plan, or what stands in its way
        const p = table.plan();
        if (!p.plan.ok || p.site.kind === 'none') return { error: p.plan.line };
        const plan = p.plan;
        const site = p.site;
        const proc = processes.add(new WorkProcess('get', 'get silk_touch_pickaxe: Silk Touch at an enchanting table', async (cancelled) => silkResult(await table.run(plan, site, cancelled)), cancelSkills));
        return { process: proc, done: proc.result, start: plan.line, from: 'an enchanting table' };
      }
      // Track RF36: a failure's reason in the result (the away note said `job get failed` with no why)
      const proc = processes.add(new WorkProcess('get', 'get silk_touch_pickaxe: a Silk Touch book on a diamond pickaxe', async (cancelled) => silkResult(await silkJob(cancelled, true)), cancelSkills));
      return { process: proc, done: proc.result };
    };

  // ---- the chore and `!vault fill` -------------------------------------------------------------------------------
  const work = (o: EnderSessionOptions): VaultWork => ({
    diff: () => ops.diff(),
    avail,
    enderWhy: () => ender.why(o),
    read: async (cancelled) => {
      const r = await ender.session(cancelled, () => Promise.resolve(true), o);
      return { ok: r.ok, ...(r.reason ? { why: r.reason } : {}) };
    },
    fill: (step, cancelled) => ops.fill(step, cancelled, o),
    silkDue,
    silk: (cancelled) => silkJob(cancelled, d.settings.get('silkByTable') === true),
  });
  const threat = choreThreatOf(fightThreatDeps(world, pve), pos, VAULT_THREAT);
  const chore = processes.add(
    new VaultChore({
      settings: d.settings,
      processes,
      work: work({ needSilk: true, walkR: 0 }),
      home: () => task.home?.get(),
      homeArea: homeAreaOf(task),
      position: pos,
      isDay: () => isChoreTime(extra.clock?.time),
      threat,
      idle: () => !respawnClaimed(task) && !heldBySave(task, 'the vault chore'),
      cancel: cancelSkills,
      log,
    }),
  );

  // ---- (b) the rocket refill --------------------------------------------------------------------------------------
  const rockets = async (need: number, alive: () => boolean): Promise<number> => {
    const b = themeBox(ops.ledger(), 'rockets');
    const inBox = b ? countIn(b.contents, [ROCKET]) : 0;
    if (!b || inBox <= 0 || need <= 0) return 0;
    if (ender.why(AWAY)) return 0;
    const want = Math.min(inBox, Math.max(need, 64));
    const before = inv.count(ROCKET);
    const r = await ops.takeFrom('rockets', { names: [ROCKET], want }, () => !alive(), AWAY);
    const got = Math.max(0, inv.count(ROCKET) - before);
    log.info(`vault: ${plural(got, 'rocket')} out of the rocket box for a flight short of ${need}${r.why ? ` (${r.why})` : ''}`);
    return got;
  };
  setVaultControl(task, {
    chore,
    rockets,
    card: () => vaultCard(ops.diff(), silkLine(silkSlot(inv.slots) >= 0, silkStock(logistics.records(), machine)), d.settings.get('autoVault') === true, chore.running ? 'filling now' : chore.lastWhy),
  });

  // ---- (c) the stash step's swap ----------------------------------------------------------------------------------
  const stash = stashFor(processes);
  if (stash)
    stash.vault = {
      ready: () => kit().bulk > 0 && ender.why(STASH) === undefined && (ender.pick(STASH).near !== undefined || ender.silk()),
      empties: () => ops.diff().bulk.empty,
      room: () => enderMemory().free(),
      swap: (full, takeEmpty, cancelled) => ops.swap(full, takeEmpty, cancelled, STASH),
    };

  // ---- Track RF36: the junk rule never throws what the emergency box is short of ------------------------------------
  // (skills/inventory/owned.ts guardedNames: the armour and tool parts the box lacks, while the vault is in use: an
  // emergency box in it, or autoVault on); kept GEAR_WANTS_MS
  let wants: { at: number; names: string[] } | undefined;
  setGearWants(inv, () => {
    const now = Date.now();
    if (wants && now - wants.at < GEAR_WANTS_MS) return wants.names;
    const k = kit();
    const l = ops.ledger();
    const inUse = k.emergency && l.readAt > 0 && (themeBox(l, 'emergency') !== undefined || d.settings.get('autoVault') === true);
    const t = inUse ? ops.diff().themes.find((x) => x.theme === 'emergency') : undefined;
    const names = t ? t.needs.filter((n) => n.short > 0 && n.need.plain === true).flatMap((n) => n.need.names) : [];
    wants = { at: now, names };
    return names;
  });

  // ---- (a) the re-kit after a death -------------------------------------------------------------------------------
  // Track RF36 (tasks/after-death.ts): after a death that lost the bot's things the chores wait for this hook (the trip
  // home before it, the sweep of its own drops first); the ender chest is judged from home and from the respawn point
  // as well as from the body, walked to and judged again; a re-kit that still cannot run is said once
  extra.respawn?.afterRespawn(async (feet, _death, signal) => {
    if (signal.aborted || respawnClaimed(task)) return;
    const ad = afterDeathOf(task);
    const lost = ad?.lostGear() === true;
    // the bot's own drops first (picked up, they are its gear again): the re-kit fills only what is still missing
    if (ad && lost) await ad.settle(() => signal.aborted);
    if (signal.aborted) return;
    const sk = survivalKitOf(task);
    const plan = rekitPlan(kit(), ops.ledger(), sk?.armour.worn() ?? [], inv.slots, lost && ad ? ad.carriedBefore() : undefined);
    // said in chat only after a death that lost the bot's things, with an emergency box in the vault (a bot with no vault
    // in use says nothing)
    const tell = (why: string): void => {
      const line = `vault: no re-kit after my death: ${why}`;
      const say = lost && themeBox(ops.ledger(), 'emergency') !== undefined;
      log.info(line);
      if (say) d.chat.say(line, { level: 'normal', priority: 'alert' });
    };
    if (plan.why) {
      if (plan.why === 'I still have my gear' || plan.why.startsWith('no emergency box in the kit')) log.debug(`vault: no re-kit after the death: ${plan.why}`);
      else tell(plan.why);
      return;
    }
    let why = ender.why({ needSilk: true });
    if (why) {
      const home = task.home?.get();
      for (const c of [...(home ? [{ at: { x: home.x + 0.5, y: home.y, z: home.z + 0.5 }, home: true }] : []), { at: feet, home: false }]) {
        if (ender.why({ needSilk: true, from: c.at }) !== undefined) continue;
        log.info(`vault: an ender chest is to hand from ${c.home ? 'home' : 'where I respawned'}: going there for the re-kit`);
        const r = c.home
          ? await pve.returnHome('re-kit', { timeoutTicks: 6000, walkMax: RESPAWN_WALK_MAX })
          : await mobility.skills.goto({ type: 'near', p: { x: Math.floor(c.at.x), y: Math.floor(c.at.y), z: Math.floor(c.at.z) }, r: 2 }, { timeoutTicks: 2400 });
        if (signal.aborted) return;
        why = ender.why({ needSilk: true });
        if (!why) break;
        if (!r.ok) why = `${why} (the walk ${c.home ? 'home' : 'to where I respawned'}: ${r.reason ?? 'failed'})`;
      }
    }
    if (why) return tell(why);
    // the automatic armour step held while the box is emptied (a piece worn mid-take leaves the take's count short), the
    // armour put on after
    const release = sk?.holdArmour();
    let r: Awaited<ReturnType<typeof ops.takeFrom>>;
    try {
      r = await ops.takeFrom('emergency', plan.only, () => signal.aborted, { needSilk: true });
    } finally {
      release?.();
    }
    if (signal.aborted) return;
    // the armour on: the automatic armour step may be at it already (equip answers `busy` while it runs: wait for it)
    for (let i = 0; r.ok && sk && i < 10 && !signal.aborted; i++) {
      const eq = await sk.equip();
      if (eq.reason !== 'busy') break;
      await new Promise((res) => setTimeout(res, 300));
    }
    const wearing = sk?.armour.worn().filter((w) => !!w).length ?? 0;
    const items = Object.values(r.taken).reduce((a, v) => a + v, 0);
    if (!r.ok) return tell(r.why ?? 'the emergency box gave nothing');
    const line = `vault: re-kitted from my emergency box (${plural(items, 'item')}${plan.parts ? `: ${plan.parts.join(', ')}` : ''})${wearing ? `; wearing ${plural(wearing, 'piece')}` : ''}`;
    log.info(`${line}: ${movedWords(r.taken)}`);
    d.chat.say(line, END_LINE);
  });

  // ---- !vault -------------------------------------------------------------------------------------------------------
  let filling: WorkProcess<string> | undefined;
  const statusLines = (): string[] => {
    const diff = ops.diff();
    const lines = [vaultLine(diff)];
    if (diff.readAt > 0) for (const t of diff.themes) if (t.slot !== undefined && t.short > 0 && t.theme === 'emergency') lines.push(`vault: ${themeWords(t)}`);
    // Track RF47: the rockets it can make for the box, and what limits them (`paper: 12 left`)
    const rk = diff.readAt > 0 ? diff.themes.find((t) => t.theme === 'rockets' && t.short > 0) : undefined;
    if (rk) {
      const need = rk.needs[0]!;
      const rest = Math.max(0, rk.short - surplus(ROCKET) - atHome(ROCKET));
      if (rest > 0) lines.push(`vault: ${rocketMakeLine(need.have, need.need.count, planVaultRockets(rocketInput(rest)), missNow())}`);
    }
    lines.push(`vault: ${silkLine(silkSlot(inv.slots) >= 0, silkStock(logistics.records(), machine))}`);
    const c = chore;
    lines.push(`vault: autoVault ${d.settings.get('autoVault') ? 'on' : 'off'}${c.running ? ', filling now' : c.lastWhy ? ` (${c.lastWhy})` : ''}${ender.why(AWAY) ? `; ${ender.why(AWAY)}` : ''}`);
    return lines;
  };
  d.chat.register({
    name: 'vault',
    help: '[status|fill|stop] (my ender vault: boxes of rockets, an emergency kit, spare elytras and empty boxes in my ender chest, by vaultKit; fill: fill them now from the chests at home)',
    tier: 'more',
    group: 'home',
    example: '!vault status',
    auto: 'with autoVault on, idle at home by day I fill the vault from the chests at home; after a death I re-kit from the emergency box; a flight short of rockets takes them from the rocket box',
    run: ({ reply, args }) => {
      const p = parseVaultArgs(args);
      if (typeof p !== 'string') return reply(p.error);
      if (p === 'line') return reply(vaultLine(ops.diff()));
      if (p === 'status') {
        for (const l of statusLines()) reply(l);
        return;
      }
      if (p === 'stop') {
        if (!filling || filling.done) return reply('vault: nothing to stop');
        processes.stop(filling, 'stopped');
        return reply('vault: stopping');
      }
      if (filling && !filling.done) return reply('vault: filling already (!vault stop ends it)');
      chore.nextTry = -Infinity;
      const w = work({ needSilk: true });
      // Track RF54: a failed step's own words first in the chat's short form (the line lists the steps done before it)
      let short: string | undefined;
      const proc = processes.add(
        new WorkProcess(
          'vault',
          'vault: filling my ender vault',
          async (cancelled) => {
            const r = await runVault(w, cancelled, VAULT_FILL_STEPS);
            const did = r.steps.filter((s) => s.ok).map(passWords);
            const failed = r.steps.find((s) => !s.ok);
            const after = ops.diff();
            if (r.interrupted) return `vault: stopped${did.length ? ` after ${plural(did.length, 'step')}` : ''}`;
            const head = `vault: ${did.length ? `${did.join('; ')}; ` : r.read ? 'read my ender chest; ' : ''}${failed ? passWords(failed) : r.why}`;
            short = failed ? `vault: ${passWords(failed)}${did.length ? ` (${plural(did.length, 'step')} done first)` : ''}` : undefined;
            return vaultComplete(after) ? head : `${head}; ${[...after.themes.map(themeWords), ...(after.bulk.want ? [bulkWords(after.bulk)] : [])].join(', ')}`;
          },
          cancelSkills,
        ),
      );
      filling = proc;
      reply('vault: filling my ender vault from the chests at home');
      void proc.result.then((line) => {
        if (filling === proc) filling = undefined;
        reply(line ?? 'vault: stopped', short && line ? { ...END_LINE, end: short } : END_LINE);
      });
    },
  });
  log.info(`vault: !vault ready (autoVault ${d.settings.get('autoVault') ? 'on' : 'off'}; kit ${String(d.settings.get('vaultKit'))})`);
  return ops;
}

