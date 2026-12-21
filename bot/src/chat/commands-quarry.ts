// `!quarry` and `!tunnel` (docs/dev/mining.md "Quarry and tunnel", docs/decisions/0053),
// owner-only like every command:
//   !quarry here <w> <d> <depth> [north|south|east|west]   the box in front of the bot (the way it faces,
//                                                          or the direction given): d forward, w wide,
//                                                          from the block under its feet down depth layers
//   !quarry <x1> <y1> <z1> <x2> <y2> <z2>                  any box (inclusive), at most 512 across, a layer
//                                                          wider than 64 dug in parts
//   !tunnel <here|north|south|east|west> <length> [<w>x<h>] a straight tunnel from the bot's feet, default 3x3
//   !quarry stop | status, !tunnel stop | status
// Both are user processes (tasks/process/quarry.ts) over skills/mine/quarry.ts: layer by layer (a
// cross-section at a time), a staircase kept in the quarry's wall, the break rules on every cell (inside
// the base too, the owner gave the box, but never built blocks or containers), the stash step when full, then a
// trip home to unload and back (skills/home/trip.ts).
// Registered by the afk task (tasks/registry.ts, one line). Without walking: `quarry needs a task that can walk`.
// Refused at the start: a quarry box farther than 64 blocks or not loaded, a player in or over the box.
// The stair treads are the navigator's kept cells while the job lives (Navigator.keptCells).
import { isLiquid } from '../skills/build/sim.ts';
import { fmtCell } from '../skills/build/types.ts';
import { entityFeet, isPlayerEntity } from '../skills/combat/hostiles.ts';
import { breakBlocker } from '../skills/nav/actions.ts';
import { cellKey } from '../skills/nav/grid.ts';
import { carriesPickaxe } from '../skills/mine/branch.ts';
import { tooFarToUnload } from '../skills/home/trip.ts';
import { checkQuarrySite, dirName, parseQuarryArgs, parseTunnelArgs, playerOver, QuarryJob, stairsBroken, type QuarryHost, type QuarryKind, type QuarrySpec } from '../skills/mine/quarry.ts';
import { feetFloorOf, minerTunnelWorld, throwawayCount } from '../skills/mine/wire.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { formatEta } from '../tasks/process/manager.ts';
import { QuarryProcess } from '../tasks/process/quarry.ts';
import { restockFromBoxes } from '../skills/supply/supply.ts';
import type { TagLike } from '../core/levels.ts'; // a line's level (decision 0151)
import { askerFacts, directionHint, waypointStoreOf } from './commands-nav.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines
import { CHAT_END_BYTES, cutWords, wireSize } from '../core/style.ts'; // Track RF63: the game chat's end line
import { blockMining, toolOf } from '../data/mining.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../world/types.ts';
import { makeToolOk } from '../skills/survival/tools.ts';
import { homeControlOf } from './commands-home.ts';
import { craftControlOf } from './commands-craft.ts';
import { gearPick, homeGearCounts } from './commands-get.ts';
import type { ChestRecord } from '../world/cache/chests.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { carried, planChain } from '../skills/craft/chain.ts';
import { secondsWords } from '../tasks/xp-plan.ts';

/** Track RF62: a box with at least this many dirt, sand and gravel cells gets a usable shovel first (quarry's shovel step). */
export const QUARRY_SHOVEL_MIN = 16;
/** Track RF62: the start line's estimate: seconds a cell (docs/mining.md: about 63 blocks a minute) and a shovel cell by hand. */
export const QUARRY_CELL_S = 60 / 63;
export const QUARRY_HAND_S = 1.35;
/** Track RF62: the shovels the shovel step takes out of the home chests, best first, and crafts (iron, then stone). */
const SHOVELS_HOME = ['netherite_shovel', 'diamond_shovel', 'iron_shovel', 'stone_shovel'] as const;
const SHOVELS_CRAFT = ['iron_shovel', 'stone_shovel'] as const;

/** Track RF62: the cells a box holds to dig (not air, not liquid) and of them the ones a shovel digs faster. */
export function quarryCells(box: { min: Vec3; max: Vec3 }, blockAt: (p: Vec3) => BlockInfo | undefined): { cells: number; shovel: number } {
  let cells = 0;
  let shovel = 0;
  for (let y = box.min.y; y <= box.max.y; y++)
    for (let x = box.min.x; x <= box.max.x; x++)
      for (let z = box.min.z; z <= box.max.z; z++) {
        const b = blockAt({ x, y, z });
        if (!b || b.name === 'air' || b.boxes.length === 0 || isLiquid(b)) continue;
        cells++;
        if (blockMining(b.name)?.effective.includes('shovel')) shovel++;
      }
  return { cells, shovel };
}

/** Track RF62: a usable shovel carried (the wear rule's `toolOk`). */
/** `an iron_shovel`, `a stone_shovel`. */
const anOf = (kind: string): string => `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`;

export function hasShovel(slots: readonly (ItemStack | null | undefined)[], toolOk: (st: ItemStack) => boolean): boolean {
  return slots.slice(0, 36).some((s) => !!s && s.count > 0 && toolOf(s.name)?.type === 'shovel' && toolOk(s));
}

/** Track RF62: the start line's estimate of a quarry or tunnel (`about 2 min`): its cells, the shovel cells by hand without a shovel. */
export function quarryEta(c: { cells: number; shovel: number }, shovel: boolean): string {
  return secondsWords(shovel ? c.cells * QUARRY_CELL_S : (c.cells - c.shovel) * QUARRY_CELL_S + c.shovel * QUARRY_HAND_S);
}

/** The running quarry / tunnel process by task (tests). */
const current = new WeakMap<object, () => QuarryProcess | undefined>();

export function quarryProcessOf(task: object): QuarryProcess | undefined {
  return current.get(task)?.();
}

/** The end line of a job. */
export function quarryEndLine(job: QuarryJob, state: string): string {
  const climb = job.stats.climb && !job.stats.climb.ok ? `; could not get back up: ${job.stats.climb.why ?? 'failed'}` : '';
  const why = state === 'done' ? '' : `; ${state}${job.lastError ? `: ${job.lastError}` : ''}`;
  const secs = job.stats.startedAt !== undefined ? ((Date.now() - job.stats.startedAt) / 1000).toFixed(0) : '0';
  const items = Object.entries(job.stats.dugBy)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([n, c]) => `${c} ${n}`)
    .join(', ');
  // (Track RF62: the cells dug by block, not the drops: `[cells: 41 dirt, ...]`)
  return `${job.summary()}${state === 'done' ? ' done' : ''} in ${secs} s${items ? ` [cells: ${items}]` : ''}${job.stats.torches ? `, ${job.stats.torches} torches` : ''}${why}${climb}`;
}

/**
 * Track RF63 (Realm check 59: the game chat had `... done in 99 s [cells: 46 dirt...]`): the end line's game-chat form,
 * the first that fits CHAT_END_BYTES: `quarry 5x3x5: 73 dug in 99 s (46 dirt, 25 grass_block, 2 stone); dirt by hand`,
 * fewer kinds of cell, then none; a failure keeps its why (`; blocked: ...`). `hand`: the dirt and sand dug with no shovel.
 */
export function quarryShort(job: QuarryJob, state: string, hand = false): string {
  const secs = job.stats.startedAt !== undefined ? ((Date.now() - job.stats.startedAt) / 1000).toFixed(0) : '0';
  const kinds = Object.entries(job.stats.dugBy).sort((a, b) => b[1] - a[1]);
  const head = `${job.spec.label}: ${job.stats.dug} dug${state === 'done' ? '' : ` (${state})`} in ${secs} s`;
  const why = state === 'done' ? '' : job.lastError ? `; ${job.lastError}` : '';
  const tail = hand ? '; dirt by hand' : '';
  const forms: string[] = [];
  for (let k = Math.min(kinds.length, 4); k >= 0; k--) {
    const cells = k ? ` (${kinds.slice(0, k).map(([n, c]) => `${c} ${n}`).join(', ')})` : '';
    forms.push(`${head}${cells}${why}${tail}`, `${head}${cells}${why}`);
  }
  return forms.find((f) => wireSize(f) <= CHAT_END_BYTES) ?? cutWords(`${head}${why}`, CHAT_END_BYTES, wireSize);
}

/** Track RF63: where the quarry's shovel comes from (decided before the start line), or why none is to be had. */
export type ShovelSource = { from: 'home' | 'craft'; kind: string } | { why: string };
/** Track RF63: the home chests' part of the why: no home set, out of reach, or no plain shovel in them (Track RF64: or worn ones only). */
export type ShovelHome = 'none' | 'far' | 'empty' | 'worn';

/**
 * Track RF64 (Realm check 60: the start line promised `an iron_shovel from the chests at home`, the take brought nothing:
 * the only plain one there was worn 10/250 at toolWearLimit 10, and the 2 stone shovels in another chest were never
 * tried): the shovel kinds the home chests hold usable by the take's own rule (commands-get.ts homeGearCounts with the
 * uses left read at the chest, RF59's `gearLeft`: more than `limit`), best kind first, and whether worn ones were seen.
 */
export function homeShovels(records: readonly ChestRecord[], limit: number): { kinds: string[]; worn: number } {
  const kinds: string[] = [];
  let worn = 0;
  for (const kind of SHOVELS_HOME) {
    const g = homeGearCounts(records, kind, (left) => left > limit);
    if (g.plain > 0) kinds.push(kind);
    worn += g.worn.length;
  }
  return { kinds, worn };
}

/**
 * Track RF63: why no shovel is to be had, for the start line: `home out of reach; no stick to craft a stone one` (the log
 * said `none at home in reach, no iron or cobblestone and sticks to craft one` and the chat nothing). `home` undefined:
 * the chests not asked.
 */
export function noShovelWhy(home: ShovelHome | undefined, missing: readonly string[]): string {
  const h = home === 'far' ? 'home out of reach' : home === 'empty' ? 'no plain shovel in the chests at home' : home === 'worn' ? 'the shovels in the chests at home are worn' : home === 'none' ? 'no home set' : undefined;
  const m = missing.length ? `no ${[...new Set(missing)].join(' or ')} to craft a stone one` : 'none to craft';
  return h ? `${h}; ${m}` : m;
}

export function registerQuarryCommands(d: CommandDeps): void {
  const { processes, mobility: mob, skills, world } = d;
  if (!processes || !mob || !skills || !world) {
    for (const name of ['quarry', 'tunnel']) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return;
  }
  const log = d.log;
  const mover = settingsMover(skills, d.settings);
  const nav = skills.nav;
  const players = () => [...world.entities.values()].filter(isPlayerEntity).map(entityFeet);
  const host: QuarryHost = {
    blockAt: (p) => world.blockAt(p),
    // the box was given by the owner: no protected area, every other break rule (built blocks, containers, liquids, gravity, the floor under the feet)
    breakRule: (q) => breakBlocker(nav.grid, q.x, q.y, q.z, {}, feetFloorOf(mob.loop.state.pos)),
    players,
    keepCells: (cells, on) => {
      for (const c of cells) {
        const k = cellKey(c.x, c.y, c.z);
        if (on) nav.keptCells.add(k);
        else nav.keptCells.delete(k);
      }
    },
    position: () => mob.position(),
    onGround: () => mob.loop.state.onGround,
    goto: (g, o) => mover.goto(g, o),
    place: (p, o) => skills.place(p, o),
    dig: (p) => skills.dig(p),
    collect: (r, t, take) => skills.collect(r, t, take ? { filter: (i) => take(i.name) } : {}),
    waitTicks: (n) => mob.loop.waitTicks(n),
    inventory: world.inventory,
    slots: () => world.inventory.slots,
    restock: (item, n) => restockFromBoxes(d.task, item, n),
    throwawayMin: () => d.settings.get('throwawayMin'),
    cancel: () => skills.cancel(),
    // the climb back up at the end: the miner's rules (the protected area included: it digs outside the box)
    tunnelWorld: minerTunnelWorld({ skills, world }),
    throwaways: () => throwawayCount(world.inventory.slots),
    log,
  };

  let proc: QuarryProcess | undefined;
  const live = (): QuarryProcess | undefined => (proc && !proc.done ? proc : undefined);
  current.set(d.task, live);

  const start = (spec: QuarrySpec, reply: (m: string, tag?: TagLike) => void, sender: { kind: string; name?: string } = { kind: 'console' }): void => {
    if (!carriesPickaxe(world.inventory.slots)) return reply(`${spec.kind} needs a pickaxe`);
    let stopsAt = '';
    if (spec.kind === 'quarry') {
      const why = checkQuarrySite(spec.box, spec.start, (p) => world.blockAt(p), -64, spec.parts ? spec.slices[0] : undefined);
      if (why) return reply(`quarry: ${why}`);
      // Track RF64: the site check and the job's stop agree: a first tread open now is refused here, a later one said
      const broken = stairsBroken(spec, (p) => world.blockAt(p));
      if (broken?.first) return reply(`quarry: no way out below y ${broken.below}: ${broken.why} (the stairs' first tread: pick a box whose stair corner is solid)`);
      stopsAt = broken ? `; it stops above y ${broken.below - 1} (${broken.why})` : '';
      const pl = playerOver(spec.box, players());
      if (pl) return reply(`quarry: a player is in or over the box (at ${fmtCell({ x: Math.floor(pl.x), y: Math.floor(pl.y), z: Math.floor(pl.z) })}); step off it first`);
    }
    const old = live();
    if (old) processes.stop(old, 'replaced');
    const job = new QuarryJob(spec, host);
    const p = new QuarryProcess(job, () => d.settings.get('quarryKeepStone'));
    p.note = (m, t) => reply(m, t); // the trip home's start line (normal)
    // Track RF62 (Realm check 58): a box of many dirt, sand and gravel cells and no usable shovel carried: one out of the
    // home chests (at home) or crafted first (on the Realm the quarry dug 71 dirt cells by hand, its only shovel worn)
    const toolOk = makeToolOk(() => d.settings.get('toolWearLimit'), () => d.settings.get('mendAt'));
    const cells = quarryCells(spec.box, (q) => world.blockAt(q));
    const shovelled = hasShovel(world.inventory.slots, toolOk);
    // Track RF63 (Realm check 59): where the shovel comes from is decided before the start line (it said `a shovel first`
    // in the same millisecond the step found none to be had); with none, why the dirt is dug by hand
    const src = cells.shovel >= QUARRY_SHOVEL_MIN && !shovelled ? shovelSource(toolOk) : undefined;
    if (src && !('why' in src)) {
      p.prep = (cancelled) => shovelStep(cells.shovel, toolOk, cancelled, src);
      p.cancelPrep = () => mob.skills.cancel();
    }
    const byHand = src && 'why' in src ? src.why : undefined;
    // Track RF63: a box whose own digging gives what a shovel is crafted from (a tree's logs, the stone's cobblestone): one
    // crafted between two layers while enough dirt and sand cells are left for it to pay
    if (cells.shovel >= QUARRY_SHOVEL_MIN) {
      job.between = async (cancelled) => {
        if (hasShovel(world.inventory.slots, toolOk)) return;
        const left = quarryCells(spec.box, (q) => world.blockAt(q)).shovel;
        if (left < QUARRY_SHOVEL_MIN) return;
        const s = shovelSource(toolOk, false);
        if ('why' in s) return;
        const line = await shovelStep(left, toolOk, cancelled, s, true);
        if (line) p.note?.(line, 'normal');
      };
    }
    proc = processes.add(p);
    void p.result.then((s) => {
      if (s !== 'stopped') reply(quarryEndLine(job, s), { ...END_LINE, end: quarryShort(job, s, cells.shovel >= QUARRY_SHOVEL_MIN && !hasShovel(world.inventory.slots, toolOk)) });
      // a full inventory: go home and unload rather than idle at the pit (Realm death 2026-11-05), within the trip's cap
      if (s !== 'stopped' && job.lastError?.startsWith('inventory full') && d.task.home?.get() && !tooFarToUnload(d.pve?.position(), d.task.home.get())) void d.pve?.returnHome(`${spec.kind}: inventory full`, { ifIdle: true, timeoutTicks: 6000 });
    });
    const b = spec.box;
    const stairs = spec.keep.length ? `, stairs from ${fmtCell(spec.keep[0]!)}` : '';
    // the compass word in plain words too: relative to the asker, else a waypoint that lies that way (commands-nav.ts)
    const dir = spec.dir ?? spec.tunnel?.dir;
    const hint = dir ? directionHint(dir[0], dir[1], { asker: askerFacts(mob, sender), from: mob.position(), waypoints: waypointStoreOf(d.task)?.list() ?? [] }) : undefined;
    const facing = spec.dir ? ` going ${dirName(spec.dir)}${hint ? ` (${hint})` : ''}` : dir && hint ? ` (${dirName(dir)} is ${hint.replace(/^to your /, 'on your ').replace(/ of you$/, '')})` : '';
    // (Track RF62: the estimate, and the shovel step said; Track RF63: what the step will do, decided before it is said)
    const shovelWords = p.prep ? `; a shovel first for its ${cells.shovel} dirt and sand cells (${src && 'from' in src ? (src.from === 'home' ? `${anOf(src.kind)} from the chests at home` : `${anOf(src.kind)} crafted`) : 'one'})` : byHand ? `; its ${cells.shovel} dirt and sand cells by hand (${byHand})` : '';
    reply(`${spec.label}${facing}: ${fmtCell(b.min)} to ${fmtCell(b.max)}, ${spec.slices.length} ${spec.kind === 'quarry' ? 'layers' : 'blocks'}${stairs}, ${quarryEta(cells, shovelled || !!p.prep)}${shovelWords}${stopsAt}${processes.paused ? ' (held: !resume)' : ''}`);
  };
  /**
   * Track RF63: where a usable shovel can come from now (the plan only, nothing moved): a plain one in the home chests (at
   * home; the best kind first), else one crafted from what is carried (iron, then stone; the sticks and the table by the
   * chain), else why none (`home out of reach; no stick to craft a stone one`). `home` false: the chests not asked (the
   * mid-job craft).
   */
  const shovelSource = (toolOk: (st: ItemStack) => boolean, home = true): ShovelSource => {
    const hc = homeControlOf(d.task);
    let homeWhy: ShovelHome = 'none';
    if (home && hc && d.task.home?.get()) {
      if (!hc.logistics.inReach().inReach) homeWhy = 'far';
      else {
        // (Track RF64: by the take's own rule: a piece the wear rule calls worn by its last read is not counted)
        const h = homeShovels(hc.logistics.records(), Number(d.settings.get('toolWearLimit')));
        if (h.kinds[0]) return { from: 'home', kind: h.kinds[0] };
        homeWhy = h.worn > 0 ? 'worn' : 'empty';
      }
    }
    const cc = craftControlOf(d.task);
    let missing: string[] = [];
    if (cc) {
      const slots = world.inventory.slots;
      for (const kind of SHOVELS_CRAFT) {
        const plan = planChain(cc.recipes, [{ item: kind, n: carried(slots, kind) + 1 }], slots, cc.chainOptions());
        if (plan.missing.length === 0) return { from: 'craft', kind };
        if (kind === 'stone_shovel') missing = plan.missing.map((m) => m.item);
      }
    }
    return { why: noShovelWhy(home ? homeWhy : undefined, missing) };
  };
  /**
   * Track RF62: the shovel step: the shovel `src` names taken out of the home chests or crafted; its line, or why none
   * came (said too: Track RF63). `mid`: the craft between two layers (the line says so).
   */
  const shovelStep = async (n: number, toolOk: (st: ItemStack) => boolean, cancelled: () => boolean, src: Exclude<ShovelSource, { why: string }>, mid = false): Promise<string | undefined> => {
    const tried: string[] = [];
    if (src.from === 'home') {
      // Track RF64: each usable kind the chests hold by the take's rule, the planned one first, then a craft, before the hand
      const sp = supplyOf(d.task);
      const hc = homeControlOf(d.task);
      const kinds = hc ? homeShovels(hc.logistics.records(), Number(d.settings.get('toolWearLimit'))).kinds : [];
      for (const kind of sp ? [src.kind, ...kinds.filter((k) => k !== src.kind)] : []) {
        await sp!.ensure(kind, sp!.loose(kind) + 1, { cancelled, home: true, boxes: false, pick: gearPick(kind, toolOk, []) });
        if (cancelled()) return undefined;
        if (hasShovel(world.inventory.slots, toolOk)) return `quarry: took ${anOf(kind)} out of the chests at home for the ${n} dirt and sand cells${tried.length ? ` (no usable ${tried.join(' or ')} came out)` : ''}`;
        tried.push(kind);
        log.info(`quarry: no usable ${kind} came out of the chests at home${kinds.some((k) => !tried.includes(k)) ? ': the next kind' : ''}`);
      }
    }
    const craft = src.from === 'craft' ? src : shovelSource(toolOk, false);
    const cc = craftControlOf(d.task);
    if (!('why' in craft) && cc) {
      const slots = world.inventory.slots;
      const plan = planChain(cc.recipes, [{ item: craft.kind, n: carried(slots, craft.kind) + 1 }], slots, cc.chainOptions());
      for (const step of plan.missing.length ? [] : plan.steps) {
        const r = await cc.crafter.craft(step.item, step.n, cancelled);
        if (cancelled()) return undefined;
        if (r.crafted < step.n) break;
      }
      if (hasShovel(world.inventory.slots, toolOk)) return `quarry: crafted ${anOf(craft.kind)}${mid ? ' from what the quarry dug' : ''} for the ${n} dirt and sand cells${mid ? ' left' : ''}${tried.length ? ` (no usable ${tried.join(' or ')} came out of the chests at home)` : ''}`;
      tried.push(`${craft.kind} crafted`);
    }
    const why = `quarry: no ${tried.length ? tried.map((k) => (k.endsWith(' crafted') ? k.replace(/ crafted$/, ' was crafted') : `${k} came out of the chests at home`)).join(', no ') : 'shovel to be had'}: the ${n} dirt and sand cells by hand`;
    log.info(why);
    return mid ? undefined : why;
  };

  const command = (kind: QuarryKind) => ({ reply, args, sender }: { reply: (m: string, tag?: TagLike) => void; args: string[]; sender: { kind: string; name?: string } }) => {
    const a = (args[0] ?? '').toLowerCase();
    const mine = (): QuarryProcess | undefined => {
      const p = live();
      return p?.job.spec.kind === kind ? p : undefined;
    };
    if (a === 'stop' && args.length === 1) {
      const p = mine();
      if (!p) return reply(`not running a ${kind}`);
      processes.stop(p, 'stopped');
      return reply(`stopped; ${p.job.summary()}`);
    }
    if (a === 'status' && args.length === 1) {
      const p = mine();
      if (!p) return reply(`not running a ${kind}`);
      const st = p.status();
      const eta = formatEta(st.etaS);
      return reply(`${st.line}${eta ? `, eta ${eta}` : ''}`);
    }
    const pos = mob.position();
    if (!pos) return reply(`${kind}: not ready yet`);
    const feet = { x: Math.floor(pos.x), y: Math.floor(pos.y + 1e-3), z: Math.floor(pos.z) };
    // the stair head: an open one (feet and head clear) first
    const open = (p: { x: number; y: number; z: number }) => [p, { ...p, y: p.y + 1 }].every((c) => world.blockAt(c)?.boxes.length === 0 && !isLiquid(world.blockAt(c)));
    // Track RF64: the ground beside the box: the stairs start from its layer, the stair head stands on it
    const floor = (p: { x: number; y: number; z: number }): boolean => {
      const b = world.blockAt(p);
      return !!b && b.boxes.length > 0 && !isLiquid(b);
    };
    const r = kind === 'quarry' ? parseQuarryArgs(args, feet, world.self.yaw, open, floor) : parseTunnelArgs(args, feet, world.self.yaw);
    if ('error' in r) return reply(r.error);
    start(r.spec, reply, sender);
  };

  d.chat.register({
    name: 'quarry',
    group: 'work',
    example: '!quarry here 8 8 4',
    help: `here <w> <d> <depth> [direction] | <x1> <y1> <z1> <x2> <y2> <z2> | stop | status (dig out a box layer by layer for its stone, leaving a staircase out)`,
    run: command('quarry'),
  });
  d.chat.register({
    name: 'tunnel',
    group: 'work',
    example: '!tunnel here 20',
    help: `<here|north|south|east|west> <length> [<w>x<h>] | stop | status (a straight tunnel, default 3x3, torches every 8 when carried)`,
    run: command('tunnel'),
  });
  log.info('quarry: !quarry and !tunnel ready');
}
