// Track NQ1 (decision 0041 addendum "The quartz trip", docs/nether.md "Quartz for mending"): the trip to the Nether for
// quartz wired to the bot. The job is tasks/process/nether-trip.ts, the rules tasks/nether-trip.ts. Called once by
// chat/commands-mend.ts (the Mending hand and the pieces are its); `!mend nether` and the mend job's `nether` step start it.
// With `mendNether` off (the default) the trip is no source and `!mend nether` says how to turn it on. While a trip runs
// in the Nether the fire escape drinks a carried fire resistance potion first, the planner prices the air over a lava
// sea beside an edge as lava and takes no drop it cannot climb back (point 7).
import type { Vec3 } from '../connection/types.ts';
import { survivalKitOf } from './commands-survival.ts';
import { waypointStoreOf } from './commands-nav.ts';
import { burnWatchOf, fireProcessOf } from './commands-portal.ts';
import { homeControlOf } from './commands-home.ts';
import { wearMove } from '../skills/survival/armour.ts';
import { FIRE_RESISTANCE_POTIONS } from '../skills/survival/fire.ts';
import type { MendPiece } from '../skills/survival/mend.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { xpTotal } from '../tasks/mend-ledger.ts';
import { goldPlan, lavaEdges, sourceRefusal, stayCosts, type NetherSource } from '../tasks/nether-trip.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { NetherTripProcess, type NetherTripDeps, type NetherTripOptions, type NetherTripReport } from '../tasks/process/nether-trip.ts';
import type { PortalDeps } from '../tasks/process/portal.ts';
import { dimWaypointName, NETHER, OVERWORLD } from '../world/dimension.ts';

export interface NetherTripControl {
  /** Start a trip now (a user process); its refusals come as its report. */
  start(o: NetherTripOptions): NetherTripProcess;
  /** The trip as a source (the overworld portal and the walk to it, or why it would be refused), or undefined: `mendNether` off, not in the overworld, no portal known. */
  source(): NetherSource | undefined;
  /** The trip running, if any. */
  current(): NetherTripProcess | undefined;
}

/** The lava edges are worked out again at most this often (ms) while the lava cells stay the same. */
const EDGES_MS = 2000;
/** ... over this band of heights round the body. */
const EDGES_BAND = 12;

export function wireNetherTrip(d: CommandDeps, hand: NetherTripDeps['hand'], pieces: () => MendPiece[]): NetherTripControl | undefined {
  const { world, mobility, processes, pve, skills } = d;
  if (!world || !mobility || !processes || !pve || !skills) return undefined;
  const task = d.task;
  const inv = world.inventory;
  const loop = mobility.loop;
  const mover = settingsMover(skills, d.settings);
  const position = (): Vec3 | undefined => (loop.state.ready ? loop.state.pos : undefined);
  const portal: PortalDeps = {
    world,
    loop,
    mover,
    grid: skills.nav.grid,
    waypoints: waypointStoreOf(task),
    position,
    radius: () => d.settings.get('portalRadius'),
    log: d.log,
  };
  const carriesFr = (): boolean => inv.slots.slice(0, 36).some((s) => s?.name === 'potion' && FIRE_RESISTANCE_POTIONS.includes(s.metadata));
  let current: NetherTripProcess | undefined;
  /** the last trip: when it ended (performance.now ms), through which portal, whether it mended all it went for, its quartz, whether no ore was left. */
  let lastEnd: { at: number; portal: string; mended: boolean; quartz: number; minedOut: boolean } | undefined;
  const portalKey = (): string => {
    const w = waypointStoreOf(task)?.get(dimWaypointName(OVERWORLD, 'portal'));
    return w ? `${w.x},${w.y},${w.z}` : '';
  };
  const running = (): boolean => !!current && !current.done && world.self.dimension === NETHER;
  let navWrapped = false;

  // point 7: the air over a lava sea beside an edge, priced as lava while a trip is in the Nether (cached per lava scan)
  let edges: { cells: readonly Vec3[]; lava: readonly Vec3[]; at: number; y: number } | undefined;
  const edgeCells = (): readonly Vec3[] => {
    const kit = survivalKitOf(task);
    const me = position();
    if (!running() || !kit?.avoidance.lava || !me) return [];
    const lava = kit.avoidance.lava.cells();
    const now = performance.now();
    if (edges?.lava === lava && (now - edges.at < EDGES_MS || Math.abs(edges.y - me.y) < 4)) return edges.cells;
    const y = Math.floor(me.y);
    const cells = lavaEdges(world, lava, { lo: y - EDGES_BAND, hi: y + EDGES_BAND });
    edges = { cells, lava, at: now, y };
    return cells;
  };

  const start = (o: NetherTripOptions): NetherTripProcess => {
    const kit = survivalKitOf(task);
    // (set at the start: the survival kit and the fire escape are wired after the mend commands)
    if (kit && !kit.avoidance.edges) kit.avoidance.edges = edgeCells;
    const fire = fireProcessOf(task);
    if (fire && !fire.drinkFirst) fire.drinkFirst = () => running() && carriesFr(); // point 1
    // point 7: in the Nether no drop the walk cannot climb back (the End's rule stays under it)
    if (!navWrapped) {
      navWrapped = true;
      const prev = skills.nav.costsOverride;
      skills.nav.costsOverride = () => stayCosts(prev?.(), running());
    }
    const p: NetherTripProcess = new NetherTripProcess(
      {
        portal,
        world,
        mover,
        onTick: (fn) => loop.onBeforeStep(() => fn()),
        health: () => world.self.health,
        food: () => pve.food(),
        burning: () => burnWatchOf(task)?.burning() ?? false,
        fireResistant: () => burnWatchOf(task)?.fireResistant() ?? false,
        flees: () => pve.stats.flees,
        fireEscapes: () => {
          const f = fireProcessOf(task);
          return f ? f.stats.escapes + f.stats.noEscape : 0;
        },
        targetsUs: (rid) => pve.mobs.targetsUs(rid),
        pieces,
        hand,
        slots: () => inv.slots,
        worn: () => kit?.armour.worn() ?? [],
        wear: async (from, pin) => {
          if (!kit) return false;
          if (pin) return (await kit.armour.wearSlot(from)).ok;
          const m = wearMove(inv.slots, kit.armour.worn(), from);
          return typeof m === 'string' ? false : kit.armour.wear(m);
        },
        unpin: (slot) => kit?.armour.unpin(slot),
        dig: (q) => skills.dig(q, { requireHarvest: true }),
        collect: () => skills.collect(4, 60),
        cancel: () => {
          if (pve.mover.nav.busy) pve.mover.cancel();
          skills.cancel();
        },
        carriesFireResistance: carriesFr,
        drinkFireResistance: async () => (await kit?.drink('potion', FIRE_RESISTANCE_POTIONS))?.ok === true,
        // (point 7: the elytra not mended stays at home; with no chest at home in reach the trip is refused)
        park: (() => {
          const hc = homeControlOf(task);
          if (!hc?.logistics.inReach().inReach) return undefined;
          return async (slots: readonly number[]) => {
            const r = await hc.logistics.park(() => p.done, slots);
            return slots.length - r.left;
          };
        })(),
        fetch: async (name) => {
          const s = supplyOf(task);
          if (!s || !(homeControlOf(task)?.logistics.inReach().inReach ?? false)) return false;
          const before = s.loose(name);
          const r = await s.ensure(name, before + 1, { home: true, boxes: false, cancelled: () => p.done });
          return r.loose > before;
        },
        home: () => task.home?.get(),
        xp: () => (world.self.level === undefined ? undefined : xpTotal(world.self.level, world.self.xpProgress ?? 0)),
        log: d.log,
      },
      o,
    );
    current = p;
    processes.add(p);
    void p.result.then((r: NetherTripReport) => {
      d.log.info(r.line);
      if (!r.refused) lastEnd = { at: performance.now(), portal: portalKey(), mended: r.why === 'mended', quartz: r.quartz, minedOut: r.why.startsWith('no more quartz') };
      if (current === p) current = undefined;
    });
    return p;
  };

  const source = (): NetherSource | undefined => {
    if (!d.settings.get('mendNether') || world.self.dimension !== OVERWORLD) return undefined;
    const w = waypointStoreOf(task)?.get(dimWaypointName(OVERWORLD, 'portal'));
    if (!w) return undefined;
    if (w.y === null) return undefined;
    const me = position() ?? world.self.pos;
    const kit = survivalKitOf(task);
    const at = { x: w.x, y: w.y, z: w.z };
    // a trip that would be refused is offered with why (the planner names it)
    const last = lastEnd?.portal === portalKey() ? lastEnd : undefined;
    const refused = sourceRefusal({
      gold: !!goldPlan(inv.slots, kit?.armour.worn() ?? []),
      pickaxe: inv.slots.slice(0, 36).some((s) => s?.name.endsWith('_pickaxe')),
      health: world.self.health,
      food: pve.food(),
      last: last ? { agoMs: performance.now() - last.at, mended: last.mended, quartz: last.quartz, minedOut: last.minedOut } : undefined,
    });
    return { portal: at, walk: Math.hypot(at.x + 0.5 - me.x, at.z + 0.5 - me.z), ...(refused ? { refused } : {}) };
  };

  return { start, source, current: () => (current && !current.done ? current : undefined) };
}
