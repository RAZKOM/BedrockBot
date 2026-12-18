// Track NQ1 (decision 0041 addendum "The quartz trip", docs/nether.md "Quartz for mending"): the trip to the Nether for
// quartz wired to the bot. The job is tasks/process/nether-trip.ts, the rules tasks/nether-trip.ts. Called once by
// chat/commands-mend.ts (the Mending hand and the pieces are its); `!mend nether` and the mend job's `nether` step start it.
// With `mendNether` off (the default) the trip is no source and `!mend nether` says how to turn it on. While a trip runs
// in the Nether the fire escape drinks a carried fire resistance potion first, the planner prices the air over a lava
// sea beside an edge as lava and takes no drop it cannot climb back (point 7). Track RF19: what a trip leaves in the chests
// at home is on a note kept beside the queue's file, and the return chore (tasks/process/nether-owed.ts) takes it back.
import { bookTrip } from '../tasks/portal-book.ts';
import type { Vec3 } from '../connection/types.ts';
import { survivalKitOf } from './commands-survival.ts';
import { waypointStoreOf } from './commands-nav.ts';
import { burnWatchOf, fireProcessOf } from './commands-portal.ts';
import { homeControlOf } from './commands-home.ts';
import { elytraAtHand, flightKitMemoryOf } from '../skills/fly/kit.ts'; // Track EC1: the elytra flown stays out of the ender chest
import { enderRefusal } from '../skills/home/ender.ts'; // Track EC1
import { wearMove } from '../skills/survival/armour.ts';
import { FIRE_RESISTANCE_POTIONS } from '../skills/survival/fire.ts';
import type { MendPiece } from '../skills/survival/mend.ts';
import { minerTunnelWorld } from '../skills/mine/wire.ts';
import { DEFAULT_THROWAWAY } from '../skills/nav/actions.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { xpTotal } from '../tasks/mend-ledger.ts';
import { GOLDEN_ARMOUR, goldFetch, goldPlan, lavaEdges, PortalMemory, sourceRefusal, sourceRefusalShort, stayCosts, type NetherSource, type PortalMemoryData } from '../tasks/nether-trip.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { NetherTripProcess, type NetherTripDeps, type NetherTripOptions, type NetherTripReport } from '../tasks/process/nether-trip.ts';
import { fetchOwed, loadOwedFile, loadTripsFile, OwedLedger, ParkedReturn, saveOwedFile, saveTripsFile } from '../tasks/process/nether-owed.ts'; // Track RF19, PF1
import type { StackId } from '../tasks/nether-trip.ts';
import type { PortalDeps } from '../tasks/process/portal.ts';
import { dimWaypointName, NETHER, OVERWORLD } from '../world/dimension.ts';

export interface NetherTripControl {
  /** Start a trip now (a user process); its refusals come as its report. */
  start(o: NetherTripOptions): NetherTripProcess;
  /** RC16 fault 4: why a trip started now would be refused (undefined: it would go); nothing starts. */
  refusal(o: NetherTripOptions): string | undefined;
  /** The trip as a source (the overworld portal and the walk to it, or why it would be refused), or undefined: `mendNether` off, not in the overworld, no portal known. */
  source(): NetherSource | undefined;
  /** The trip running, if any. */
  current(): NetherTripProcess | undefined;
  /** Track RF19: the items trips left in the chests at home, owed back, and the chore that takes them back. */
  owed: OwedLedger;
  returner: ParkedReturn;
}

/** Track RF19: what the wiring of the trip takes besides the commands' deps. */
export interface NetherTripWiring {
  /** The note's file (`<server>.parked.json` beside the queue's); undefined: memory only. */
  file?: string | undefined;
  /** Track PF1: the trips' memory's file (`<server>.trips.json` beside the queue's); undefined: memory only. */
  tripsFile?: string | undefined;
  /** Nothing else holds the body (a fight, a respawn, a test save, a `!mend` job). */
  idle?: () => boolean;
  /** A hostile near that keeps a chore off, or undefined. */
  threat?: () => string | undefined;
}

/** Track RF21: the return chore's walk home takes at most this many ticks (the trip's walk home's). */
const WALK_HOME_TICKS = 6000;
/** The lava edges are worked out again at most this often (ms) while the lava cells stay the same. */
const EDGES_MS = 2000;
/** ... over this band of heights round the body. */
const EDGES_BAND = 12;

export function wireNetherTrip(d: CommandDeps, hand: NetherTripDeps['hand'], pieces: () => MendPiece[], wiring: NetherTripWiring = {}): NetherTripControl | undefined {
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
    onTrip: bookTrip(task), // Track NP1: both portals into the book
  };
  const carriesFr = (): boolean => inv.slots.slice(0, 36).some((s) => s?.name === 'potion' && FIRE_RESISTANCE_POTIONS.includes(s.metadata));
  let current: NetherTripProcess | undefined;
  /**
   * the last trip's end (when, through which portal, whether it mended all it went for, its quartz, whether no ore was
   * left) and Track NQ2 rule 4's history of each overworld portal (the price of the next); Track RF22 (F7): a portal
   * matched by place, not by its waypoint's exact cell (the arrival back moves it within the frame); Track PF1: kept
   * across a restart (its file), times on the wall clock
   */
  const tripsFile = wiring.tripsFile;
  const memory = new PortalMemory({
    data: loadTripsFile(tripsFile, (m) => d.log.warn(m)),
    ...(tripsFile
      ? {
          save: (data: PortalMemoryData) => {
            try {
              saveTripsFile(tripsFile, data);
            } catch (e) {
              d.log.warn(`nether trip: the trips' memory could not be written (${e instanceof Error ? e.message : String(e)}): kept in memory`);
            }
          },
        }
      : {}),
  });
  const portalAt = (): Vec3 | undefined => {
    const w = waypointStoreOf(task)?.get(dimWaypointName(OVERWORLD, 'portal'));
    return w && w.y !== null ? { x: w.x, y: w.y, z: w.z } : undefined;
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

  const homeIn = (): boolean => homeControlOf(task)?.logistics.inReach().inReach ?? false;
  /** Track RF21: blocks (level) from the body to home (undefined: no home or no position). */
  const homeDistance = (): number | undefined => {
    const h = task.home?.get();
    const me = position();
    return h && me ? Math.hypot(me.x - (h.x + 0.5), me.z - (h.z + 0.5)) : undefined;
  };
  /** Track RF21: a walk home into the chests' reach (the trip's own walk home after a trip: near the home point). */
  const walkHome = async (): Promise<boolean> => {
    const h = task.home?.get();
    if (!h) return false;
    const r = await mover.goto({ type: 'near', p: h, r: 3 }, { timeoutTicks: WALK_HOME_TICKS });
    return r.ok || homeIn();
  };
  /** Track RF17 (F1): the golden armour pieces the chests at home in reach hold (the chest memory), by name. */
  const goldHome = (): Record<string, number> | undefined => {
    const s = supplyOf(task);
    if (!s || !homeIn()) return undefined;
    const out: Record<string, number> = {};
    for (const name of GOLDEN_ARMOUR) {
      const n = s.available(name).home;
      if (n > 0) out[name] = n;
    }
    return out;
  };

  /**
   * RC16 fault 2: the very items parked (their wear and enchantments), every one of them, out of the chests at home in
   * reach; how many came.
   */
  const fetchIds = async (items: readonly StackId[], cancelled: () => boolean): Promise<number> => {
    const s = supplyOf(task);
    if (!s || items.length === 0 || !homeIn()) return 0;
    return fetchOwed(s, items, cancelled); // Track RF33: exactly as many of each identity as are owed
  };
  // Track RF19: the note of what trips left at home (kept across a restart) and the chore that takes it back
  const file = wiring.file;
  const save = (items: Parameters<typeof saveOwedFile>[1]): void => {
    try {
      if (file) saveOwedFile(file, items);
    } catch (e) {
      d.log.warn(`nether trip: the note of what trips left at home could not be written (${e instanceof Error ? e.message : String(e)}): kept in memory`);
    }
  };
  const owed = new OwedLedger({ items: loadOwedFile(file, (m) => d.log.warn(m)), ...(file ? { save } : {}) });
  if (owed.items.length) d.log.info(`nether trip: ${owed.items.length} item${owed.items.length === 1 ? '' : 's'} a trip left at home owed back (the return chore takes them when I am home)`);
  const returner = processes.add(
    new ParkedReturn({
      ledger: owed,
      processes,
      overworld: () => world.self.dimension === OVERWORLD,
      homeIn,
      homeDistance, // Track RF21: from out of the chests' reach it walks home first
      walkHome,
      idle: () => !(current && !current.done) && (wiring.idle?.() ?? true),
      ...(wiring.threat ? { threat: wiring.threat } : {}),
      have: () => [...inv.slots, ...(survivalKitOf(task)?.armour.worn() ?? [])],
      fetch: fetchIds,
      cancel: () => {
        if (pve.mover.nav.busy) pve.mover.cancel();
        skills.cancel();
      },
      log: d.log,
    }),
  );

  const make = (o: NetherTripOptions): NetherTripProcess => {
    const kit = survivalKitOf(task);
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
        // Track EC1 (`netherEnderSpares`, off by default): the spare elytras into the ender chest, never a Mending one
        enderSpares: (() => {
          const ops = homeControlOf(task)?.ender;
          if (!ops || !d.settings.get('netherEnderSpares')) return undefined;
          return async (slots: readonly number[]) => {
            const flown = elytraAtHand(inv.slots, flightKitMemoryOf(task).lastElytra);
            const spares = slots.filter((i) => {
              const st = inv.slots[i];
              return !!st && st.name.replace(/^minecraft:/, '') === 'elytra' && enderRefusal(st, i === flown) === undefined;
            });
            if (!spares.length || ops.why() !== undefined) return [];
            const r = await ops.put(() => p.done, () => spares.flatMap((i) => (inv.slots[i]?.name.replace(/^minecraft:/, '') === 'elytra' ? [{ slot: i, count: inv.slots[i].count, name: inv.slots[i].name }] : [])));
            if (r.left) d.log.info(`nether trip: ${r.left}`);
            return spares.filter((i) => inv.slots[i]?.name.replace(/^minecraft:/, '') !== 'elytra');
          };
        })(),
        // RC16 fault 2: the very items parked (their wear and enchantments), every one of them
        fetch: (items) => fetchIds(items, () => p.done),
        owed, // Track RF19
        owedNote: () => returner.note(), // Track RF22 (F5): the trip's lines in `!stop`'s words
        homeIn, // Track RF21: an end before the crossing out of the chests' reach walks back first
        // Track RF17 (F1): none carried: a golden piece out of the chests at home in reach
        goldHome,
        fetchGold: async (name) => {
          const s = supplyOf(task);
          if (!s || !homeIn()) return false;
          const before = s.loose(name);
          const r = await s.ensure(name, before + 1, { home: true, boxes: false, cancelled: () => p.done });
          return r.loose > before;
        },
        // Track NQ2: the stay digs to buried quartz (the miner's tunnel view), closes an opening onto lava with a
        // throwaway block, and climbs back up by a pillar of them
        tunnel: minerTunnelWorld({ skills, world }),
        place: (q) => skills.place(q, { item: [...DEFAULT_THROWAWAY] }),
        throwaways: () => skills.throwawayCount(),
        home: () => task.home?.get(),
        xp: () => (world.self.level === undefined ? undefined : xpTotal(world.self.level, world.self.xpProgress ?? 0)),
        log: d.log,
      },
      o,
    );
    return p;
  };

  const start = (o: NetherTripOptions): NetherTripProcess => {
    const kit = survivalKitOf(task);
    // (set at the start: the survival kit and the fire escape are wired after the mend commands)
    if (kit && !kit.avoidance.edges) kit.avoidance.edges = edgeCells;
    const fire = fireProcessOf(task);
    if (fire && !fire.drinkFirst) fire.drinkFirst = () => running() && carriesFr(); // point 1
    // point 7: in the Nether no drop the walk cannot climb back (the End's rule stays under it); Track NQ2: deeper while
    // the blocks carried pillar back up (the trip's dropAllowance)
    if (!navWrapped) {
      navWrapped = true;
      const prev = skills.nav.costsOverride;
      skills.nav.costsOverride = () => stayCosts(prev?.(), running(), current?.dropAllowance() ?? 1);
    }
    const p = make(o);
    const at = portalAt();
    current = p;
    processes.add(p);
    void p.result.then((r: NetherTripReport) => {
      d.log.info(r.line);
      // (RC16 fault 1: mined out only from a search over loaded ground: the trip's own word; Track NQ2 rule 4: a trip
      // that stayed in the Nether prices the next through this portal)
      memory.end(at, Date.now(), r);
      if (current === p) current = undefined;
    });
    return p;
  };

  const refusal = (o: NetherTripOptions): string | undefined => make(o).refusal();

  const source = (): NetherSource | undefined => {
    if (!d.settings.get('mendNether') || world.self.dimension !== OVERWORLD) return undefined;
    const w = waypointStoreOf(task)?.get(dimWaypointName(OVERWORLD, 'portal'));
    if (!w) return undefined;
    if (w.y === null) return undefined;
    const me = position() ?? world.self.pos;
    const kit = survivalKitOf(task);
    const at = { x: w.x, y: w.y, z: w.z };
    // a trip that would be refused is offered with why (the planner names it)
    const last = memory.last(at, Date.now());
    const state = {
      // (Track RF17, F1: or one in the chests at home in reach, which the trip takes first)
      gold: !!goldPlan(inv.slots, kit?.armour.worn() ?? []) || !!goldFetch(goldHome() ?? {}, kit?.armour.worn() ?? []),
      pickaxe: inv.slots.slice(0, 36).some((s) => s?.name.endsWith('_pickaxe')),
      health: world.self.health,
      food: pve.food(),
      last,
    };
    const refused = sourceRefusal(state);
    const refusedShort = refused ? sourceRefusalShort(state) : undefined; // Track RF23: for the mend chore's `not now`
    const past = memory.history(at);
    return { portal: at, walk: Math.hypot(at.x + 0.5 - me.x, at.z + 0.5 - me.z), ...(refused ? { refused } : {}), ...(refusedShort ? { refusedShort } : {}), ...(past ? { history: past } : {}) };
  };

  return { start, refusal, source, current: () => (current && !current.done ? current : undefined), owed, returner };
}
