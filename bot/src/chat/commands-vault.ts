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
import { cookerMachine } from '../skills/food/finder.ts';
import { carriedBoxes, carriedSpares } from '../skills/home/boxing.ts';
import { heldBack } from '../skills/home/unloader.ts';
import { ROCKET, themeBox, countIn, rekitWhy, vaultCard, vaultLine, themeWords, bulkWords, vaultComplete, type VaultAvail } from '../skills/home/vault.ts';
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
import { ANVIL_IRON, makeSilkPickaxe, silkLine, silkStock, type SilkDeps } from '../tasks/process/silk.ts';
import { runVault, setVaultControl, VAULT_FILL_STEPS, VAULT_THREAT, VaultChore, passWords, type VaultWork } from '../tasks/process/vault.ts';
import { choreThreatOf, fightThreatDeps } from '../tasks/mend-threat.ts';
import type { RespawnHook } from '../tasks/respawn.ts';
import type { ChestRecord } from '../world/cache/chests.ts';
import type { Vec3 } from '../world/types.ts';
import { plural } from './style.ts';
import { craftControlOf } from './commands-craft.ts';
import { isChoreTime } from './commands-food.ts';
import { getControllerOf } from './commands-get.ts';
import { homeAreaOf, homeControlOf } from './commands-home.ts';
import { repairControlOf } from './commands-repair.ts';
import { survivalKitOf } from './commands-survival.ts';
import { silkSlot, type EnderMemory, type EnderSessionOptions } from '../skills/home/ender.ts';
import { KEEP_LOOSE } from '../skills/inventory/room.ts';
import { flightKitMemoryOf } from '../skills/fly/kit.ts';

export interface VaultCommandExtra {
  respawn?: { afterRespawn(hook: RespawnHook): void };
  clock?: { readonly time: number | undefined };
}

/** A name the home chests gave none of (the take refused every stack there) is not asked for again this long. */
export const HOME_MISS_MS = 60 * 60_000;
/** The vault's view of the chests at home is kept this long (ms). */
const RECORDS_MS = 2_000;
/** The ender chest for the vault's uses away from the chore: one standing within 16, the carried one with Silk Touch. */
const AWAY: EnderSessionOptions = { needSilk: true, walkR: 0 };
/** The stash step's: one standing within reach of where the job is, or the carried one with Silk Touch. */
const STASH: EnderSessionOptions = { needSilk: true, findR: 6, walkR: 0 };

const bare = (n: string): string => n.replace(/^minecraft:/, '');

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
  const machine = (r: ChestRecord): boolean => cookerMachine(world, { x: r.x, y: r.y, z: r.z }) !== undefined;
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
  const atHome = (name: string): number => {
    if (buildKeeps(name) || Date.now() - (homeMiss.get(name) ?? -Infinity) < HOME_MISS_MS || !homeNear()) return 0;
    return records().reduce((a, r) => a + (r.contents[name] ?? 0), 0);
  };
  /** Of `name`, what the bot carries loose over its own keep: throwaway blocks over the unload's reserve, rockets over fireworksKeep. */
  const surplus = (name: string): number => {
    if (KEEP_LOOSE.has(name)) return 0;
    const flat = inv.slots.slice(0, 36).flatMap((s, i) => (s && s.count > 0 ? [{ slot: i, name: bare(s.name), count: s.count }] : []));
    const carried = flat.reduce((a, s) => a + (s.name === name ? s.count : 0), 0);
    if (carried <= 0) return 0;
    if (name === ROCKET) return Math.max(0, inv.slots.slice(9, 36).reduce((a, s) => a + (s && bare(s.name) === ROCKET ? s.count : 0), 0) - Number(d.settings.get('fireworksKeep')));
    if (!THROWAWAY_BLOCKS.includes(name)) return 0;
    const min = Number(d.settings.get('throwawayMin'));
    const held = heldBack(flat, Number.isFinite(min) && min >= 0 ? { reserve: min } : {}).all.get(name) ?? 0;
    return Math.max(0, carried - held);
  };
  const keepName = (): string => logistics.keepName();
  const flightBoxSlot = (): number | undefined => flightKitMemoryOf(task).namedBoxSlot;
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
    fromHome: async (name, n, accept, cancelled) => {
      const s = supplyOf(task);
      if (!s) return { got: 0, why: 'no supply layer' };
      if (buildKeeps(name)) return { got: 0, why: 'kept for a build' };
      const before = s.loose(name);
      const r = await s.ensure(name, before + n, { cancelled, home: true, boxes: false, pick: { accept, skip: machine, looseOnly: true } });
      const got = Math.max(0, s.loose(name) - before);
      if (got === 0 && !cancelled()) homeMiss.set(name, Date.now());
      return { got, why: r.reason };
    },
    surplus,
    atHome: (name) => atHome(name),
    spareBox: (cancelled) => (homeNear() ? logistics.spareBox(cancelled, machine) : Promise.resolve('the chests at home are not in reach')),
    boxOk: (name) => !buildKeeps(bare(name)),
    holdArmour: () => survivalKitOf(task)?.holdArmour() ?? (() => undefined),
    log,
  });
  const avail = (): VaultAvail => ({
    have: (names) => names.reduce((a, n) => a + surplus(n) + atHome(n), 0),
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
      const r = await s.ensure(name, s.loose(name) + 1, { cancelled, home: true, boxes: false, pick: { accept: pick.accept, ...(pick.rank ? { rank: pick.rank } : {}), ...(pick.chest ? { chest: pick.chest } : {}), skip: (rec) => machine(rec) || (pick.skip?.(rec) ?? false), looseOnly: true } });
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
  /** The Silk Touch pickaxe's job is due: none carried, a book may be at home (one counted, or books not read yet). */
  const silkDue = (): boolean => {
    if (silkSlot(inv.slots) >= 0) return false;
    const st = silkStock(logistics.records(), machine);
    return st.books + st.unread > 0 && st.picks > 0 && (world.self.level ?? 0) >= 4 && homeNear() && anvilNear() !== undefined;
  };
  const getC = getControllerOf(task);
  if (getC)
    getC.silkPickaxe = () => {
      const pre = silkStock(logistics.records(), machine);
      if (silkSlot(inv.slots) < 0 && pre.books + pre.unread === 0) return { error: `get silk_touch_pickaxe: ${silkLine(false, pre).replace(/^Silk Touch pickaxe: none; /, '')}` };
      const proc = processes.add(new WorkProcess('get', 'get silk_touch_pickaxe: a Silk Touch book on a diamond pickaxe', (cancelled) => makeSilkPickaxe(silkDeps, cancelled), cancelSkills));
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
    silk: (cancelled) => makeSilkPickaxe(silkDeps, cancelled),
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

  // ---- (a) the re-kit after a death -------------------------------------------------------------------------------
  extra.respawn?.afterRespawn(async (_feet, _death, signal) => {
    if (signal.aborted || respawnClaimed(task)) return;
    const sk = survivalKitOf(task);
    const not = rekitWhy(kit(), ops.ledger(), sk?.armour.worn() ?? [], inv.slots);
    if (not) {
      log.debug(`vault: no re-kit after the death: ${not}`);
      return;
    }
    const why = ender.why({ needSilk: true });
    if (why) {
      log.info(`vault: no re-kit after the death: ${why}`);
      return;
    }
    // the automatic armour step held while the box is emptied (a piece worn mid-take leaves the take's count short), the
    // armour put on after
    const release = sk?.holdArmour();
    let r: Awaited<ReturnType<typeof ops.takeFrom>>;
    try {
      r = await ops.takeFrom('emergency', undefined, () => signal.aborted, { needSilk: true });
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
    const line = r.ok ? `vault: re-kitted from my emergency box (${plural(items, 'item')})${wearing ? `; wearing ${plural(wearing, 'piece')}` : ''}` : `vault: no re-kit: ${r.why ?? 'the emergency box gave nothing'}`;
    log.info(r.ok ? `${line}: ${movedWords(r.taken)}` : line);
    d.chat.say(line, r.ok ? 'quiet' : { level: 'normal', priority: 'alert' });
  });

  // ---- !vault -------------------------------------------------------------------------------------------------------
  let filling: WorkProcess<string> | undefined;
  const statusLines = (): string[] => {
    const diff = ops.diff();
    const lines = [vaultLine(diff)];
    if (diff.readAt > 0) for (const t of diff.themes) if (t.slot !== undefined && t.short > 0 && t.theme === 'emergency') lines.push(`vault: ${themeWords(t)}`);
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
            return vaultComplete(after) ? head : `${head}; ${[...after.themes.map(themeWords), ...(after.bulk.want ? [bulkWords(after.bulk)] : [])].join(', ')}`;
          },
          cancelSkills,
        ),
      );
      filling = proc;
      reply('vault: filling my ender vault from the chests at home');
      void proc.result.then((line) => {
        if (filling === proc) filling = undefined;
        reply(line ?? 'vault: stopped', 'quiet');
      });
    },
  });
  log.info(`vault: !vault ready (autoVault ${d.settings.get('autoVault') ? 'on' : 'off'}; kit ${String(d.settings.get('vaultKit'))})`);
  return ops;
}

