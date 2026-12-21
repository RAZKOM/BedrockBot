// Track FD2, docs/food.md "Shearing" and "Eggs", owner-only like every command (a member's by roles.ts):
//   !shear [n] [colour] [r<radius>]   shear the grown, woolly sheep within the radius (default 16, 4..48) of the bot and
//                                     the ones penned within 24 of home: at most n (1..64), of one colour when named; the
//                                     wool picked up; the best usable shears (out of the boxes or the home chests, or
//                                     crafted from 2 iron ingots when there are none); never a hit, lambs and sheared
//                                     sheep left; a pen's gate closed behind every time
//   !shear stop | status              the sheep near by colour, lambs and sheared ones, the shears, the last pass
//   !eggs [r<radius>] | stop | status the eggs on the ground within the radius (default 16) and within 24 of home picked
//                                     up (a chicken pen: in through the gate, closed behind); eggs are kept
// Also wired here: the eggs chore (autoEggs, default off; tasks/process/eggs.ts) and its standing goal; the obtain job's
// shear step (`!get <colour>_wool`, skills/items/obtain.ts) reads `canShear`.
import type { Vec3 } from '../connection/types.ts';
import type { ItemStack } from '../world/types.ts';
import { entityFeet } from '../skills/combat/hostiles.ts';
import { craftLine } from '../skills/craft/crafter.ts';
import { EggPicker, eggCounts, eggLine, EGG_RADIUS, EGG_RADIUS_MAX, lyingByKind, isEgg } from '../skills/food/eggs.ts';
import { BabyTracker } from '../skills/food/finder.ts';
import { closePenGates, PenDetector, type Pen } from '../skills/food/pen.ts';
import { canStepOver, enterPen, leavePen } from '../skills/food/cross.ts';
import { colourLine, parseColour, SHEAR_DY, SHEAR_HOME_R, SHEAR_MAX_N, SHEAR_RADIUS, SHEAR_RADIUS_MAX, SHEAR_THREAT, Shearer, SHEARS, shearsLeft, shearsLine, shearsRank, SheepTracker, WOOL_PICKUP_R, WOOL_PICKUP_TICKS, type ShearArea } from '../skills/food/shear.ts';
import { thrownFor } from '../skills/inventory/thrown.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { heldBySave } from '../skills/test/guard.ts';
import { respawnClaimed } from '../skills/test/recovery.ts';
import { registerGoal } from '../tasks/goals.ts';
import { choreThreatOf, fightThreatDeps } from '../tasks/mend-threat.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { EggsChore, eggAreas, EggsProcess, eggsReply, eggsStatusLast, type EggsDeps } from '../tasks/process/eggs.ts';
import { HOME_RETURN_NEAR } from '../tasks/process/food.ts';
import { noShearsWords, ShearProcess, shearReply, shearStatusLast, type ShearDeps } from '../tasks/process/shear.ts';
import { craftControlOf } from './commands-craft.ts';
import { foodControllerOf, foodExtrasOf, isChoreTime, penCrossDeps } from './commands-food.ts';
import { homeAreaOf, homeControlOf } from './commands-home.ts';
import { survivalKitOf } from './commands-survival.ts';
import { plural } from '../core/style.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

export interface ShearCommandExtra {
  /** World clock (tasks/night.ts WorldClock): the eggs chore runs by day. */
  clock?: { readonly time: number | undefined } | undefined;
}

/** What `!shear`, `!eggs` and the obtain job drive (tests, `!get`). */
export interface ShearControl {
  shearer: Shearer;
  picker: EggPicker;
  chore: EggsChore;
  sheep: SheepTracker;
  /** The areas of a `!shear` now (round the bot within `radius`, penned within SHEAR_HOME_R of home). */
  areas(radius: number): ShearArea[];
  /** A sheep of `colour` to shear within SHEAR_RADIUS (or penned at home), and shears carried, stored or made from the iron carried. */
  canShear(colour: string): boolean;
  /** The last `!shear` and `!eggs` end lines. */
  last(): { shear?: string; eggs?: string };
}

const controls = new WeakMap<object, ShearControl>();

export function shearControlOf(task: object): ShearControl | undefined {
  return controls.get(task);
}

/** `!shear` arguments: n, a colour, `r<radius>` / `radius <r>`, in any order. */
export function parseShearArgs(args: readonly string[]): { max?: number; colour?: string; radius: number } | { error: string } {
  const out: { max?: number; colour?: string; radius: number } = { radius: SHEAR_RADIUS };
  const w = args.map((a) => a.toLowerCase());
  for (let i = 0; i < w.length; i++) {
    const a = w[i]!;
    const r = /^r(?:adius)?=?(\d+)$/.exec(a) ?? (a === 'radius' || a === 'r' ? /^(\d+)$/.exec(w[++i] ?? '') : null);
    if (r) {
      const v = Number(r[1]);
      if (!Number.isInteger(v) || v < 4 || v > SHEAR_RADIUS_MAX) return { error: `the radius is 4 to ${SHEAR_RADIUS_MAX}` };
      out.radius = v;
      continue;
    }
    if (/^\d+$/.test(a)) {
      const v = Number(a);
      if (out.max !== undefined || v < 1 || v > SHEAR_MAX_N) return { error: `n is 1 to ${SHEAR_MAX_N} sheep` };
      out.max = v;
      continue;
    }
    const c = parseColour(a);
    if (c && out.colour === undefined) {
      out.colour = c;
      continue;
    }
    return { error: `"${args[i]}" is no count, colour or r<radius>` };
  }
  return out;
}

/** `!eggs` arguments: `r<radius>` / a bare radius. */
export function parseEggArgs(args: readonly string[]): { radius: number } | { error: string } {
  if (args.length === 0) return { radius: EGG_RADIUS };
  const a = args.map((x) => x.toLowerCase()).join(' ');
  const m = /^(?:r(?:adius)?\s*=?\s*)?(\d+)$/.exec(a);
  if (!m) return { error: `"${args.join(' ')}" is no radius` };
  const v = Number(m[1]);
  if (v < 4 || v > EGG_RADIUS_MAX) return { error: `the radius is 4 to ${EGG_RADIUS_MAX}` };
  return { radius: v };
}

export function registerShearCommands(d: CommandDeps, extra: ShearCommandExtra = {}): ShearControl | undefined {
  const { pve, world, mobility, processes } = d;
  if (!pve || !world || !mobility || !processes) {
    for (const name of ['shear', 'eggs']) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return undefined;
  }
  const log = d.log;
  const task = d.task;
  const inv = world.inventory;
  // the food commands' pens and baby flags when they run (they do on the afk task), else our own
  const fx = (() => {
    const f = foodControllerOf(task);
    return f ? foodExtrasOf(f) : undefined;
  })();
  const ownBabies = fx ? undefined : new BabyTracker(d.conn);
  const babies = fx?.babies ?? ownBabies!;
  const pens = fx?.pens ?? new PenDetector({ blockAt: (p) => world.blockAt(p) });
  const sheep = new SheepTracker(d.conn);
  const penOf = (e: { type: string; pos: Vec3; username?: string }): Pen | undefined => pens.penAt(entityFeet(e));
  const penMove = penCrossDeps(d)!; // Track RF30: the step aside, the lure, the step over the fence
  const isDead = (rid: bigint): boolean => pve.mobs.get(rid)?.dead ?? false;
  const threatOf = choreThreatOf(fightThreatDeps(world, pve), () => mobility.loop.state.pos, SHEAR_THREAT);
  const cuts = (): string | undefined => {
    const t = threatOf();
    return t && !t.pending ? t.why : undefined;
  };
  const limit = (): number => d.settings.get('toolWearLimit');
  const toolOk = (s: ItemStack): boolean => survivalKitOf(task)?.toolOk(s) ?? shearsLeft(s, limit()) > 0;
  const cancel = (): void => {
    if (pve.mover.nav.busy) pve.mover.cancel();
    d.skills?.cancel();
  };
  const shearer = new Shearer({
    entities: () => world.entities,
    mover: pve.mover,
    loop: mobility.loop,
    inventory: inv,
    hotbar: pve.hotbar,
    puller: pve.combat.puller,
    source: d.conn,
    isBaby: (rid) => babies.isBaby(rid),
    isDead,
    sheep,
    blockAt: (p) => world.blockAt(p),
    penOf,
    penAt: (p) => pens.penAt(p),
    leavePen: (pen, cancelled) => leavePen(penMove, pen, cancelled),
    enterPen: (pen, r, cancelled) => enterPen(penMove, pen, r, cancelled),
    canStep: (pen) => canStepOver(penMove, pen), // Track RF32: no gate wait when the step is possible (RF41: or the lure)
    closeGates: (pen, cancelled) => closePenGates(penMove, pen, cancelled),
    pickUp: async (origin, cancelled) => {
      if (cancelled()) return {};
      const r = await mobility.skills.collect(WOOL_PICKUP_R, WOOL_PICKUP_TICKS, { origin, filter: (i) => i.name.endsWith('_wool'), closeDoors: true, near: 1.2, graceTicks: 6 });
      return r.gained;
    },
    wearLimit: limit,
    toolOk,
    threat: cuts,
    log,
  });
  const home = (): Vec3 | undefined => task.home?.get();
  const areas = (radius: number): ShearArea[] => {
    const out: ShearArea[] = [{ center: { ...mobility.loop.state.pos }, radius, dy: SHEAR_DY }];
    const h = home();
    if (h) out.push({ center: { x: h.x + 0.5, y: h.y, z: h.z + 0.5 }, radius: SHEAR_HOME_R, dy: SHEAR_DY, penOnly: true });
    return out;
  };
  const atHome = (): boolean => homeControlOf(task)?.logistics.inReach().inReach ?? false;
  const usableShears = (): boolean => shearer.shearsSlot() !== undefined;
  const stored = (): boolean => {
    const a = supplyOf(task)?.available(SHEARS);
    return !!a && (a.carried > 0 || (a.home > 0 && atHome()));
  };
  const loose = (name: string): number => inv.slots.slice(0, 36).reduce((a, s) => a + (s?.name.replace(/^minecraft:/, '') === name ? s.count : 0), 0);
  const shearDeps: ShearDeps = {
    shearer,
    source: {
      stored,
      fromStore: async (cancelled) => {
        const s = supplyOf(task);
        if (!s) return { got: 0, why: 'no supply layer' };
        const before = s.loose(SHEARS);
        const r = await s.ensure(SHEARS, before + 1, { cancelled, home: atHome(), pick: { accept: (st) => toolOk(st), rank: (st) => shearsRank(st) } });
        return { got: Math.max(0, r.loose - before), why: r.reason };
      },
      iron: () => loose('iron_ingot'),
      farHome: () => (atHome() ? 0 : (supplyOf(task)?.available(SHEARS).home ?? 0)), // Track RF62
      craft: async (cancelled) => {
        const cc = craftControlOf(task);
        if (!cc) return { ok: false, line: 'no crafter' };
        const r = await cc.crafter.craft(SHEARS, 1, cancelled);
        return { ok: r.crafted > 0, line: craftLine(r) };
      },
    },
    areas,
    inventory: inv,
    cancel,
    ...(log ? { log } : {}),
  };
  // the eggs: the picker, the `!eggs` process and the chore
  const picker = new EggPicker({
    entities: () => world.entities,
    mover: pve.mover,
    position: () => mobility.loop.state.pos,
    inventory: inv,
    collect: async (origin, r, cancelled, o) => {
      if (cancelled()) return { gained: {} };
      const c = await mobility.skills.collect(r, 300, { origin, filter: (i) => isEgg(i.name), closeDoors: true, near: 1, ...(o?.gateWait !== undefined ? { gateWait: o.gateWait } : {}) });
      return { gained: c.gained, reason: c.ok ? undefined : c.reason };
    },
    penAt: (p) => pens.penAt(p),
    leavePen: (pen, cancelled) => leavePen(penMove, pen, cancelled),
    enterPen: (pen, r, cancelled) => enterPen(penMove, pen, r, cancelled),
    canStep: (pen) => canStepOver(penMove, pen), // Track RF32: no gate wait when the step is possible (RF41: or the lure)
    closeGates: (pen, cancelled) => closePenGates(penMove, pen, cancelled),
    ignore: (rid) => thrownFor(inv)?.has(rid) ?? false,
    threat: cuts,
    waitTicks: (n) => mobility.loop.waitTicks(n), // Track RF64: the stand for a hostile
    log,
  });
  const eggDeps: EggsDeps = {
    processes,
    settings: d.settings,
    picker,
    inventory: inv,
    position: () => mobility.loop.state.pos,
    home,
    homeArea: homeAreaOf(task),
    isDay: () => isChoreTime(extra.clock?.time),
    threat: threatOf,
    cancel,
    idle: () => !respawnClaimed(task) && !heldBySave(task, 'the eggs chore'),
    afterJob: (from) => {
      const h = home();
      // Track RF62: an `!eggs` started far from home stays there (it was sent there), as `!food` and `!breed` do
      if (h && (!from || Math.hypot(from.x - h.x, from.z - h.z) <= HOME_RETURN_NEAR)) void pve.returnHome('eggs', { ifIdle: true, timeoutTicks: 6000 });
    },
    ...(log ? { log } : {}),
  };
  const chore = processes.add(new EggsChore(eggDeps));
  registerGoal(task, {
    id: 'eggs',
    label: 'eggs',
    setting: 'autoEggs',
    process: chore.name,
    target: () => 'the eggs on the ground within 24 of home picked up',
    last: () => (chore.last ? eggsReply(chore.last, eggCounts(inv.slots).total) : undefined),
  });
  let lastShear: string | undefined;
  let lastEggs: string | undefined;
  const control: ShearControl = {
    shearer,
    picker,
    chore,
    sheep,
    areas,
    canShear: (colour) => (usableShears() || stored() || loose('iron_ingot') >= 2) && shearer.count({ areas: areas(SHEAR_RADIUS), colour }).targets.length > 0,
    last: () => ({ ...(lastShear ? { shear: lastShear } : {}), ...(lastEggs ? { eggs: lastEggs } : {}) }),
  };
  controls.set(task, control);
  const stop = task.stop.bind(task);
  task.stop = () => {
    processes.stop(chore);
    sheep.dispose();
    ownBabies?.dispose();
    stop();
  };
  const told = new WeakSet<object>();
  const nearLine = (radius: number): string => {
    const c = shearer.count({ areas: areas(radius) });
    const woolly = Object.values(c.woolly).reduce((a, b) => a + b, 0);
    const parts = [`${woolly} to shear${woolly ? ` (${colourLine(c.woolly)})` : ''}`];
    if (c.lambs) parts.push(plural(c.lambs, 'lamb'));
    if (c.sheared) parts.push(`${c.sheared} sheared`);
    return parts.join(', ');
  };
  const shearsNow = () => {
    const i = shearer.shearsSlot();
    return i === undefined ? undefined : inv.slots[i];
  };

  d.chat.register({
    name: 'shear',
    help: `[n] [colour] [r<radius>] | stop | status (shear the grown sheep within ${SHEAR_RADIUS} blocks and in the pen at home, pick the wool up; lambs and sheared sheep left, never a hit; the best shears, crafted from 2 iron when I have none)`,
    group: 'work',
    example: '!shear',
    run: ({ reply, args }) => {
      const a = (args[0] ?? '').toLowerCase();
      const running = processes.userProcesses().find((p): p is ShearProcess => p instanceof ShearProcess && !p.done);
      if (a === 'stop' && args.length === 1) {
        if (!running) return reply('not shearing');
        told.add(running);
        processes.stop(running, 'stopped');
        return reply(`stopped shearing after ${plural(running.sheared, 'sheep', 'sheep')}`);
      }
      if (a === 'status' && args.length === 1) {
        const now = running ? running.status().line : 'idle';
        return reply(`shear: ${now}; near: ${nearLine(SHEAR_RADIUS)}; ${shearsLine(shearsNow())}${!running && lastShear ? `; last: ${shearStatusLast(lastShear)}` : ''}`);
      }
      const p = parseShearArgs(args);
      if ('error' in p) return reply(`usage: !shear [n 1..${SHEAR_MAX_N}] [colour] [r<radius 4..${SHEAR_RADIUS_MAX}>] | stop | status (${p.error})`);
      // Track RF62 (Realm check 58): no shears to be had: refused before the start line (it said `shearing 12 sheep of 12
      // near` and then the refusal, whose quiet form lost its reason)
      if (!usableShears() && !stored() && loose('iron_ingot') < 2) return reply(`shear: ${noShearsWords(inv.slots.slice(0, 36).some((s) => s?.name === SHEARS), shearDeps.source.farHome?.() ?? 0)}`);
      if (running) processes.stop(running, 'replaced');
      const c = shearer.count({ areas: areas(p.radius), colour: p.colour });
      const n = p.max === undefined ? c.targets.length : Math.min(p.max, c.targets.length);
      const proc = processes.add(new ShearProcess(shearDeps, { radius: p.radius, ...(p.max !== undefined ? { max: p.max } : {}), ...(p.colour ? { colour: p.colour } : {}) }));
      void proc.result.then((r) => {
        lastShear = shearReply(r, shearsNow());
        if (!told.has(proc)) reply(lastShear, r.sheared === 0 && r.short ? { ...END_LINE, end: `shear: ${r.short}` } : END_LINE); // (Track RF62: the quiet form keeps the why)
      });
      reply(c.targets.length ? `shearing ${plural(n, 'sheep', 'sheep')}${p.colour ? ` (${p.colour.replace(/_/g, ' ')})` : ''} of ${c.targets.length} near${processes.paused ? ' (held: !resume)' : ''}` : `shear: checking (${nearLine(p.radius)})`);
    },
  });

  d.chat.register({
    name: 'eggs',
    help: `[r<radius>] | stop | status (pick up the eggs on the ground within ${EGG_RADIUS} blocks and in the chicken pen at home; kept for cake and pumpkin pie)`,
    group: 'work',
    example: '!eggs',
    auto: 'with autoEggs on it picks up the eggs within 24 of home by day',
    run: ({ reply, args }) => {
      const a = (args[0] ?? '').toLowerCase();
      const running = processes.userProcesses().find((p): p is EggsProcess => p instanceof EggsProcess && !p.done);
      if (a === 'stop' && args.length === 1) {
        if (!running) return reply('not picking up eggs');
        told.add(running);
        processes.stop(running, 'stopped');
        return reply('stopped picking up eggs');
      }
      if (a === 'status' && args.length === 1) {
        const lying = picker.targets(eggAreas(mobility.loop.state.pos, EGG_RADIUS, home()), true);
        const ch = chore;
        const auto = `autoEggs ${d.settings.get('autoEggs') ? 'on' : 'off'}${ch.running ? ', running' : ''}${ch.lastWhy ? ` (${ch.lastWhy})` : ''}`;
        return reply(`eggs: ${running ? running.status().line : 'idle'}; ${eggLine(lyingByKind(lying)).replace(/^no eggs$/, 'none')} lying near; ${eggCounts(inv.slots).total} carried; ${auto}${!running && lastEggs ? `; last: ${eggsStatusLast(lastEggs)}` : ''}`);
      }
      const p = parseEggArgs(args);
      if ('error' in p) return reply(`usage: !eggs [r<radius 4..${EGG_RADIUS_MAX}>] | stop | status (${p.error})`);
      if (running) processes.stop(running, 'replaced');
      chore.drop();
      const lying = picker.targets(eggAreas(mobility.loop.state.pos, p.radius, home()));
      const proc = processes.add(new EggsProcess(eggDeps, p.radius));
      void proc.result.then((r) => {
        lastEggs = eggsReply(r, eggCounts(inv.slots).total);
        if (!told.has(proc)) reply(lastEggs, END_LINE);
      });
      reply(`picking up eggs: ${eggLine(lyingByKind(lying)).replace(/^no eggs$/, 'none seen yet')}${processes.paused ? ' (held: !resume)' : ''}`);
    },
  });
  return control;
}
