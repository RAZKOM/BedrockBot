// e2e (tag @bds), docs/dev/flight-kit.md "Long trips with no box"; decision 0097 addendum (Track FR1): long trips on
// crafted rockets (flight duration 1) with no fireworks box to refill from, on bds-fly2 (flat, peaceful, fall damage on,
// truth pack). One afk bot, a fixed rocket count each case (crafted with `!craft`, the rest cleared), no box:
//   measure   `!goto` 500 / 1 000 / 3 000 blocks with 64 rockets (FR1_DIST="500,1000,3000"): rockets, elytra uses, time
//   short     `!goto` 3 000 blocks with 16 rockets and nothing to craft from: the first line (flies or walks, and why)
//   out       `!fly` 3 000 blocks with 4 rockets and nothing to craft from: where it comes down and what it does then
//   craft     `!fly` 3 000 blocks with 4 rockets, 22 paper and 22 gunpowder: crafts before the takeoff, flies, lands
//   part      Track FR5: `!goto` and `!fly` 3 000 blocks with 64 rockets on an elytra that covers about half of it
//             (FR5_PART_USES, default 120 uses left): flown as far as it covers, landed, then walked (the line says the split)
//   rest      Track FR7: the `!fly` part with flyCave on and the coarse layer over a fresh world cache (the corridor's
//             provider; the goal's ground not loaded): the rest is walked to the goal (no corridor, no `fly: done` at the
//             landing), and `!stop` in that walk names it and ends the trip
//   fr8       Track FR8: the `!fly` part (its cruise high over the flat ground): it reaches its stop (no worn landing), the
//             walk after it flies no hop (`partLeast`), and `!stop` in that walk says no failure (`goto: failed`, `job fly failed`)
// FR1=1 runs it (with BDS_E2E=1, FLY_ROCKETS=crafted); FR1_ONLY=measure|short|out|craft|part|rest|fr8 one case; FR1_OUT=<file> the
// lines; FR1_BEFORE=1 records only (the base source: no assertions on what the track changed).
// Env: FLY_BDS_HOST / FLY_BDS_PORT / FLY_BDS_CONTAINER (fly-truth.ts: 19210 / bds-fly2 here), FLY_AREA, FLY_VERBOSE=1.
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { silentLogger } from '../../src/log.ts';
import { attachCoarseLayer } from '../../src/skills/coarse/index.ts';
import { WorldCache } from '../../src/world/cache/cache.ts';
import { readKit } from '../../src/skills/fly/kit.ts';
import { CRAFTED_ROCKETS, E2E, FEET_Y, flyCmd, giveFlightKit, hdist, prepareServer, privateArea, sleep, startFlyBot, teleport, until, type FlyBot } from './fly-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.FR1 === '1';
const ONLY = process.env.FR1_ONLY;
const OUT = process.env.FR1_OUT;
const BEFORE = process.env.FR1_BEFORE === '1';
const DISTS = (process.env.FR1_DIST ?? '500,1000,3000').split(',').map(Number).filter((n) => n > 0);
const PART_USES = Number(process.env.FR5_PART_USES ?? 120);

describe.skipIf(!RUN)('@bds fly: long trips on crafted rockets with no box (Track FR1)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: FlyBot | undefined;
  const home: Vec3 = { x: area.x + 0.5, y: F, z: area.z + 0.5 };
  const note = (line: string): void => {
    notes.push(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
  };
  const kitOf = (b: FlyBot) => readKit(b.built.mobility!.world.inventory);
  const rocketsOf = (b: FlyBot): number => kitOf(b).rockets;

  /** the kit with exactly `n` rockets (crafted ones are made 3 a craft: the extra are cleared), `mats` paper and gunpowder. */
  const kit = async (b: FlyBot, n: number, mats = 0, elytraUses = 432): Promise<void> => {
    await teleport(b, home);
    await giveFlightKit(b, { rockets: n, elytraDamage: 432 - elytraUses });
    const extra = rocketsOf(b) - n;
    if (extra > 0) {
      await flyCmd('clear', b.name, 'firework_rocket', '0', String(extra));
      await until(() => (rocketsOf(b) === n ? true : undefined), 5000, `${n} rockets in the model`);
    }
    if (mats > 0) {
      await b.truth.setslot(b.name, 22, 'paper', mats);
      await b.truth.setslot(b.name, 23, 'gunpowder', mats);
      const inv = b.built.mobility!.world.inventory;
      await until(() => (inv.slots[22]?.name === 'paper' && inv.slots[23]?.name === 'gunpowder' ? true : undefined), 5000, 'the materials in the model');
    }
    await sleep(500);
  };

  /** a trip: the command, then until it stands still within 4 of the goal with no user process, or `ms` passes. */
  const trip = async (b: FlyBot, cmd: string, goal: Vec3, ms: number, stopOnWalk = false) => {
    const from = b.said.length;
    const logFrom = b.logs.length;
    const r0 = rocketsOf(b);
    const e0 = kitOf(b).elytraLeft;
    const t0 = Date.now();
    await b.command(cmd);
    let glided = false;
    let there = false;
    let walking = false;
    let groundAfterGlide = 0;
    while (Date.now() - t0 < ms && !there) {
      const g = await b.truth.glide(b.name).catch(() => undefined);
      if (g?.isGliding) glided = true;
      const p = b.task.position();
      there = !!p && hdist(p, { x: goal.x + 0.5, z: goal.z + 0.5 }) < 4 && b.processes.userProcesses().length === 0;
      // after the flight: a walk under way (a user process and the body moving on the ground)
      if (glided && g && !g.isGliding && g.isOnGround) groundAfterGlide++;
      if (stopOnWalk && glided && groundAfterGlide > 20 && b.processes.userProcesses().length > 0) {
        walking = true;
        break;
      }
      if (glided && groundAfterGlide > 20 && b.processes.userProcesses().length === 0 && !there) break; // the trip ended short
      await sleep(500);
    }
    const p = b.task.position();
    const s = (Date.now() - t0) / 1000;
    const said = b.said.slice(from);
    const logs = b.logs.slice(logFrom);
    const ended = logs.filter((l) => /flight: (ended|landed)|flight: .*rockets \(\d+ climb/.test(l));
    // (Track FR5: the flight's planned cruise and the burn it planned with, from its first line)
    const plan = logs.find((l) => /fly: to .*cruise y/.test(l));
    const cruise = plan ? Number(/cruise y (-?[\d.]+)/.exec(plan)?.[1]) : NaN;
    const top = ended.map((l) => Number(/max y (-?[\d.]+)/.exec(l)?.[1])).find((n) => Number.isFinite(n)) ?? NaN;
    const out = {
      said,
      first: said.find((x) => x.startsWith('flying') || x.includes('not flying') || x.startsWith('fly: ')) ?? 'none',
      landed: said.find((x) => x.startsWith('landed')) ?? 'none',
      glided,
      there,
      walking,
      s,
      left: p ? hdist(p, { x: goal.x + 0.5, z: goal.z + 0.5 }) : NaN,
      rockets: r0 - rocketsOf(b),
      elytraUses: e0 !== undefined && kitOf(b).elytraLeft !== undefined ? e0 - kitOf(b).elytraLeft! : NaN,
      ended: ended.slice(0, 3).join(' || '),
      cruise,
      top,
      told: plan ? (/planned for rockets that burn ([^;]+?) ticks/.exec(plan)?.[1] ?? 'plain') : '?',
      users: b.processes.userProcesses().map((x) => x.name).join(','),
    };
    return out;
  };

  beforeAll(async () => {
    if (!CRAFTED_ROCKETS) throw new Error('FR1 measures crafted rockets: run it with FLY_ROCKETS=crafted');
    await prepareServer();
    bot = await startFlyBot('Long');
    bot.settings.set('autoFly', true);
    await teleport(bot, home);
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await bot.command('!stop').catch(() => undefined);
      await sleep(1000);
      await bot.stop();
    }
    console.log(`[fly-long e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 60_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'measure')('64 crafted rockets, no box: !goto 500 / 1000 / 3000 blocks', async () => {
    const b = bot!;
    for (const dist of DISTS) {
      await kit(b, 64);
      const goal = { x: area.x, y: F, z: area.z + dist };
      const r = await trip(b, `!goto ${goal.x} ${goal.y} ${goal.z}`, goal, 120_000 + dist * 60);
      note(`measure ${dist}: cruise y ${r.cruise}, top ${r.top} (${(r.top - r.cruise).toFixed(1)} over), planned for ${r.told}; first "${r.first}"; glided ${r.glided}; ${r.there ? 'there' : 'NOT there'} in ${r.s.toFixed(0)} s, ${r.left.toFixed(1)} from the goal; rockets ${r.rockets}; elytra uses ${r.elytraUses}; landed "${r.landed}"; ${r.ended}`);
      await b.command('!stop');
      await sleep(1500);
      expect(r.glided).toBe(true);
      expect(r.there).toBe(true);
    }
  }, 1_800_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'short')('16 crafted rockets, nothing to craft from: !goto 3000 blocks', async () => {
    const b = bot!;
    await kit(b, 16);
    const goal = { x: area.x, y: F, z: area.z + 3000 };
    const from = b.said.length;
    await b.command(`!goto ${goal.x} ${goal.y} ${goal.z}`);
    const first = await b.reply((s) => s.startsWith('flying') || s.includes('not flying'), from, 40_000).catch((e: unknown) => `none: ${String(e)}`);
    let glided = false;
    for (let i = 0; i < 20; i++) {
      const g = await b.truth.glide(b.name).catch(() => undefined);
      if (g?.isGliding) glided = true;
      await sleep(500);
    }
    note(`short: first "${first}"; said ${b.said.slice(from).join(' | ')}; glided in 10 s ${glided}`);
    if (glided) {
      // it flew: let it land, and say how far it got on 16
      const t0 = Date.now();
      while (Date.now() - t0 < 300_000) {
        const g = await b.truth.glide(b.name).catch(() => undefined);
        if (g && !g.isGliding && g.isOnGround) break;
        await sleep(1000);
      }
      const p = b.task.position()!;
      note(`short: came down ${hdist(p, { x: goal.x + 0.5, z: goal.z + 0.5 }).toFixed(0)} from the goal; rockets left ${rocketsOf(b)}; said ${b.said.slice(from).join(' | ')}`);
    }
    await b.command('!stop');
    await sleep(2000);
  }, 600_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'out')('4 crafted rockets, nothing to craft from: !fly 3000 blocks', async () => {
    const b = bot!;
    await kit(b, 4);
    const goal = { x: area.x + 20, y: F, z: area.z + 3000 };
    const r = await trip(b, `!fly ${goal.x} ${goal.y} ${goal.z}`, goal, 420_000, true);
    const p = b.task.position()!;
    note(`out: first "${r.first}"; glided ${r.glided}; came down ${hdist(p, home).toFixed(0)} from the start, ${r.left.toFixed(0)} from the goal in ${r.s.toFixed(0)} s; rockets ${r.rockets}; elytra uses ${r.elytraUses}; landed "${r.landed}"; walking after ${r.walking} (${r.users}); said ${r.said.join(' | ')}; ${r.ended}`);
    await b.command('!stop');
    await sleep(2000);
    if (!BEFORE) {
      expect(r.glided).toBe(true);
      // said up front, and at the landing: out of rockets (it used to say `a roof; walk outside first`), then the walk
      expect(r.said).toContain('fly: 4 rockets at hand, under the 26 I want for this flight: if they run out I come down and walk the rest');
      expect(r.landed).toMatch(/^landed \(out of rockets\)/);
      expect(r.said.some((x) => x.includes('walking the rest'))).toBe(true);
      expect(r.walking).toBe(true);
    }
  }, 600_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'craft')('4 crafted rockets, 22 paper and 22 gunpowder: !fly 3000 blocks', async () => {
    const b = bot!;
    await kit(b, 4, 22);
    const goal = { x: area.x - 20, y: F, z: area.z + 3000 };
    const r = await trip(b, `!fly ${goal.x} ${goal.y} ${goal.z}`, goal, 420_000, true);
    note(`craft: first "${r.first}"; glided ${r.glided}; ${r.there ? 'there' : 'NOT there'} in ${r.s.toFixed(0)} s, ${r.left.toFixed(0)} from the goal; rockets ${r.rockets} (left ${rocketsOf(b)}); elytra uses ${r.elytraUses}; landed "${r.landed}"; walking after ${r.walking}; said ${r.said.join(' | ')}; ${r.ended}`);
    await b.command('!stop');
    await sleep(2000);
    if (!BEFORE) {
      expect(r.glided).toBe(true);
      expect(r.there).toBe(true);
      expect(r.first).toMatch(/\(60 crafted from what I carry\) and \d+ of the elytra's uses\)$/);
      expect(r.landed).toMatch(/^landed at /); // on the goal, not short of it
      expect(r.said.some((x) => x.startsWith('landed (out of rockets)'))).toBe(false);
    }
  }, 600_000);

  // Track FR5 (decision 0107 addendum): a trip past the elytra's range flies as far as it safely covers, lands, walks the rest
  for (const how of ['!goto', '!fly'] as const) {
    it.skipIf(ONLY !== undefined && ONLY !== 'part')(`64 crafted rockets, an elytra with ${PART_USES} uses: ${how} 3000 blocks flies part of the way and walks the rest`, async () => {
      const b = bot!;
      await kit(b, 64, 0, PART_USES);
      const goal = { x: area.x + (how === '!goto' ? 40 : -40), y: F, z: area.z + 3000 };
      const r = await trip(b, `${how} ${goal.x} ${goal.y} ${goal.z}`, goal, 420_000, true);
      const p = b.task.position()!;
      const flown = hdist(p, home);
      note(`part ${how}: first "${r.first}"; glided ${r.glided}; came down ${flown.toFixed(0)} from the start, ${r.left.toFixed(0)} from the goal in ${r.s.toFixed(0)} s; rockets ${r.rockets}; elytra uses ${r.elytraUses} (left ${kitOf(b).elytraLeft}); walking after ${r.walking} (${r.users}); said ${r.said.join(' | ')}; ${r.ended}`);
      await b.command('!stop');
      await sleep(2000);
      if (!BEFORE) {
        expect(r.first).toMatch(/^flying \d+ of the 3000 blocks to .+ and walking the rest \(\d+ blocks; the elytra has \d+ uses left, 30 kept for the landing: enough for about \d+/);
        expect(r.glided).toBe(true);
        expect(r.walking).toBe(true);
        expect(flown).toBeGreaterThan(400);
        expect(r.left).toBeGreaterThan(400);
        expect(kitOf(b).elytraLeft).toBeGreaterThan(30); // never under the worn limit: the part was the elytra's to fly
      }
    }, 600_000);
  }
  // Track FR7 (decision 0107 addendum): the rest of a `!fly` part is walked even with the corridor on, and a stop in it ends the trip
  it.skipIf(ONLY !== undefined && ONLY !== 'rest')(`64 crafted rockets, an elytra with ${PART_USES} uses, flyCave on and a coarse layer: !fly 3000 blocks walks the rest, !stop in that walk`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const dir = mkdtempSync(join(tmpdir(), 'bb-fr7-e2e-'));
    const cache = new WorldCache({ dir, flushIntervalMs: 0, logger: silentLogger });
    cache.attach(mob.world);
    const coarse = attachCoarseLayer(mob.world);
    if (!coarse) throw new Error('no coarse layer: the world has no cache');
    const offNav = mob.skills.nav.attachCoarse(coarse.layer, { minBlocks: () => 96 });
    b.settings.set('flyCave', 'on');
    try {
      await kit(b, 64, 0, PART_USES);
      const goal = { x: area.x + 80, y: F, z: area.z + 3000 };
      const logFrom = b.logs.length;
      const tripSaid = b.said.length;
      const r = await trip(b, `!fly ${goal.x} ${goal.y} ${goal.z}`, goal, 420_000, true);
      // walk on for a while (the base source: the corridor planned here, its cruise refused, the trip given up)
      const p0 = b.task.position()!;
      await sleep(10_000);
      const p1 = b.task.position()!;
      const walked = hdist(p0, p1);
      const busy = b.processes.userProcesses().map((x) => x.name).join(',');
      const sayFrom = b.said.length;
      await b.command('!stop');
      const stopLine = await b.reply((x) => x.startsWith('stopped'), sayFrom, 10_000).catch(() => 'none');
      await sleep(3000);
      const p2 = b.task.position()!;
      await sleep(5000);
      const p3 = b.task.position()!;
      const logs = b.logs.slice(logFrom);
      const corridor = logs.filter((l) => l.includes('corridor: plan '));
      const done = b.said.slice(tripSaid, sayFrom).filter((x) => x.startsWith('fly: done')); // (the landing to the stop)
      note(`rest: first "${r.first}"; glided ${r.glided}; came down ${hdist(p0, home).toFixed(0)} from the start, ${r.left.toFixed(0)} from the goal in ${r.s.toFixed(0)} s; cruise y ${r.cruise}, top ${r.top}; elytra uses ${r.elytraUses} (left ${kitOf(b).elytraLeft}); walking ${r.walking} (${r.users}); walked ${walked.toFixed(1)} in 10 s (${busy}); corridor plans ${corridor.length}; fly: done ${done.length}; stop "${stopLine}"; moved after the stop ${hdist(p2, p3).toFixed(1)} in 5 s, users after "${b.processes.userProcesses().map((x) => x.name).join(',')}"; said ${r.said.join(' | ')}`);
      if (!BEFORE) {
        expect(r.first).toMatch(/^flying \d+ of the \d+ blocks to .+ and walking the rest/);
        expect(r.glided).toBe(true);
        expect(r.walking).toBe(true);
        expect(corridor).toEqual([]);
        expect(done).toEqual([]);
        expect(walked).toBeGreaterThan(20);
        expect(r.cruise).toBeLessThanOrEqual(300);
        expect(stopLine).toMatch(/^stopped \(was .*walking/);
        expect(stopLine).not.toMatch(/\(flying\)/);
        expect(hdist(p2, p3)).toBeLessThan(1.5);
        expect(b.processes.userProcesses()).toEqual([]);
      }
    } finally {
      b.settings.set('flyCave', 'off');
      offNav();
      coarse.detach();
      cache.close();
      rmSync(dir, { recursive: true, force: true });
      await b.command('!stop');
      await sleep(2000);
    }
  }, 600_000);

  // Track FR8 (decision 0097 addendum, points 29 to 34): the part reaches its stop, the walk flies no hop, a stop says no failure
  it.skipIf(ONLY !== undefined && ONLY !== 'fr8')(`64 crafted rockets, an elytra with ${PART_USES} uses: !fly 3000 blocks reaches its stop, walks with no hop, !stop with no failure`, async () => {
    const b = bot!;
    await kit(b, 64, 0, PART_USES);
    const goal = { x: area.x - 80, y: F, z: area.z + 3000 };
    const logFrom = b.logs.length;
    const r = await trip(b, `!fly ${goal.x} ${goal.y} ${goal.z}`, goal, 420_000, true);
    const part = Number(/^flying (\d+) of the/.exec(r.first)?.[1] ?? NaN);
    const p0 = b.task.position()!;
    const down = hdist(p0, home);
    // the first flight's landing: how far from the stop it aimed at (`flight: landed at ..., D from the centre`; `ended (elytra_worn)` short)
    const aim = Number(/landed at [^,]+, (-?[\d.]+) from the centre/.exec(r.ended)?.[1] ?? NaN);
    // the walk for 40 s: glides counted (a hop) and how far it went
    let hops = 0;
    for (let i = 0; i < 80; i++) {
      const g = await b.truth.glide(b.name).catch(() => undefined);
      if (g?.isGliding) hops++;
      await sleep(500);
    }
    const p1 = b.task.position()!;
    const sayFrom = b.said.length;
    await b.command('!stop');
    const stopLine = await b.reply((x) => x.startsWith('stopped'), sayFrom, 10_000).catch(() => 'none');
    await sleep(4000);
    const logs = b.logs.slice(logFrom);
    const failed = [...b.said.slice(sayFrom), ...logs].filter((l) => /goto: failed|job fly failed|note job fly/.test(l));
    const worn = logs.filter((l) => /elytra_worn|the elytra is worn/.test(l));
    note(`fr8: first "${r.first}"; part ${part}; came down ${down.toFixed(0)} from the start (the first landing ${aim} from its stop's centre), ${r.left.toFixed(0)} from the goal in ${r.s.toFixed(0)} s; cruise y ${r.cruise}, top ${r.top}; elytra uses ${r.elytraUses} (left ${kitOf(b).elytraLeft}); walking ${r.walking}; walked ${hdist(p0, p1).toFixed(0)} in 40 s with ${hops} gliding samples; worn ${worn.length}; stop "${stopLine}"; failure lines ${failed.length} ${failed.slice(0, 2).join(' | ')}; said ${r.said.join(' | ')}`);
    if (!BEFORE) {
      expect(r.first).toMatch(/^flying \d+ of the \d+ blocks to .+ and walking the rest/);
      expect(r.glided).toBe(true);
      expect(r.walking).toBe(true);
      expect(worn).toEqual([]);
      expect(aim).toBeLessThan(16); // at its stop (the landing search round it), not short of it
      expect(down).toBeGreaterThan(part - 64);
      expect(hops).toBe(0);
      expect(hdist(p0, p1)).toBeGreaterThan(40);
      expect(stopLine).toMatch(/^stopped \(was .*walking/);
      expect(failed).toEqual([]);
    }
  }, 600_000);
});
