// Track NP1 (docs/nether.md "Building a portal", "Portals the bot knows"; docs/get.md "Obsidian from lava"): the
// wiring of `!portal build`, the portal book and `!get obsidian`'s lava route, called from chat/commands-portal.ts.
//
//   !portal build [here | x y z | at <waypoint>] [WxH] [corners] [yes]
//                       the preview first: where the frame goes (skills/portal/frame.ts chooseSite), the obsidian
//                       against what is carried, in the carried boxes and at home, the fire, the time; then
//                       `!portal yes` builds and lights it (tasks/process/portal-build.ts); `yes` on the line skips it
//   !portal yes | no    the preview kept 5 minutes
//   !portal stop        the build running
// The book (tasks/portal-book.ts) is kept beside the queue's file; the trips add to it (onTrip), the build marks its
// portal built, the arrival's fix marks a platform. The lava route answers `!get obsidian` when `obsidianFromLava` is
// on, a water bucket and a pickaxe that harvests obsidian are carried, and still lava with a safe place to pour from is
// loaded round the bot; else `!get obsidian` mines as before.
import { entityFeet, isPlayerEntity } from '../skills/combat/hostiles.ts';
import type { BuildSpec } from '../skills/build/types.ts';
import { canHarvestWith } from '../skills/items/obtain.ts';
import { DEFAULT_THROWAWAY, breakBlocker } from '../skills/nav/actions.ts';
import { breakTicks } from '../skills/dig/breakTime.ts';
import { arrivalFix, chooseSite, frameCells, HINT_RADIUS, insideBuild, parseFrameSize, siteTarget, type Frame, type Site } from '../skills/portal/frame.ts';
import { IGNITERS, PortalBuildJob, type PortalBuildDeps } from '../skills/portal/job.ts';
import { isLavaSource, LavaObsidianJob, LAVA_SEARCH, pourRefusal, pourSites } from '../skills/portal/lava.ts';
import { FIRE_RESISTANCE_POTIONS } from '../skills/survival/fire.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { LavaObsidianProcess, lavaObsidianLine, PortalBuildProcess, portalBuildLine } from '../tasks/process/portal-build.ts';
import { loadPortalBookData, PortalBook, portalBookFileOf, savePortalBook, setPortalBook } from '../tasks/portal-book.ts';
import { dimensionName, dimWaypointName, NETHER, OVERWORLD } from '../world/dimension.ts';
import type { Vec3 } from '../world/types.ts';
import type { Sender } from './chat.ts';
import { buildControllerOf } from './commands-build.ts';
import { farmerOf } from './commands-farm.ts';
import { getControllerOf } from './commands-get.ts';
import { waypointStoreOf } from './commands-nav.ts';
import { queueFileOf } from './commands-queue.ts';
import { survivalKitOf } from './commands-survival.ts';
import type { TagLike } from '../core/levels.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

/** A preview waits this long for its `!portal yes`. */
export const PORTAL_PREVIEW_MS = 5 * 60_000;
/** A target farther than this from the bot is walked near first (its blocks are not loaded). */
export const PORTAL_TARGET_FAR = 64;
export const PORTAL_BUILD_USAGE = 'usage: !portal build [here | x y z | at <waypoint>] [WxH] [corners] [yes] (a 4x5 frame without corners by default), then !portal yes';

type Reply = (m: string, tag?: TagLike) => void;

export interface BuildArgs {
  target: Vec3 | undefined;
  /** How the target was named (`here`, `10 64 3`, `at base`). */
  label: string;
  w: number;
  h: number;
  corners: boolean;
  yes: boolean;
}

/** `!portal build ...`'s words (after `build`); a target `undefined` is the bot's feet. */
export function parseBuildArgs(args: readonly string[], waypoint: (name: string) => Vec3 | string | undefined): BuildArgs | { error: string } {
  const out: BuildArgs = { target: undefined, label: 'here', w: 4, h: 5, corners: false, yes: false };
  const a = args.map((x) => x.toLowerCase());
  for (let i = 0; i < a.length; i++) {
    const w = a[i]!;
    if (w === 'here') continue;
    if (w === 'yes') out.yes = true;
    else if (w === 'corners') out.corners = true;
    else if (w === 'at') {
      const name = args[i + 1];
      if (!name) return { error: PORTAL_BUILD_USAGE };
      const p = waypoint(name);
      if (p === undefined) return { error: `portal: no waypoint ${name} here` };
      if (typeof p === 'string') return { error: `portal: ${p}` };
      out.target = p;
      out.label = `at ${name}`;
      i++;
    } else if (/^\d+x\d+$/.test(w)) {
      const s = parseFrameSize(w);
      if ('error' in s) return { error: `portal: ${s.error}` };
      out.w = s.w;
      out.h = s.h;
    } else if (/^-?\d+$/.test(w) && i + 2 < a.length && /^-?\d+$/.test(a[i + 1]!) && /^-?\d+$/.test(a[i + 2]!)) {
      out.target = { x: Number(a[i]), y: Number(a[i + 1]), z: Number(a[i + 2]) };
      out.label = `${out.target.x} ${out.target.y} ${out.target.z}`;
      i += 2;
    } else return { error: PORTAL_BUILD_USAGE };
  }
  return out;
}

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

// Track RF31: the build's time, measured. Realm check 31 (10 obsidian, 2 grass dug by hand, a cobblestone scaffold dug
// with a pickaxe): 6.8 s against the old estimate of 25 s; the walk in 0.7 s, each dig its break time and 0.15 s, the 8
// and 2 obsidian in 0.7 s, the scaffold placed, dug and picked up in 1.85 s and its break time, the walk to the front
// and the fire in 1.15 s. On BDS with no pickaxe the same frame took 28 s: the stone floor (7.5 s a block by hand) and
// the cobblestone scaffold (10 s by hand) are most of it, so the digs are priced by the best tool carried.
/** Seconds a build takes at the least for the walk to the site. */
export const BUILD_WALK_MIN_S = 0.7;
/** Seconds a dig takes on top of its break time (the look, the swing's start). */
export const BUILD_DIG_S = 0.15;
/** Seconds an obsidian block takes to place (the builder places several a tick). */
export const BUILD_PLACE_S = 0.07;
/** Seconds the scaffold of a frame without corners takes on top of its break time: placed, dug, its drop picked up. */
export const BUILD_SCAFFOLD_S = 1.85;
/** Seconds the walk to the front and the lighting take. */
export const BUILD_LIGHT_S = 1.15;

/** Ticks `block` takes to break with the best of the carried items (the hand counted); undefined: not known. */
export function carriedBreakTicks(block: string, carried: readonly (string | null | undefined)[]): number | undefined {
  let best = breakTicks(block, null);
  for (const item of carried) {
    if (!item) continue;
    const t = breakTicks(block, item);
    if (t !== undefined && (best === undefined || t < best)) best = t;
  }
  return best === undefined || !Number.isFinite(best) ? undefined : best;
}

/** What a build's time is made of. */
export interface BuildTime {
  /** The walk to the site and the trip home for what is not carried (seconds). */
  walk: number;
  fetch: number;
  /** The break ticks of each block dug first (the floor, plants). */
  digTicks: readonly number[];
  /** Obsidian placed. */
  place: number;
  /** The scaffold's break ticks (a frame without corners), undefined: no scaffold. */
  scaffoldTicks: number | undefined;
}

/** Track RF31: the seconds a build takes (BUILD_* above), rounded: whole seconds under 20, else to 5. */
export function buildSeconds(t: BuildTime): number {
  const s =
    Math.max(BUILD_WALK_MIN_S, t.walk) +
    t.fetch +
    t.digTicks.reduce((a, x) => a + x / 20 + BUILD_DIG_S, 0) +
    BUILD_PLACE_S * t.place +
    (t.scaffoldTicks === undefined ? 0 : BUILD_SCAFFOLD_S + t.scaffoldTicks / 20) +
    BUILD_LIGHT_S;
  return s < 20 ? Math.max(1, Math.round(s)) : Math.round(s / 5) * 5;
}

/**
 * Track RF31: the target inside a build, refused in words with the nearest site outside it as a hint (the 8-block
 * search used to move the frame out of the build without a word: the yard or the alley beside the house).
 */
export function insideBuildLine(target: Vec3, why: string, hint: Site | undefined, size: Pick<BuildArgs, 'w' | 'h'>): string {
  const head = `portal: ${fmt(target)} is inside a build (${why}): no frame there`;
  if (!hint) return `${head}; no place for a ${size.w}x${size.h} frame outside it within ${HINT_RADIUS} blocks either: name one on open ground (!portal build x y z)`;
  const t = siteTarget(hint.frame);
  return `${head}; the nearest place outside it: !portal build ${fmt(t)}${size.w !== 4 || size.h !== 5 ? ` ${size.w}x${size.h}` : ''}`;
}

/** What a preview found: the site and the stock, or why not. */
export interface PortalPreview {
  site: Site;
  /** Obsidian the frame still lacks; carried, in the carried boxes, at home. */
  need: number;
  carried: number;
  boxed: number;
  home: number;
  /** The fire: carried, else where it would come from (undefined: none anywhere). */
  igniter: { item: string; from: 'carried' | 'boxes or home' } | undefined;
  throwaways: number;
  seconds: number;
}

/** The preview's lines (the last says what `!portal yes` does, or what to get first). */
export function previewLines(p: PortalPreview, a: Pick<BuildArgs, 'w' | 'h' | 'corners'>): string[] {
  const f = p.site.frame;
  const sides = p.site.sides.length === 2 ? 'steps in from both sides' : 'steps in from one side';
  const dug = p.site.digs.length ? `; ${p.site.digs.length} block${p.site.digs.length === 1 ? '' : 's'} dug first` : '';
  const stock = [`${p.carried} carried`, p.boxed ? `${p.boxed} in carried boxes` : '', p.home ? `${p.home} at home` : ''].filter(Boolean).join(', ');
  const fire = p.igniter ? `${p.igniter.item} ${p.igniter.from === 'carried' ? 'carried' : 'from a carried box or home'}` : 'no flint and steel or fire charge';
  const lines = [`portal: a ${a.w}x${a.h} frame${a.corners ? ' with corners' : ''} at ${fmt(f.origin)} spanning ${f.axis} (${sides}${dug}): ${p.need} obsidian (${stock}); ${fire}; about ${p.seconds} s`];
  const short = p.need - p.carried - p.boxed - p.home;
  if (short > 0) lines.push(`portal: short ${short} obsidian: !get obsidian ${short} first (a diamond pickaxe mines it), then ask again`);
  else if (!p.igniter) lines.push('portal: nothing to light it with: !get flint_and_steel first, then ask again');
  else {
    if (!a.corners && p.throwaways === 0) lines.push('portal: carry a few cobblestone or dirt: the top row is built against a block taken away after');
    lines.push('portal: !portal yes builds it; !portal no drops it');
  }
  return lines;
}

export interface PortalBuildControl {
  book: PortalBook;
  /** `!portal <args>` for build, yes, no, stop: true when it took the line. */
  run(args: readonly string[], sender: Sender, reply: Reply): boolean;
  /** A trip's two portals (PortalDeps.onTrip). */
  onTrip(from: { dim: number; pos: Vec3 }, to: { dim: number; pos: Vec3 }): void;
  /** The arrival's fix (PortalDeps.fixArrival). */
  fixArrival(base: Vec3): Promise<string | undefined>;
  /** Track RF31: the book's records checked against the loaded world (`!portal status`). */
  checkBook(): void;
  /** The column listener off (the task's stop). */
  stop(): void;
}

export function wirePortalBuild(d: CommandDeps, extra: { values?: Readonly<Record<string, unknown>> } = {}): PortalBuildControl | undefined {
  const { world, skills, processes, mobility: mob, task } = d;
  if (!world || !skills || !processes || !mob) return undefined;
  const log = d.log;
  const file = portalBookFileOf(queueFileOf(extra.values));
  const kept = loadPortalBookData(file, (m) => log.warn(m)); // (Track RF33: the portals dropped as gone too)
  const book = new PortalBook({
    portals: kept.portals,
    gone: kept.gone,
    ...(file
      ? {
          save: (portals, gone) => {
            try {
              savePortalBook(file, portals, gone);
            } catch (e) {
              log.warn(`portal book: ${file} could not be written (${e instanceof Error ? e.message : String(e)}): kept in memory`);
            }
          },
        }
      : {}),
  });
  setPortalBook(task, book);
  // Track RF31: a portal removed after the fact is dropped from the book once its place is seen with no portal block:
  // on each column that loads (the records in it), on `!portal status` and on a preview (checkBook)
  const read = (p: Vec3): ReturnType<typeof world.blockAt> => world.blockAt(p);
  const checkBook = (): void => {
    for (const r of book.check(world.self.dimension, read)) log.info(`portal book: ${dimensionName(r.dim)} ${fmt(r)} has no portal block now: dropped (gone)`);
  };
  const chunks = world.chunks as Partial<typeof world.chunks> | undefined;
  const offColumn = chunks?.onColumnLoaded?.((cx, cz) => {
    const dim = world.self.dimension;
    const near = (p: { x: number; z: number }): boolean => Math.abs((p.x >> 4) - cx) <= 1 && Math.abs((p.z >> 4) - cz) <= 1;
    // (Track RF33: a link to a place that is no record is checked as well)
    if (book.portals.some((r) => r.dim === dim && near(r)) || book.linkPlaces(dim).some(near)) checkBook();
  });
  const mover = settingsMover(skills, d.settings);
  const pending = new Map<string, { a: BuildArgs; frame: Frame; at: number }>();
  const keyOf = (s: Sender): string => (s.kind === 'player' ? s.name.toLowerCase() : 'console');
  let proc: PortalBuildProcess | undefined;
  /** The builder's runner of the frame under way (a pause pauses it). */
  let runner: { pause(): void } | undefined;

  const feet = (): Vec3 | undefined => {
    const p = d.position();
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) } : undefined;
  };
  const players = (): Vec3[] => [...world.entities.values()].filter(isPlayerEntity).map(entityFeet);
  /** A frame cell where a player stands (their feet and head). */
  const avoid = (p: Vec3): string | undefined => {
    for (const f of players()) if (Math.floor(f.x) === p.x && Math.floor(f.z) === p.z && p.y >= Math.floor(f.y) && p.y <= Math.floor(f.y) + 1) return 'a player stands there';
    return undefined;
  };
  const count = (item: string): number => world.inventory.count(item);

  const preview = (a: BuildArgs): PortalPreview | string => {
    const dim = world.self.dimension;
    if (dim !== OVERWORLD && dim !== NETHER) return `portal: not in the ${dimensionName(dim)} (the overworld or the Nether only)`;
    const me = feet();
    const target = a.target ?? me;
    if (!target || !me) return 'portal: my position is unknown';
    checkBook();
    if (Math.hypot(target.x - me.x, target.z - me.z) > PORTAL_TARGET_FAR || !world.blockAt(target)) return `portal: ${fmt(target)} is not loaded: walk near it first (!goto ${fmt(target)}), then ask again`;
    // Track RF31: a target inside a build is refused, with the nearest site outside it as a hint
    const inside = insideBuild(read, target);
    if (inside) {
      const h = chooseSite(read, target, { w: a.w, h: a.h, corners: a.corners, radius: HINT_RADIUS, rules: { avoid } });
      return insideBuildLine(target, inside, 'site' in h ? h.site : undefined, a);
    }
    const c = chooseSite(read, target, { w: a.w, h: a.h, corners: a.corners, rules: { avoid } });
    if ('why' in c) return `portal: no place for a ${a.w}x${a.h} frame within 8 blocks of ${fmt(target)}: ${c.why}`;
    const site = c.site;
    const need = frameCells(site.frame).filter((p) => world.blockAt(p)?.name !== 'obsidian').length;
    const supply = supplyOf(task);
    const av = supply?.available('obsidian');
    const carried = count('obsidian');
    const boxed = av?.carried ?? 0;
    const home = av?.home ?? 0;
    const have = IGNITERS.find((i) => count(i) > 0);
    const stored = have ? undefined : IGNITERS.find((i) => { const x = supply?.available(i); return !!x && x.carried + x.home > 0; });
    const igniter = have ? { item: have, from: 'carried' as const } : stored ? { item: stored, from: 'boxes or home' as const } : undefined;
    // the time: the walks, a trip home for what is not carried, the digs, the placing, the lighting
    const walk = (p: Vec3): number => Math.hypot(p.x - me.x, p.z - me.z) / 4.3;
    const homeAt = task.home?.get();
    const fetch = (carried < need || !have) && homeAt && (home > 0 || stored) ? 2 * walk({ x: Math.floor(homeAt.x), y: 0, z: Math.floor(homeAt.z) }) : 0;
    const tools = world.inventory.slots.slice(0, 36).map((s) => s?.name);
    const ticks = (b: string | undefined): number => (b ? (carriedBreakTicks(b, tools) ?? 20) : 20);
    const scaffold = DEFAULT_THROWAWAY.find((k) => count(k) > 0) ?? 'cobblestone';
    const seconds = buildSeconds({
      walk: walk(site.frame.origin),
      fetch,
      digTicks: site.digs.map((p) => ticks(world.blockAt(p)?.name)),
      place: need,
      scaffoldTicks: a.corners ? undefined : ticks(scaffold),
    });
    return { site, need, carried, boxed, home, igniter, throwaways: skills.throwawayCount(), seconds };
  };

  const start = (frame: Frame, reply: Reply): void => {
    const deps: PortalBuildDeps = {
      blockAt: (p) => world.blockAt(p),
      position: () => d.position(),
      goto: (g, o) => mover.goto(g, o),
      dig: (p) => skills.dig(p),
      build: async (cells, cancelled) => {
        const builder = buildControllerOf(task);
        const at = feet();
        if (!builder || !at) return 'no builder';
        const spec: BuildSpec = { kind: 'file', label: `portal frame at ${fmt(frame.origin)}`, places: cells.map((pos) => ({ pos, name: 'obsidian' })) };
        const { plan, runner: r } = await builder.ownWork(spec, at);
        if (cancelled()) return 'stopped';
        runner = r;
        try {
          const end = await r.run();
          if (end.state === 'done' || end.state === 'again') return plan.skipped[0] ? `${fmt(plan.skipped[0].pos)}: ${plan.skipped[0].reason}` : undefined;
          if (end.state === 'restock') return `out of ${end.items.join(', ')}`;
          if (end.state === 'paused') return 'paused';
          return end.reason;
        } finally {
          runner = undefined;
        }
      },
      useOn: async (p, item) => {
        const clicker = farmerOf(d.chat)?.clicker;
        if (!clicker) return { ok: false, reason: 'no clicker' };
        return clicker.useOn(p, item, { face: 1, keepsBlock: true, timeoutTicks: 10 });
      },
      count,
      fetch: async (item, n, cancelled) => {
        const s = supplyOf(task);
        if (!s) return count(item);
        const r = await s.ensure(item, n, { home: true, cancelled });
        return r.loose;
      },
      waitTicks: (n) => mob.loop.waitTicks(n),
      log,
    };
    const job = new PortalBuildJob(deps, frame);
    const p = new PortalBuildProcess(job, () => {
      runner?.pause();
      farmerOf(d.chat)?.clicker.cancel();
      skills.cancel();
    });
    proc = p;
    processes.add(p);
    void p.result.then((e) => {
      if (e.lit) {
        const dim = world.self.dimension;
        book.note(dim, e.base, { built: true, axis: e.axis });
        const store = waypointStoreOf(task);
        const name = dimWaypointName(dim, 'portal');
        const was = store?.get(name);
        store?.set(name, e.base, { auto: true });
        const moved = was && was.y !== null && (Math.abs(was.x - e.base.x) > 8 || Math.abs(was.z - e.base.z) > 8) ? { x: was.x, y: was.y, z: was.z } : undefined;
        // Track RF31: the waypoint before goes into the book too, so `!portal status` lists both as the line says
        if (moved) book.note(dim, { x: Math.floor(moved.x), y: Math.floor(moved.y), z: Math.floor(moved.z) }, { waypoint: true });
        const prev = moved ? ` (it was ${fmt(moved)}: !portal status lists both)` : '';
        reply(`${portalBuildLine(e)}; the ${name} waypoint is this one${prev}`, END_LINE);
      } else if (e.why !== 'stopped') reply(portalBuildLine(e), END_LINE);
    });
  };

  const waypoint = (name: string): Vec3 | string | undefined => {
    const w = waypointStoreOf(task)?.get(dimWaypointName(world.self.dimension, name));
    if (!w) return undefined;
    if (w.y === null) return `waypoint ${w.name} has no height: !wp set ${w.name} where it is, or give x y z`;
    return { x: Math.floor(w.x), y: Math.floor(w.y), z: Math.floor(w.z) };
  };

  const run = (args: readonly string[], sender: Sender, reply: Reply): boolean => {
    const a0 = (args[0] ?? '').toLowerCase();
    if (a0 === 'stop' && args.length === 1) {
      if (!proc || proc.done) {
        reply('portal: no build running');
        return true;
      }
      processes.stop(proc, 'stopped');
      reply(`portal: build stopped: ${proc.job.progress()}`);
      return true;
    }
    if ((a0 === 'yes' || a0 === 'no') && args.length === 1) {
      const k = keyOf(sender);
      const w = pending.get(k);
      pending.delete(k);
      const fresh = w && Date.now() - w.at <= PORTAL_PREVIEW_MS ? w : undefined;
      if (a0 === 'no') {
        reply(fresh ? 'portal: dropped; nothing was built' : 'portal: nothing waits for a yes');
        return true;
      }
      if (!fresh) {
        reply('portal: nothing waits for a yes (a preview is kept 5 minutes): type the whole command again');
        return true;
      }
      if (proc && !proc.done) {
        reply('portal: a build runs already: !portal stop first');
        return true;
      }
      reply(`portal: building the frame at ${fmt(fresh.frame.origin)}`);
      start(fresh.frame, reply);
      return true;
    }
    if (a0 !== 'build') return false;
    const a = parseBuildArgs(args.slice(1), waypoint);
    if ('error' in a) {
      reply(a.error);
      return true;
    }
    if (proc && !proc.done) {
      reply('portal: a build runs already: !portal stop first');
      return true;
    }
    const p = preview(a);
    if (typeof p === 'string') {
      reply(p);
      return true;
    }
    const lines = previewLines(p, a);
    const ready = lines.at(-1)!.includes('!portal yes');
    if (a.yes && ready) {
      reply(lines[0]!);
      start(p.site.frame, reply);
      return true;
    }
    for (const l of lines) reply(l);
    if (ready) pending.set(keyOf(sender), { a, frame: p.site.frame, at: Date.now() });
    return true;
  };

  // ---- `!get obsidian` by water on still lava (obsidianFromLava, off by default) ------------------------------------
  const lavaNear = (origin: Vec3, radius: number): Vec3[] => world.find((b) => isLavaSource(b), { origin, radius, max: 64, cached: false });
  const get = getControllerOf(task);
  if (get) {
    get.lava = {
      run: (n, reply, mine) => {
        if (!d.settings.get('obsidianFromLava')) return false;
        const me = d.position();
        if (!me || count('water_bucket') <= 0 || !canHarvestWith(world.inventory.slots, 'obsidian')) return false;
        const sources = lavaNear(me, LAVA_SEARCH);
        // Track RF32: the rules that keep any block from being dug (the base round home, a build's cell), asked of every
        // cell a pour may turn before it is poured (inside protectRadius two pours made 12 obsidian none could dig)
        const madeRule = (p: Vec3): string | undefined => {
          const r = skills.nav.breakRules();
          const a = r.protectedArea;
          if (a && Math.hypot(p.x + 0.5 - a.x, p.y + 0.5 - a.y, p.z + 0.5 - a.z) <= a.r) return 'protected_area';
          return r.kept?.(p.x, p.y, p.z) ? 'protected' : undefined;
        };
        const sites = pourSites((p) => world.blockAt(p), sources, me, madeRule);
        if (!sites.length) {
          // Track RF31: deep lava is refused before any water is poured, in words; then the miner as for no lava
          // (Track RF33: a rule that refused the shallow lava named first, the base round home, then deep lava)
          const no = pourRefusal((p) => world.blockAt(p), sources, me, madeRule);
          if (no) reply(`get obsidian: no water poured: ${no}; mining obsidian instead`);
          return false;
        }
        const job = new LavaObsidianJob(
          {
            blockAt: (p) => world.blockAt(p),
            lavaNear,
            position: () => d.position(),
            goto: (g, o) => mover.goto(g, { allowBreak: false, allowPlace: false, digWay: false, ...o }),
            pour: (p) => skills.place(p, { item: ['water_bucket'], face: 'up', jump: false }),
            fill: async (p) => {
              const clicker = farmerOf(d.chat)?.clicker;
              return clicker ? clicker.useOn(p, 'bucket') : { ok: false, reason: 'no clicker' };
            },
            dig: (p) => skills.dig(p),
            digRule: (p) => breakBlocker(skills.nav.grid, p.x, p.y, p.z, skills.nav.breakRules()),
            madeRule,
            collect: async () => {
              await skills.collect(4, 60).catch(() => undefined);
            },
            count,
            fireResistance: async () => {
              const has = world.inventory.slots.some((s) => s?.name === 'potion' && FIRE_RESISTANCE_POTIONS.includes(s.metadata ?? -1));
              return has ? (await survivalKitOf(task)?.drink('potion', FIRE_RESISTANCE_POTIONS))?.ok === true : false;
            },
            waitTicks: (t) => mob.loop.waitTicks(t),
            log,
          },
          n,
        );
        const p = new LavaObsidianProcess(job, () => {
          farmerOf(d.chat)?.clicker.cancel();
          skills.cancel();
        });
        processes.add(p);
        reply(`getting ${n} obsidian: water poured on still lava (obsidianFromLava), the nearest at ${fmt(sites[0]!.lava)}`);
        void p.result.then((e) => {
          if (e.why === 'stopped') return;
          reply(lavaObsidianLine(e, n), END_LINE);
          // Track RF32: what the lava did not give is mined (RC32: `0/2 got ... could not all be dug`, then nothing)
          if (e.got < n && mine) mine(n - e.got);
        });
        return p;
      },
    };
  }

  return {
    book,
    run,
    checkBook,
    stop: () => offColumn?.(),
    onTrip: (from, to) => book.trip({ dim: from.dim, ...from.pos }, { dim: to.dim, ...to.pos }),
    fixArrival: async (base) => {
      const fix = arrivalFix((p) => world.blockAt(p), base);
      if (!fix) return undefined;
      let dug = 0;
      let placed = 0;
      for (const p of fix.digs) if ((await skills.dig(p)).ok) dug++;
      for (const p of fix.places) if ((await skills.place(p, { item: [...DEFAULT_THROWAWAY] })).ok) placed++;
      if (!dug && !placed) return undefined;
      book.note(world.self.dimension, base, { platform: true });
      const what = [placed ? `${placed} block${placed === 1 ? '' : 's'} placed` : '', dug ? `${dug} dug` : ''].filter(Boolean).join(', ');
      log.info(`portal: a place to stand in front of the portal at ${fmt(base)}: ${what}`);
      return what;
    },
  };
}
