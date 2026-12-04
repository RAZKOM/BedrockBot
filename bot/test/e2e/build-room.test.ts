// e2e (tag @bds), docs/build.md "Room near home", decision 0144. On the Realm a from-scratch rebuild of a
// house with a kit that left 3 or 4 free slots and no spare empty storage box stopped at 2 126 of 9 571: a fetch round's
// take filled the last free slots, and back at the build the runner could neither take its next block out of a box nor
// put anything into one (`my inventory is full (my shulker boxes still hold 45 stone)`), with the home chests 12 blocks
// away and room in them. After the stop the home chore boxed 27 smooth quartz into one of the build's own red boxes,
// parked in a chest. On a flat, peaceful server with the truth pack (bds-build by default).
//   probe   what a take of loose stacks out of a chest does with stacks that top up carried ones, after the bot's own
//           placements (the measure behind the round that ended at 0 free slots)
//   room    a build whose next block is in a carried box while the inventory has 0 free slots and the boxes no room:
//           the build parks at home what the next stretch does not place and goes on; done, every cell matches
//   fullbox (decision 0167) 1 free slot, a full box of gunpowder and a full one of the build's stone and gunpowder, a
//           worn second pickaxe, nothing the park may put away: the round makes room at home and the build goes on
//           (ROOM_BEFORE=1: without the room steps)
//   chore   a build stopped with its own empty boxes carried and parked in a home chest, its blocks and other items
//           loose: the home chore's unload leaves the build's boxes empty and its blocks out of every box
//   mine    a build stopped after its stone floor, the stone it carried gone, resumed: its round's `!get cobblestone`
//           mines a stone patch off the site, never the build's own floor
//   farsite (Track B25) 2 free slots, the kind at home, a strip whose far end is over 100 blocks from home: no round
//           ends with 0 commands or goes on without the kind, every trip back lands by its section, the build is done
//           (autoFly on, flyMin 20: every trip goes the build's trip way; FARSITE_FREE=1: 1 free slot and a worn spare
//           pickaxe, the round makes room at home first)
//   BUILD_ROOM=1        run it (with BDS_E2E=1)
//   refused (Track B25) a refused item stack request (a move with a stale stack id) asks the server for the whole
//           inventory, and the model matches the server after it
//   status  (Track B26) a build stopped 56 blocks from home, its blocks put in the home chest after the last read,
//           resumed: `!build status` says the resume and its step (the trip home to read the chests), never idle
//   chestwalk (Track B27) the build's blocks only in a second home chest 30 blocks from the home point towards a site 80
//           blocks out, 2 free slots (a job fetched in rounds): every round's trip home goes to that chest, and
//           `!build status`, read every 250 ms, never says `(paused)` while the build's own trip holds the body
//           (B27_BEFORE=1: the measure on the old code, its expectations of the fix left out)
//   nextkinds (Track B29) 13 slots of a fixed load, an art of 6 kinds whose kinds run out one after another, a row of
//           cells hanging under a bar (columns) and a row of the art's dirt placed after it, carried and home holding
//           the art's dirt and no more: no stop, every round leaves its free slots, no scaffold block of dirt
//           (B29_BEFORE=1: every rule as before; B29_BEFORE=scaffold: only the scaffold's kind)
//   stopchore (Track B29) a build stopped with 9 stacks of cobblestone and 5 of dirt carried and 2 free slots,
//           dropStone 64: the room chore throws none of the build's blocks (B29_BEFORE=1: as before)
//   elytra  (Track K9) a strip 200 blocks from home fetched in rounds (2 free slots), a Mending Unbreaking III elytra at 51
//           uses (44 kept for mending: no trip covered), phantom membranes in the home chest, an anvil by it, 30 levels,
//           autoFly on, and three Mending netherite pickaxes set aside (0, 10 and 150 uses: nothing mends them at the
//           site): the first fetch round renews the elytra at the anvil and the trips after it fly, and puts the three
//           pickaxes and the 192 loose rockets beyond the 64 kept (no fireworks box) into the home chest, so the rounds
//           after it carry 6 stacks more (autoRepair is set on once the
//           build holds the body, so the renewal chore, idle at home, does not renew it first);
//           K9_BEFORE=1 autoRepair off, as before: every trip walked, the pickaxes and 256 loose rockets carried
//   bucket  (Track B28) buildScaffoldKeep on, a build stopped with a water bucket carried: the home unload keeps it; the
//           bucket and the blocks then in the home chest, none carried: the resume's take brings the bucket back
//   BUILD_ROOM_ONLY     a regular expression of the cases to run (probe|room|fullbox|farsite|refused|chore|mine|status|chestwalk|nextkinds|stopchore|elytra|bucket)
//   BUILD_ROOM_OUT      a file the summary lines are appended to
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeCounts } from '../../src/chat/commands-build.ts';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { writeSchem, type JavaCell } from '../../src/skills/build/formats/schem.ts';
import { BuildJob } from '../../src/skills/build/job.ts';
import { isShulkerBox, shulkerContents } from '../../src/skills/container/chest.ts';
import { Containers } from '../../src/world/containers.ts';
import { elytraControlOf } from '../../src/chat/commands-elytra.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_ROOM === '1';
const ONLY = process.env.BUILD_ROOM_ONLY ? new RegExp(process.env.BUILD_ROOM_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_ROOM_OUT;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });

describe.skipIf(!RUN)('@bds build: no stop for room near home (Track B15)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const c = area;
  const L = { home: { x: c.x, y: F, z: c.z }, chest: { x: c.x - 3, y: F, z: c.z + 2 } };
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const slotsLine = (b: BuildBot): string => {
    const inv = b.built.mobility!.world.inventory;
    return inv.slots
      .slice(0, 36)
      .map((s, i) => (s ? `${i}:${s.name}x${s.count}${inv.rawItem(0, i) === undefined ? '(raw?)' : ''}` : undefined))
      .filter(Boolean)
      .join(' ');
  };
  const free = (b: BuildBot): number => b.built.mobility!.world.inventory.slots.slice(0, 36).filter((s) => !s || s.count <= 0).length + Math.max(0, 36 - b.built.mobility!.world.inventory.slots.length);

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Room', builds, { home: L.home }, { values: { buildProgress: join(builds, 'progress.json') }, settings: { autoUnload: false, autoMend: false, autoFly: false } });
    await teleport(bot, centre(L.home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, L.home, 14, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-room e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  it.skipIf(!want('probe'))('probe: a take of loose stacks that top up carried ones, after the bot placed some of them', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await clearArea(b.truth, L.home, 14, 6);
    await truthLoaded(b.truth, 'set', [L.chest.x, L.chest.y, L.chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']);
    for (const [k, n] of [['stone', 20], ['oak_planks', 20], ['dirt', 10], ['glass', 10], ['sand', 10]] as const) await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, k, n, 1]);
    await b.truth.ok('clear', [b.name]);
    // 30 slots of tools (no stack), then stone, planks and glass a partial stack each: 3 free slots
    const tools = ['wooden_sword', 'stone_sword', 'iron_sword', 'golden_sword', 'diamond_sword', 'wooden_axe', 'stone_axe', 'iron_axe', 'golden_axe', 'diamond_axe', 'wooden_hoe', 'stone_hoe', 'iron_hoe', 'golden_hoe', 'diamond_hoe', 'wooden_shovel', 'stone_shovel', 'iron_shovel', 'golden_shovel', 'diamond_shovel', 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'golden_pickaxe', 'diamond_pickaxe', 'shears', 'bow', 'fishing_rod', 'flint_and_steel', 'compass'];
    for (const t of tools) await b.truth.ok('give', [b.name, t, 1]);
    await b.truth.ok('give', [b.name, 'stone', 30]);
    await b.truth.ok('give', [b.name, 'oak_planks', 30]);
    await b.truth.ok('give', [b.name, 'glass', 30]);
    await until(() => (free(b) === 3 ? true : undefined), 10_000, '3 free slots');
    say(`probe: given: ${free(b)} free | ${slotsLine(b)}`);
    // the bot places 2 stone and 2 planks itself (stack requests of its own)
    const at = (dx: number): Vec3 => ({ x: L.home.x + dx, y: F, z: L.home.z - 2 });
    for (const [i, item] of (['stone', 'stone', 'oak_planks', 'oak_planks'] as const).entries()) {
      const r = await mob.skills.place(at(i - 1), { item });
      say(`probe: place ${item} at ${at(i - 1).x - L.home.x}: ${r.ok ? 'ok' : r.reason}`);
    }
    await mob.loop.waitTicks(20);
    say(`probe: after the placements: ${free(b)} free | ${slotsLine(b)}`);
    const logistics = homeControlOf(b.task)!.logistics;
    const scan = await logistics.scan(() => false, { force: true, retry: true });
    say(`probe: scan ${scan.read.length} read`);
    const before = free(b);
    const r = await logistics.takeLoose(() => false, { stone: 20, oak_planks: 20, glass: 10, dirt: 10, sand: 10 }, { keepFree: 1 });
    await mob.loop.waitTicks(20);
    say(`probe: take: ${JSON.stringify(r.taken)}${r.reason ? ` (${r.reason})` : ''}: ${before} -> ${free(b)} free | ${slotsLine(b)}`);
    expect(free(b)).toBeGreaterThanOrEqual(1);
  }, 300_000);

  /** 30 tools that stack to 1 each: slots filled with no item a build or a chore wants. */
  const TOOLS = ['wooden_sword', 'stone_sword', 'iron_sword', 'golden_sword', 'diamond_sword', 'wooden_axe', 'stone_axe', 'iron_axe', 'golden_axe', 'diamond_axe', 'wooden_hoe', 'stone_hoe', 'iron_hoe', 'golden_hoe', 'diamond_hoe', 'wooden_shovel', 'stone_shovel', 'iron_shovel', 'golden_shovel', 'diamond_shovel', 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'golden_pickaxe', 'diamond_pickaxe', 'shears', 'bow', 'fishing_rod', 'flint_and_steel', 'compass'];
  /** The carried shulker boxes with their contents (the inventory model's wire items). */
  const boxes = (b: BuildBot): { slot: number; name: string; contents: Record<string, number> }[] => {
    const inv = b.built.mobility!.world.inventory;
    return inv.slots.slice(0, 36).flatMap((s, i) => (s && isShulkerBox(s.name) ? [{ slot: i, name: s.name, contents: shulkerContents(inv.rawItem(0, i)) }] : []));
  };
  /** A box of `colour` holding `slots`, made at `at`, broken by the console and picked up. */
  async function carryBox(b: BuildBot, at: Vec3, colour: string, slots: [string, number][]): Promise<void> {
    const n0 = boxes(b).length;
    await teleport(b, centre({ x: at.x, y: F, z: at.z - 2 }));
    await truthLoaded(b.truth, 'set', [at.x, at.y, at.z, `${colour}_shulker_box`]);
    for (const [item, n] of slots) await truthLoaded(b.truth, 'chestput', [at.x, at.y, at.z, item, n, 1]);
    const total = slots.reduce((a, [, n]) => a + n, 0);
    await until(async () => {
      const r = await b.truth.ok<{ counts?: Record<string, number> }>('container', [at.x, at.y, at.z]);
      return Object.values(r.counts ?? {}).reduce((a, v) => a + v, 0) === total ? true : undefined;
    }, 10_000, `the ${colour} box holds ${total}`);
    await buildCmd('setblock', String(at.x), String(at.y), String(at.z), 'air', '[]', 'destroy');
    for (let i = 0; i < 4 && boxes(b).length <= n0; i++) {
      await b.built.mobility!.skills.collect(5 + 3 * i, 100, { origin: centre(at), filter: (it) => isShulkerBox(it.name) });
      await until(() => (boxes(b).length > n0 ? true : undefined), 4_000, 'the box picked up').catch(() => undefined);
    }
    if (boxes(b).length <= n0) throw new Error(`the ${colour} box was not picked up`);
  }
  /** Every cell of `cells` at `at` against the world (names only); the rest of the box air. */
  // (`strip`: the rows of z one truth call compares; a layer of many kinds in one call is a message the server drops)
  async function compare(b: BuildBot, size: Vec3, cells: JavaCell[], at: Vec3, strip = size.z): Promise<{ diffs: number; compared: number; first: unknown[] }> {
    const cellAt = new Map(cells.map((x) => [`${x.pos.x},${x.pos.y},${x.pos.z}`, x.java.replace(/\[.*$/, '')] as const));
    let diffs = 0;
    let compared = 0;
    const first: unknown[] = [];
    for (let y = 0; y < size.y; y++) {
      for (let z0 = 0; z0 < size.z; z0 += strip) {
        const z1 = Math.min(size.z, z0 + strip) - 1;
        const d = await b.truth.blocksDiff({ x: at.x, y: at.y + y, z: at.z + z0 }, { x: at.x + size.x - 1, y: at.y + y, z: at.z + z1 }, (p) => cellAt.get(`${p.x - at.x},${p.y - at.y},${p.z - at.z}`) ?? 'air');
        diffs += d.diffs;
        compared += d.count;
        first.push(...d.first.slice(0, 10));
      }
    }
    return { diffs, compared, first };
  }
  const chestAt = async (b: BuildBot, p: Vec3): Promise<Record<string, number>> => (await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [p.x, p.y, p.z])).counts ?? {};
  const placedOf = (s: string): number => Number(/(\d+) \/ \d+ placed/.exec(s)?.[1] ?? 0);
  /** The end line of the build `label`, or a refusal of its fetch. */
  const ended = (b: BuildBot, label: string, from: number): string | undefined => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !x.includes(': fetching')) || /^build: (nothing fetched|fetch for .* stopped)/.test(x));
  async function freshSite(b: BuildBot): Promise<void> {
    await teleport(b, centre(L.home));
    await clearArea(b.truth, L.home, 14, 6);
    await b.truth.ok('clearmobs', [c.x + 0.5, F, c.z + 0.5, 60]);
    await truthLoaded(b.truth, 'set', [L.chest.x, L.chest.y, L.chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']);
    await b.truth.ok('clear', [b.name]);
  }
  // (a site far from home is set and read with the bot by it: a server with the default tick distance loads only the
  // chunks within 4 of a player)
  async function clearAt(b: BuildBot, c: { x: number; z: number }, r: number, h: number): Promise<void> {
    await teleport(b, centre({ x: c.x, y: F, z: c.z }));
    await clearArea(b.truth, c, r, h);
  }
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, what, 500);

  it.skipIf(!want('room'))('room: 0 free slots, the next block in a full box: the build parks at home and goes on to done', async () => {
    const b = bot!;
    await freshSite(b);
    // the build: a row each of 10 glass, 10 oak planks and 10 stone
    const cells: JavaCell[] = [];
    for (const [z, java] of ['glass', 'oak_planks', 'stone'].entries()) for (let x = 0; x < 10; x++) cells.push({ pos: { x, y: 0, z }, java });
    const size = { x: 10, y: 1, z: 3 };
    writeFileSync(join(builds, 'roomrow.schem'), writeSchem(size, cells, 3));
    // the kit: a white box full (the stone and 26 stacks of dirt: no room), 3 stacks of smooth quartz the build does not
    // place, the glass and the planks loose, 30 tools: 0 free slots
    await carryBox(b, { x: L.home.x + 4, y: F, z: L.home.z - 4 }, 'white', [['stone', 64], ...Array.from({ length: 26 }, (): [string, number] => ['dirt', 64])]);
    for (let i = 0; i < 3; i++) await b.truth.ok('give', [b.name, 'smooth_quartz', 64]);
    await b.truth.ok('give', [b.name, 'glass', 10]);
    await b.truth.ok('give', [b.name, 'oak_planks', 10]);
    for (const t of TOOLS) await b.truth.ok('give', [b.name, t, 1]);
    await until(() => (free(b) === 0 ? true : undefined), 10_000, '0 free slots');
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`room: kit ${free(b)} free | ${slotsLine(b)}`);
    const site = { x: L.home.x + 3, y: F, z: L.home.z + 4 };
    const label = `file roomrow at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    const t0 = Date.now();
    await b.command(`!build file roomrow ${site.x} ${site.y} ${site.z} fetch`);
    const end = await until(() => ended(b, label, from), 600_000, 'the end line', 1000);
    await idle(b, 'the build over');
    const s = (Date.now() - t0) / 1000;
    const cmp = await compare(b, size, cells, site);
    const fetched = b.build.fetched.slice(fetchFrom);
    const logs = b.logs.slice(logFrom).filter((l) => / build: (fetch round|no room|.*free slots|park)/.test(l));
    const chest = await chestAt(b, L.chest);
    say(`room: ${end} (${s.toFixed(0)} s); fetch steps ${fetched.join(' | ')}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}; chest ${JSON.stringify(chest)}; ${free(b)} free at the end | logs ${logs.join(' || ')}`);
    say(`room: replies ${b.said.slice(from).join(' || ')}`);
    expect(end).toMatch(/: done, /);
    expect(placedOf(end)).toBe(30);
    expect(cmp.diffs).toBe(0);
    expect(fetched.some((x) => x.startsWith('park at home'))).toBe(true);
  }, 900_000);

  // decision 0167: the Realm's map art stopped with 2 free slots at home, its boxes full, the chests with room: the park had
  // nothing it may put away. ROOM_BEFORE=1 takes the room steps away (BuildHost.parkSlots unset): the build before.
  it.skipIf(!want('fullbox'))('fullbox: 1 free slot, full boxes and a worn spare pickaxe, nothing to park: the round makes room at home and the build goes on', async () => {
    const b = bot!;
    await freshSite(b);
    const before = process.env.ROOM_BEFORE === '1';
    const host = (b.build as unknown as { h: { parkSlots?: unknown } }).h;
    const parkSlots0 = host.parkSlots;
    if (before) delete host.parkSlots;
    const cells: JavaCell[] = [];
    for (const [z, java] of ['glass', 'oak_planks', 'stone'].entries()) for (let x = 0; x < 10; x++) cells.push({ pos: { x, y: 0, z }, java });
    const size = { x: 10, y: 1, z: 3 };
    writeFileSync(join(builds, 'fullrow.schem'), writeSchem(size, cells, 3));
    // a white box: the stone and 26 stacks of gunpowder; an orange box: 27 stacks of gunpowder (nothing the build places);
    // the glass and planks loose, 30 tools and a worn second iron pickaxe without Mending: 1 free slot
    await carryBox(b, { x: L.home.x + 4, y: F, z: L.home.z - 4 }, 'white', [['stone', 64], ...Array.from({ length: 26 }, (): [string, number] => ['gunpowder', 64])]);
    await carryBox(b, { x: L.home.x + 6, y: F, z: L.home.z - 4 }, 'orange', Array.from({ length: 27 }, (): [string, number] => ['gunpowder', 64]));
    await b.truth.ok('give', [b.name, 'glass', 10]);
    await b.truth.ok('give', [b.name, 'oak_planks', 10]);
    for (const t of TOOLS) await b.truth.ok('give', [b.name, t, 1]);
    await b.truth.ok('givedamaged', [b.name, 'iron_pickaxe', 200, 1]);
    await until(() => (free(b) === 1 ? true : undefined), 10_000, '1 free slot');
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`fullbox${before ? ' (before)' : ''}: kit ${free(b)} free | ${slotsLine(b)}`);
    const site = { x: L.home.x + 3, y: F, z: L.home.z + 4 };
    const label = `file fullrow at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    const t0 = Date.now();
    try {
      await b.command(`!build file fullrow ${site.x} ${site.y} ${site.z} fetch`);
      // (a round's own line, `made room at home: ...`, is no end line)
      const end = await until(() => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !/: (fetching|fetch round \d+: made room)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x)), 600_000, 'the end line', 1000);
      await idle(b, 'the build over');
      const s = (Date.now() - t0) / 1000;
      const cmp = await compare(b, size, cells, site);
      const fetched = b.build.fetched.slice(fetchFrom);
      const logs = b.logs.slice(logFrom).filter((l) => / build: (fetch round|no room|.*free slots|park|made room)/.test(l));
      const chest = await chestAt(b, L.chest);
      const stops = b.said.slice(from).filter((x) => /inventory is full|stopped/.test(x)).length;
      say(`fullbox${before ? ' (before)' : ''}: ${end} (${s.toFixed(0)} s); ${stops} stops; fetch steps ${fetched.join(' | ')}; blocksdiff ${cmp.diffs} of ${cmp.compared}; chest ${JSON.stringify(chest)}; ${free(b)} free at the end | carried boxes ${JSON.stringify(boxes(b).map((x) => x.name))} | logs ${logs.join(' || ')}`);
      say(`fullbox: replies ${b.said.slice(from).join(' || ')}`);
      if (before) return;
      expect(end).toMatch(/: done, /);
      expect(placedOf(end)).toBe(30);
      expect(cmp.diffs).toBe(0);
      expect(stops).toBe(0);
      expect(b.said.slice(from).some((x) => x.includes('made room at home: put '))).toBe(true);
      // the tools of the kit stay (one of each; the compass stacks, so the park may take it), the worn second pickaxe may go,
      // the box of stone stays carried
      for (const t of TOOLS.filter((x) => x !== 'compass')) expect(b.built.mobility!.world.inventory.count(t), t).toBeGreaterThanOrEqual(1);
      expect(boxes(b).map((x) => x.name)).toContain('white_shulker_box');
    } finally {
      if (before) host.parkSlots = parkSlots0;
      await b.command('!build stop').catch(() => undefined);
      await idle(b, 'the stop over').catch(() => undefined);
    }
  }, 900_000);

  // Track B25: on the Realm's map art, 150 blocks from home with 1 or 2 free slots, 45 rounds ended `done in 0 commands`
  // while home held the kind the runner was out of, and every trip back landed by home (a few blocks off the art's edge),
  // the build then walking 130 blocks to its section. Here a strip 112 long whose west end is 6 blocks from home, the
  // gray_terracotta at home, the strip's stone end in a full carried box, 33 tools: 2 free slots. autoFly on (no elytra:
  // a trip walks to its landing, as the Realm's did in 0 s).
  it.skipIf(!want('farsite'))('farsite: 2 free slots, the kind at home, the far end over 100 blocks out: no empty round, every trip back lands by its section, done', async () => {
    const b = bot!;
    const LEN = 112;
    const site = { x: L.home.x + 6, y: F, z: L.home.z + 4 };
    for (let x = 0; x < LEN + 28; x += 28) await clearAt(b, { x: site.x + x, z: site.z }, 14, 6);
    await freshSite(b); // (after: the strip's clearing takes the home chest away)
    const cells: JavaCell[] = [];
    for (let x = 0; x < LEN; x++) {
      cells.push({ pos: { x, y: 0, z: 0 }, java: 'gray_terracotta' });
      cells.push({ pos: { x, y: 0, z: 1 }, java: x >= LEN - 24 ? 'stone' : 'gray_terracotta' });
    }
    const gray = cells.filter((x) => x.java === 'gray_terracotta').length;
    const size = { x: LEN, y: 1, z: 2 };
    writeFileSync(join(builds, 'farstrip.schem'), writeSchem(size, cells, 3));
    for (let left = gray + 16; left > 0; left -= 64) await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'gray_terracotta', Math.min(64, left), 1]);
    await carryBox(b, { x: L.home.x + 4, y: F, z: L.home.z - 4 }, 'white', [['stone', 64], ...Array.from({ length: 26 }, (): [string, number] => ['gunpowder', 64])]);
    for (const t of [...TOOLS, 'netherite_sword', 'netherite_axe', 'netherite_hoe']) await b.truth.ok('give', [b.name, t, 1]);
    // (FARSITE_FREE=1: a worn second iron pickaxe without Mending too, 1 free slot: the round makes room at home first)
    const free1 = process.env.FARSITE_FREE === '1';
    if (free1) await b.truth.ok('givedamaged', [b.name, 'iron_pickaxe', 200, 1]);
    const want0 = free1 ? 1 : 2;
    await until(() => (free(b) === want0 ? true : undefined), 10_000, `${want0} free slots`);
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`farsite: kit ${free(b)} free | ${slotsLine(b)}`);
    const fly0 = b.settings.get('autoFly');
    const flyMin0 = b.settings.get('flyMin');
    b.settings.set('flyMin', 20); // (every trip past 20 blocks goes the build's trip way, with its landing and its line)
    b.settings.set('autoFly', true);
    const label = `file farstrip at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    const t0 = Date.now();
    try {
      await b.command(`!build file farstrip ${site.x} ${site.y} ${site.z} fetch`);
      const end = await until(() => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !/: (fetching|fetch round \d+: made room)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x)), 1_500_000, 'the end line', 1000);
      await idle(b, 'the build over');
      const s = (Date.now() - t0) / 1000;
      await teleport(b, centre({ x: site.x + LEN / 2, y: F, z: site.z - 2 }));
      const cmp = await compare(b, size, cells, site);
      const logs = b.logs.slice(logFrom);
      const rounds = logs.filter((l) => /build: fetch round \d+ for .* done in \d+ commands/.test(l));
      const empty = rounds.filter((l) => l.includes('done in 0 commands')).length;
      const without = logs.filter((l) => l.includes('went on without')).length;
      const backs = logs.filter((l) => l.includes('build: trip back to the build: '));
      const leftOf = (l: string): number => Number(/; (-?\d+) blocks from the goal$/.exec(l)?.[1] ?? NaN);
      const lefts = backs.map(leftOf);
      say(`farsite: ${end} (${s.toFixed(0)} s); ${rounds.length} rounds, ${empty} of 0 commands, ${without} went on without; trips back ${backs.length}, blocks from the goal after each ${JSON.stringify(lefts)}; blocksdiff ${cmp.diffs} of ${cmp.compared}; ${free(b)} free at the end; fetch steps ${b.build.fetched.slice(fetchFrom).join(' | ')}`);
      say(`farsite: trips ${backs.join(' || ')}`);
      say(`farsite: rounds ${rounds.join(' || ')}`);
      say(`farsite: replies ${b.said.slice(from).join(' || ')}`);
      expect(empty).toBe(0);
      expect(without).toBe(0);
      expect(end).toMatch(/: done, /);
      expect(placedOf(end)).toBe(2 * LEN);
      expect(cmp.diffs).toBe(0);
      for (const l of lefts) expect(l).toBeLessThanOrEqual(12);
    } finally {
      b.settings.set('autoFly', fly0);
      b.settings.set('flyMin', flyMin0);
      await b.command('!build stop').catch(() => undefined);
      await idle(b, 'the stop over').catch(() => undefined);
      for (let x = 0; x < LEN + 28; x += 28) await clearAt(b, { x: site.x + x, z: site.z }, 14, 6).catch(() => undefined);
    }
  }, 1_800_000);

  // Track B25: after a refused hotbar move (B24's tall art) the model was wrong: the digger chose a pickaxe the server did
  // not hold, three digs timed out and the bot was shut in. A refusal forced here: a move of more than the slot holds.
  it.skipIf(!want('refused'))('refused: a refused item stack request asks the server for the whole inventory; the model matches it after', async () => {
    const b = bot!;
    await freshSite(b);
    const w = b.built.mobility!.world;
    await b.truth.ok('give', [b.name, 'cobblestone', 10]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await until(() => (w.inventory.count('cobblestone') === 10 && w.inventory.count('stone_pickaxe') === 1 ? true : undefined), 10_000, 'the items');
    const slot = w.inventory.slots.findIndex((s) => s?.name === 'cobblestone');
    const to = w.inventory.slots.slice(9, 36).findIndex((s) => !s) + 9;
    const ctr = new Containers(b.conn, w.inventory);
    const asked0 = w.resync.stats.asked;
    const resynced0 = w.resync.stats.resynced;
    try {
      // a stale stack id in the model (as after a move the model missed): the server refuses the move
      const held = w.inventory.slots[slot] as { stackId?: number };
      const id0 = held.stackId;
      held.stackId = (id0 ?? 0) + 100_000;
      const r = await ctr.move({ window: 0, slot }, { window: 0, slot: to }, 5);
      say(`refused: move ok ${r.ok} (${r.ok ? "" : r.reason}), stack id ${id0} sent as ${(id0 ?? 0) + 100_000}; resync asked ${w.resync.stats.asked - asked0}`);
      await until(() => (w.resync.stats.resynced > resynced0 && w.inventory.unsure === undefined ? true : undefined), 15_000, 'the resync');
      const inv = await b.truth.ok<{ counts: Record<string, number> }>('inv', [b.name]);
      const model: Record<string, number> = {};
      for (const s of w.inventory.slots.slice(0, 36)) if (s) model[s.name] = (model[s.name] ?? 0) + s.count;
      say(`refused: move ok ${r.ok} (${r.ok ? "" : r.reason}); resync asked ${w.resync.stats.asked - asked0}, resynced ${w.resync.stats.resynced - resynced0} in ${w.resync.stats.lastMs} ms; model ${JSON.stringify(model)}; server ${JSON.stringify(inv.counts)}`);
      expect(r.ok).toBe(false);
      expect(w.resync.stats.asked - asked0).toBeGreaterThanOrEqual(1);
      expect(model).toEqual(Object.fromEntries(Object.entries(inv.counts).map(([k, n]) => [k.replace(/^minecraft:/, ''), n])));
    } finally {
      ctr.dispose();
    }
  }, 120_000);

  it.skipIf(!want('chore'))("chore: a stopped build, the home unload: the build's boxes stay empty, its blocks out of every box", async () => {
    const b = bot!;
    await freshSite(b);
    // the build: a floor of 4 x 4 stone and 2 white boxes on it
    const cells: JavaCell[] = [];
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) cells.push({ pos: { x, y: 0, z }, java: 'stone' });
    cells.push({ pos: { x: 1, y: 1, z: 1 }, java: 'white_shulker_box' }, { pos: { x: 2, y: 1, z: 2 }, java: 'white_shulker_box' });
    const size = { x: 4, y: 2, z: 4 };
    writeFileSync(join(builds, 'chorebox.schem'), writeSchem(size, cells, 3));
    // home: 2 empty white boxes parked in the chest; carried: 2 empty white boxes, an empty orange box (a spare), the
    // stone; after the stop 3 stacks of smooth quartz and 3 of dirt (the chore's to put away)
    await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'white_shulker_box', 1, 2]);
    await b.truth.ok('give', [b.name, 'white_shulker_box', 1]);
    await b.truth.ok('give', [b.name, 'white_shulker_box', 1]);
    await b.truth.ok('give', [b.name, 'orange_shulker_box', 1]);
    await b.truth.ok('give', [b.name, 'stone', 20]);
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const site = { x: L.home.x + 3, y: F, z: L.home.z + 4 };
    const label = `file chorebox at ${site.x} ${site.y} ${site.z}`;
    let from = b.said.length;
    await b.command(`!build file chorebox ${site.x} ${site.y} ${site.z} fetch`);
    // (this build's count: an idle status names the last build's, done before it)
    await until(() => ((!b.build.status().startsWith('build: idle') && placedOf(b.build.status()) >= 4) || ended(b, label, from) ? true : undefined), 300_000, '4 placed', 500);
    expect(ended(b, label, from)).toBeUndefined();
    from = b.said.length;
    await b.command('!build stop');
    await b.reply((x) => x.startsWith('stopped build ') || x.startsWith('build: '), from, 60_000);
    await idle(b, 'the stop over');
    for (let i = 0; i < 3; i++) await b.truth.ok('give', [b.name, 'smooth_quartz', 64]);
    for (let i = 0; i < 3; i++) await b.truth.ok('give', [b.name, 'dirt', 64]);
    await teleport(b, centre(L.home));
    await sleep(1500);
    say(`chore: stopped at ${b.build.status()} | ${slotsLine(b)} | home ${JSON.stringify(Object.fromEntries(homeCounts(b.task)))}`);
    const logFrom = b.logs.length;
    const r = await homeControlOf(b.task)!.start({ kind: 'unload', all: true }).result;
    await idle(b, 'the unload over');
    const carried = boxes(b);
    const chest = await chestAt(b, L.chest);
    say(`chore: ${JSON.stringify(r)} | carried boxes ${JSON.stringify(carried)} | chest ${JSON.stringify(chest)} | memory ${JSON.stringify(Object.fromEntries(homeCounts(b.task)))}`);
    const unloadLogs = b.logs.slice(logFrom).filter((l) => /unload|stash|fill|tidy|box/.test(l)).slice(-30);
    say(`chore: logs ${unloadLogs.join(' || ')}`);
    for (const bx of carried.filter((x) => x.name === 'white_shulker_box')) expect(bx.contents).toEqual({});
    for (const bx of carried) expect(bx.contents.stone ?? 0).toBe(0);
    // the build resumes and ends done (its boxes placed empty)
    from = b.said.length;
    await b.command('!build resume');
    const end = await until(() => ended(b, label, from), 600_000, 'the end line', 1000);
    await idle(b, 'the build over');
    const cmp = await compare(b, size, cells, site);
    const placedBoxes = [];
    for (const [x, z] of [[1, 1], [2, 2]] as const) placedBoxes.push(await b.truth.ok<{ total?: number }>('container', [site.x + x, site.y + 1, site.z + z]).catch((e: unknown) => ({ error: String(e) })));
    say(`chore: resumed ${end}; blocksdiff ${cmp.diffs} of ${cmp.compared}; placed boxes ${JSON.stringify(placedBoxes)}`);
    expect(end).toMatch(/: done, /);
    expect(cmp.diffs).toBe(0);
    for (const pb of placedBoxes) expect(pb).toMatchObject({ total: 0 });
  }, 900_000);

  it.skipIf(!want('mine'))('mine: a resumed build short of stone gets it off the site, never from its own floor', async () => {
    const b = bot!;
    await freshSite(b);
    // the build: a floor of 6 x 6 stone and 3 rings of 20 stone on it (96)
    const cells: JavaCell[] = [];
    for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) cells.push({ pos: { x, y: 0, z }, java: 'stone' });
    for (let y = 1; y <= 3; y++) for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) if (x === 0 || z === 0 || x === 5 || z === 5) cells.push({ pos: { x, y, z }, java: 'stone' });
    const size = { x: 6, y: 4, z: 6 };
    writeFileSync(join(builds, 'minefloor.schem'), writeSchem(size, cells, 3));
    const site = { x: L.home.x + 3, y: F, z: L.home.z + 3 };
    // the base's protection (protectRadius) a sphere of 3 round the home point: the build outside it (on the Realm the
    // dug cells of the house's floor lay outside the sphere)
    const radius0 = b.settings.get('protectRadius');
    b.settings.set('protectRadius', 3);
    // a stone patch off the site (7 x 7, 2 deep: 98, more than the build lacks; in the ground 10 blocks west of the home point)
    const patch = { x: L.home.x - 10, z: L.home.z };
    await truthLoaded(b.truth, 'fill', [patch.x - 3, F - 2, patch.z - 3, patch.x + 3, F - 1, patch.z + 3, 'stone']);
    await b.truth.ok('give', [b.name, 'stone', 64]);
    await b.truth.ok('give', [b.name, 'stone', 32]);
    await b.truth.ok('give', [b.name, 'diamond_pickaxe', 1]);
    await b.truth.ok('give', [b.name, 'furnace', 1]);
    await b.truth.ok('give', [b.name, 'coal', 16]);
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const label = `file minefloor at ${site.x} ${site.y} ${site.z}`;
    let from = b.said.length;
    await b.command(`!build file minefloor ${site.x} ${site.y} ${site.z} fetch`);
    // (this build's count: an idle status names the last build's, done before it)
    await until(() => ((!b.build.status().startsWith('build: idle') && placedOf(b.build.status()) >= 40) || ended(b, label, from) ? true : undefined), 300_000, '40 placed', 200);
    expect(ended(b, label, from)).toBeUndefined();
    from = b.said.length;
    await b.command('!build stop');
    await b.reply((x) => x.startsWith('stopped build ') || x.startsWith('build: '), from, 60_000);
    await idle(b, 'the stop over');
    const floor = await compare(b, { x: 6, y: 1, z: 6 }, cells.filter((x) => x.pos.y === 0), site);
    say(`mine: stopped at ${b.build.status()}; the floor ${floor.diffs} of ${floor.compared} differ`);
    // the stone it carries gone: the resume has to get more (the floor is the nearest stone)
    await buildCmd('clear', b.name, 'stone');
    await until(() => (b.built.mobility!.world.inventory.count('stone') === 0 ? true : undefined), 10_000, 'no stone carried');
    from = b.said.length;
    const logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    await b.command('!build resume');
    const end = await until(() => ended(b, label, from), 900_000, 'the end line', 1000);
    await idle(b, 'the build over');
    const cmp = await compare(b, size, cells, site);
    const patchLeft = await b.truth.blocksDiff({ x: patch.x - 3, y: F - 2, z: patch.z - 3 }, { x: patch.x + 3, y: F - 1, z: patch.z + 3 }, () => 'stone');
    const fetched = b.build.fetched.slice(fetchFrom);
    const skips = b.logs.slice(logFrom).filter((l) => /protected|skipping stone/.test(l)).length;
    say(`mine: ${end}; fetch steps ${fetched.join(' | ')}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}; the patch: ${patchLeft.diffs} of ${patchLeft.count} mined; ${skips} protected skips logged`);
    say(`mine: replies ${b.said.slice(from).join(' || ')}`);
    b.settings.set('protectRadius', radius0);
    expect(end).toMatch(/: done, /);
    expect(fetched.some((x) => x.startsWith('get '))).toBe(true);
    expect(cmp.diffs).toBe(0);
    expect(patchLeft.diffs).toBeGreaterThan(0);
  }, 1_200_000);

  // Track B26: after a deploy the build resumed by itself and went home to read the chests again; `!build status`
  // answered `build: idle` all through it (a deploy check waits only while it says `fetching`)
  it.skipIf(!want('status'))('status: `!build status` through a resume that walks home to read the chests: it says the resume and its step, never idle', async () => {
    const b = bot!;
    const site = { x: L.home.x + 56, y: F, z: L.home.z + 4 };
    await clearAt(b, site, 14, 6);
    await freshSite(b);
    await b.truth.ok('give', [b.name, 'end_stone', 64]);
    await b.truth.ok('give', [b.name, 'dirt', 16]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true }); // (the chest read empty)
    await teleport(b, centre({ x: site.x - 2, y: F, z: site.z }));
    await sleep(1500);
    const label = `wall 16x4 end_stone`;
    let from = b.said.length;
    await b.command(`!build wall ${site.x} ${F} ${site.z} ${site.x + 15} ${site.z} 4 end_stone fetch`);
    // (stopped at once by the controller: a wall of carried blocks goes up in seconds)
    await until(() => ((!b.build.status().startsWith('build: idle') && placedOf(b.build.status()) >= 4) || ended(b, label, from) ? true : undefined), 300_000, '4 placed', 20);
    expect(ended(b, label, from)).toBeUndefined();
    const stopped = b.build.stop();
    say(`status: ${stopped}`);
    await idle(b, 'the stop over');
    // the end stone it carries gone; a player puts it in the home chest after the last read (the memory: none at home)
    await buildCmd('clear', b.name, 'end_stone');
    await until(() => (b.built.mobility!.world.inventory.count('end_stone') === 0 ? true : undefined), 10_000, 'no end stone carried');
    // (the bot by the home chest while it is filled and back where it stood: a server with the default tick distance
    // loads only the chunks within 4 of a player)
    const stood = b.task.position()!;
    await teleport(b, centre(L.home));
    await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'end_stone', 64, 1]);
    await teleport(b, stood);
    from = b.said.length;
    const logFrom = b.logs.length;
    // the status as the owner asks it (the chat command) every 2 s, and the controller's line every 250 ms, from the
    // resume's reply to the build's end line
    const asked: { t: number; line: string }[] = [];
    const seen: { t: number; line: string }[] = [];
    const resumedAt = (): number | undefined => (b.said.slice(from).some((x) => x.startsWith('resuming build ')) ? Date.now() : undefined);
    let polling = true;
    let res: number | undefined;
    let t0 = Date.now();
    let endAt: number | undefined;
    const poll = (async () => {
      let k = 0;
      while (polling) {
        res ??= resumedAt();
        if (res !== undefined && endAt === undefined) {
          if (ended(b, label, from)) endAt = Date.now();
          else {
            const line = b.build.status();
            // (each new line in the notes as it comes: a resume that hangs shows its step)
            if (!seen.length || seen[seen.length - 1]!.line.replace(/ \(\d+ s.*\)$/, '') !== line.replace(/ \(\d+ s.*\)$/, '')) say(`status: ${((Date.now() - t0) / 1000).toFixed(1)} s: ${line}`);
            seen.push({ t: Date.now(), line });
            if (k++ % 8 === 0) {
              const n = b.said.length;
              const t = Date.now();
              await b.command('!build status').catch(() => undefined);
              const r = await b.reply((x) => x.startsWith('build: '), n, 5_000).catch(() => undefined);
              if (r && !ended(b, label, from)) asked.push({ t, line: r });
            }
          }
        }
        await sleep(250);
      }
    })();
    t0 = Date.now();
    await b.command('!build resume');
    const end = await until(() => ended(b, label, from), 300_000, 'the end line', 1000).catch((e: unknown) => {
      say(`status: no end line; said since the resume: ${b.said.slice(from).join(' | ')}; processes: ${b.processes.userProcesses().map((p) => p.name).join(', ')}`);
      polling = false;
      throw e;
    });
    await idle(b, 'the build over');
    polling = false;
    await poll;
    const s = (Date.now() - t0) / 1000;
    const trips = b.logs.slice(logFrom).filter((l) => l.includes('going home to read them'));
    const plain = (x: string): string => x.replace(/ \(\d+ s; \d+ s in all\)$/, '').replace(/ \(\d+ s\)/g, '');
    const turns = seen.map((x) => plain(x.line)).filter((x, i, a) => i === 0 || a[i - 1] !== x);
    // (an idle line whose last end is this build's done line came after the end, before the poll saw the end line)
    const before = (x: { line: string }): boolean => x.line.startsWith('build: idle') && !x.line.includes(`(last: build ${label}: done`);
    const idleSeen = seen.filter(before).length;
    const idleAsked = asked.filter(before);
    say(`status: ${end} (${s.toFixed(0)} s); ${trips.length} trips home to read the chests; ${seen.length} lines read from the resume's reply to the end line, ${idleSeen} idle; in turn: ${turns.join(' | ')}`);
    say(`status: asked ${asked.length} times: ${asked.map((x) => `${((x.t - t0) / 1000).toFixed(0)} s ${x.line}`).join(' | ')}`);
    expect(res).toBeDefined();
    expect(trips.length).toBe(1);
    expect(end).toMatch(/: done, /);
    expect(turns.some((x) => x.startsWith('build: resuming wall 16x4 end_stone: a trip home to read the home chests again'))).toBe(true);
    expect(asked.some((x) => x.line.startsWith('build: resuming wall 16x4 end_stone: '))).toBe(true);
    expect(idleSeen).toBe(0);
    expect(idleAsked).toEqual([]);
  }, 900_000);

  // Track B28 (decision 0169 addendum): a build that comes down by water keeps its water bucket as build gear. On the Realm
  // an unload at home stored the bucket in a chest, and the build's water drops stopped for 9 hours (every way down a
  // walk). Here buildScaffoldKeep is `on` (every build keeps its hidden scaffold, so its way down is the water's): a
  // build stopped, the home unload keeps the bucket; then the bucket and the blocks are in the home chest (as the old
  // unload left them) and the resume's take brings the bucket back with the blocks.
  it.skipIf(!want('bucket'))('bucket: the home unload keeps the build’s water bucket, and a take with none carried brings it back', async () => {
    const b = bot!;
    const keep0 = b.settings.get('buildScaffoldKeep');
    await freshSite(b);
    b.settings.set('buildScaffoldKeep', 'on');
    try {
      await b.truth.ok('give', [b.name, 'end_stone', 64]);
      await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
      await b.truth.ok('give', [b.name, 'water_bucket', 1]);
      await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
      const site = { x: L.home.x + 4, y: F, z: L.home.z + 4 };
      await teleport(b, centre({ x: site.x - 2, y: F, z: site.z }));
      await sleep(1500);
      const label = `wall 16x4 end_stone`;
      let from = b.said.length;
      await b.command(`!build wall ${site.x} ${F} ${site.z} ${site.x + 15} ${site.z} 4 end_stone fetch`);
      await until(() => ((!b.build.status().startsWith('build: idle') && placedOf(b.build.status()) >= 4) || ended(b, label, from) ? true : undefined), 300_000, '4 placed', 20);
      expect(ended(b, label, from)).toBeUndefined();
      say(`bucket: ${b.build.stop()}`);
      await idle(b, 'the stop over');
      await teleport(b, centre(L.home));
      await sleep(1500);
      const r = await homeControlOf(b.task)!.start({ kind: 'unload', all: true }).result;
      await idle(b, 'the unload over');
      const kept = b.built.mobility!.world.inventory.count('water_bucket');
      const chest0 = await chestAt(b, L.chest);
      say(`bucket: the unload ${JSON.stringify(r)}; water buckets carried after it ${kept}; chest ${JSON.stringify(chest0)}`);
      expect(kept).toBe(1);
      // the old unload's result: the bucket and the blocks in the home chest, none carried (the memory: none at home)
      await buildCmd('clear', b.name, 'water_bucket');
      await buildCmd('clear', b.name, 'end_stone');
      await until(() => (b.built.mobility!.world.inventory.count('water_bucket') + b.built.mobility!.world.inventory.count('end_stone') === 0 ? true : undefined), 10_000, 'no bucket or end stone carried');
      await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'end_stone', 64, 1]);
      await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'water_bucket', 1, 1]);
      await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true }); // (the memory: what the chest holds)
      from = b.said.length;
      const logFrom = b.logs.length;
      await b.command('!build resume');
      const end = await until(() => ended(b, label, from), 300_000, 'the end line', 1000);
      await idle(b, 'the build over');
      const after = b.built.mobility!.world.inventory.count('water_bucket');
      const chest1 = await chestAt(b, L.chest);
      const takes = b.logs.slice(logFrom).filter((l) => l.includes('water_bucket')).slice(-4);
      say(`bucket: resumed ${end}; water buckets carried ${after}; chest ${JSON.stringify(chest1)}; logs ${takes.map((l) => l.slice(0, 200)).join(' || ')}`);
      expect(end).toMatch(/: done, /);
      expect(after).toBe(1);
    } finally {
      b.settings.set('buildScaffoldKeep', keep0);
    }
  }, 900_000);

  // Track B27: on the Realm every fetch round's trip home ended at the home point, and the take then walked 43 blocks
  // back towards the build to the barrel that held the round's cobblestone; and all through the build's own trips (to a
  // section, back to the build) `!build status` said `(paused)`. Here the build's blocks are only in a second chest 30
  // blocks from the home point towards the site, 80 blocks out (flyMin 20); 2 free slots, so a job fetched in rounds,
  // each making room at home first.
  it.skipIf(!want('chestwalk'))('chestwalk: each round goes to the chest that holds its blocks, and the status says the build’s own trips', async () => {
    const b = bot!;
    const before = process.env.B27_BEFORE === '1';
    const LEN = 24;
    const site = { x: L.home.x + 80, y: F, z: L.home.z + 4 };
    await clearAt(b, { x: site.x + 12, z: site.z }, 14, 6);
    await freshSite(b);
    const near = { x: L.home.x + 30, y: F, z: L.home.z };
    await truthLoaded(b.truth, 'set', [near.x, near.y, near.z, 'chest']);
    await truthLoaded(b.truth, 'container', [near.x, near.y, near.z, 'clear']);
    const cells: JavaCell[] = [];
    for (let x = 0; x < LEN; x++) for (let z = 0; z < 8; z++) cells.push({ pos: { x, y: 0, z }, java: 'gray_terracotta' });
    const size = { x: LEN, y: 1, z: 8 };
    writeFileSync(join(builds, 'chestrow.schem'), writeSchem(size, cells, 3));
    for (let left = cells.length + 16; left > 0; left -= 64) await truthLoaded(b.truth, 'chestput', [near.x, near.y, near.z, 'gray_terracotta', Math.min(64, left), 1]);
    for (const t of [...TOOLS, 'netherite_sword', 'netherite_axe']) await b.truth.ok('give', [b.name, t, 1]);
    await b.truth.ok('give', [b.name, 'dirt', 16]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await until(() => (free(b) === 2 ? true : undefined), 10_000, '2 free slots');
    await teleport(b, centre(L.home));
    await sleep(1500);
    // (the scan reads the chests the bot's world shows within homeChestRadius: the one 30 out, once it is seen)
    const radius0 = b.settings.get('homeChestRadius');
    b.settings.set('homeChestRadius', 32);
    await until(() => (String(b.built.mobility!.world.blockAt(near)?.name ?? '').endsWith('chest') ? true : undefined), 20_000, 'the chest 30 out seen by the bot');
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    await teleport(b, centre({ x: site.x - 2, y: F, z: site.z }));
    await sleep(1500);
    const fly0 = b.settings.get('autoFly');
    const flyMin0 = b.settings.get('flyMin');
    b.settings.set('flyMin', 20); // (every trip past 20 blocks goes the build's trip way, with its line)
    b.settings.set('autoFly', true);
    const label = `file chestrow at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    // the controller's line and the feet every 250 ms from the command to the end line
    const seen: { t: number; line: string; x: number; z: number }[] = [];
    let polling = true;
    // (each new status line is noted at once, and 180 s with no new log line, status or chat ends the wait: stalled)
    let moved = Date.now();
    let marks = '';
    const poll = (async () => {
      while (polling) {
        const p = b.task.position();
        const line = b.build.status();
        if (p) seen.push({ t: Date.now(), line, x: p.x, z: p.z });
        const m = `${b.logs.length}|${b.said.length}|${line}`;
        if (m !== marks) {
          if (line !== marks.split('|')[2]) say(`chestwalk: status ${line}`);
          marks = m;
          moved = Date.now();
        }
        await sleep(250);
      }
    })();
    const t0 = Date.now();
    try {
      await b.command(`!build file chestrow ${site.x} ${site.y} ${site.z} fetch`);
      // (as farsite: a fetch that stops before the job says so in its own words)
      const end = await until(() => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !/: (fetching|fetch round \d+: made room)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x)) ?? (Date.now() - moved > 180_000 ? `stalled: ${b.build.status()}` : undefined), 1_500_000, 'the end line', 1000);
      if (end.startsWith('stalled')) say(`chestwalk: ${end}; said ${b.said.slice(from).slice(-8).join(' || ')}; processes ${b.processes.userProcesses().map((x) => x.name).join(', ')}`);
      else await idle(b, 'the build over');
      polling = false;
      await poll;
      const s = (Date.now() - t0) / 1000;
      await teleport(b, centre({ x: site.x + LEN / 2, y: F, z: site.z - 2 }));
      const cmp = await compare(b, size, cells, site);
      const logs = b.logs.slice(logFrom);
      const homeTrips = logs.filter((l) => l.includes('build: trip home for '));
      const goalOf = (l: string): string => /in \d+ s to (-?\d+ -?\d+ -?\d+)/.exec(l)?.[1] ?? '?';
      const rounds = logs.filter((l) => /build: fetch round \d+ for .* done in \d+ commands/.test(l) || /build: fetch for .* done in \d+ commands/.test(l));
      // the walk of each fetch: the feet's way while the status says fetching
      let walked = 0;
      let fetchS = 0;
      for (let i = 1; i < seen.length; i++) {
        if (!seen[i]!.line.startsWith('build: fetching') || !seen[i - 1]!.line.startsWith('build: fetching')) continue;
        walked += Math.hypot(seen[i]!.x - seen[i - 1]!.x, seen[i]!.z - seen[i - 1]!.z);
        fetchS += (seen[i]!.t - seen[i - 1]!.t) / 1000;
      }
      const paused = seen.filter((x) => x.line.endsWith('(paused)'));
      const walking = seen.filter((x) => x.line.includes(': walking '));
      const plain = (x: string): string => x.replace(/ \(\d+ blocks to go, \d+ s\)/, '').replace(/ \(\d+ s; \d+ s in all\)/, '').replace(/\d+ \/ \d+ placed/, 'N placed');
      const turns = seen.map((x) => plain(x.line)).filter((x, i, a) => i === 0 || a[i - 1] !== x);
      say(`chestwalk${before ? ' (before)' : ''}: ${end} (${s.toFixed(0)} s); ${homeTrips.length} trips home, to ${homeTrips.map(goalOf).join(', ')} (the chest ${near.x} ${near.y} ${near.z}, the home point ${L.home.x} ${L.home.y} ${L.home.z}); walked while fetching ${walked.toFixed(0)} blocks in ${fetchS.toFixed(0)} s; status ${seen.length} lines, ${paused.length} (paused), ${walking.length} walking; blocksdiff ${cmp.diffs} of ${cmp.compared}`);
      say(`chestwalk: trips ${homeTrips.join(' || ')}`);
      say(`chestwalk: rounds ${rounds.join(' || ')}`);
      say(`chestwalk: status in turn ${turns.join(' | ')}`);
      say(`chestwalk: said ${b.said.slice(from).slice(-8).join(' || ')}`);
      expect(end).toMatch(/: done, /);
      expect(cmp.diffs).toBe(0);
      expect(homeTrips.length).toBeGreaterThan(0);
      if (before) return;
      // a take's trip (and one to make room for it) ends at the chest that holds its blocks, a park's at the chest the
      // park puts its stacks in (by the unload's rules: the compass into the empty chest by the home point)
      for (const l of homeTrips) {
        if (!l.includes('trip home for park at home')) {
          expect(goalOf(l)).toBe(`${near.x} ${near.y} ${near.z}`);
          continue;
        }
        const parked = logs.slice(logs.indexOf(l)).map((x) => / park: .* -> \S+ (-?\d+ -?\d+ -?\d+)/.exec(x)?.[1]).find((x) => x !== undefined);
        expect(goalOf(l)).toBe(parked);
      }
      expect(paused).toEqual([]);
      expect(walking.length).toBeGreaterThan(0);
    } finally {
      polling = false;
      b.settings.set('autoFly', fly0);
      b.settings.set('flyMin', flyMin0);
      b.settings.set('homeChestRadius', radius0);
      await b.command('!build stop').catch(() => undefined);
      await idle(b, 'the stop over').catch(() => undefined);
      await truthLoaded(b.truth, 'container', [near.x, near.y, near.z, 'clear']).catch(() => undefined);
      await clearAt(b, { x: site.x + 12, z: site.z }, 14, 6).catch(() => undefined);
    }
  }, 1_800_000);

  /**
   * Track B29: the rules before (B29_BEFORE=1, the measure on the old rules): the round's asks as before (the throwaway
   * kinds' stacks counted free, no room kept), no build block parked to make room, no stock kept by a stopped build.
   */
  const asBefore = (b: BuildBot, only?: 'scaffold'): (() => void) => {
    interface Old { roundAsks?: unknown; laterSlots?: unknown; stockKinds?: unknown; freeSlots(i: string[]): number; parkable(i: string[]): number; looseOnly(): string[]; foodSlots(): number; stackOf(i: string): number }
    const c = b.build as unknown as Old;
    // (the scaffold's kind: B27's rank and cobblestone asked, the build's own kinds counted as scaffold)
    const kinds0 = Object.getOwnPropertyDescriptor(BuildJob.prototype, 'scaffoldKinds')!;
    Object.defineProperty(BuildJob.prototype, 'scaffoldKinds', { ...kinds0, value: () => ({ ask: 'cobblestone', off: [], on: false }) });
    if (!only) {
      c.roundAsks = (job: { plan: { materials: Record<string, number> }; roundNeed(s: number, st: (i: string) => number): unknown }, boxShare = 0) =>
        job.roundNeed(Math.max(0, c.freeSlots([]) + c.parkable([...Object.keys(job.plan.materials), ...c.looseOnly()]) + boxShare - c.foodSlots()), (it) => c.stackOf(it));
      c.laterSlots = () => [];
      c.stockKinds = () => [];
    }
    return () => {
      Object.defineProperty(BuildJob.prototype, 'scaffoldKinds', kinds0);
      delete c.roundAsks;
      delete c.laterSlots;
      delete c.stockKinds;
    };
  };
  /** B29_BEFORE=1: every rule of B29 as before; B29_BEFORE=scaffold: only the scaffold's kind (point 0). */
  const beforeMode = (): { before: boolean; only?: 'scaffold' } => (process.env.B29_BEFORE === 'scaffold' ? { before: true, only: 'scaffold' } : { before: process.env.B29_BEFORE === '1' });
  /** The blocks placed out of the build's cells (scaffold, a pillar's, a support's), by kind, from the place lines. */
  const scaffoldPlaced = (logs: readonly string[], at: Vec3, cells: readonly JavaCell[]): Record<string, number> => {
    const own = new Set(cells.map((x) => `${x.pos.x},${x.pos.y},${x.pos.z}`));
    const out: Record<string, number> = {};
    for (const l of logs) {
      const m = /place \((-?\d+), (-?\d+), (-?\d+)\) (\S+) via .*: ok after/.exec(l);
      if (!m || own.has(`${Number(m[1]) - at.x},${Number(m[2]) - at.y},${Number(m[3]) - at.z}`)) continue;
      out[m[4]!] = (out[m[4]!] ?? 0) + 1;
    }
    return out;
  };

  // Track B29: a live map art stopped twice in 40 minutes, `my inventory is full (1 free slot): no slot for the dirt the
  // build is out of (the home chests hold 244) and nothing more to park at home`: 13 slots of a fixed load, and each round
  // before had asked as much as filled the inventory (the cobblestone and dirt it places counted free and had at once),
  // so the next kind to run out had no slot; and its pillars went up on the dirt the art needs, so every round after one
  // was `out of dirt`. Here an art of 6 kinds in 3 bands on the ground (a job fetched in rounds), then a row of 16
  // cobblestone cells hanging 8 up under a stone bar (a column is the only way to them: the column's own kind is
  // cobblestone) and a row of 16 dirt cells on a second stone bar 10 up (placed after it). 12 tools the build never
  // touches and a stone pickaxe (the scaffold's), 3 stacks of cobblestone and 1 of dirt carried, the kinds in two home chests: each kind's count, the dirt 64
  // fewer (the carried stack is the rest: carried and home cover the art's dirt and nothing more). B29_BEFORE=1: every
  // rule as before; B29_BEFORE=scaffold: only the scaffold's kind as before (the measure on the old rules).
  it.skipIf(!want('nextkinds'))('nextkinds: 13 slots of fixed load, 6 kinds that run out one after another, the art’s dirt no scaffold: every round leaves room for the next, no stop', async () => {
    const b = bot!;
    const { before, only } = beforeMode();
    const tag = before ? (only ? ' (before, the scaffold kind)' : ' (before)') : '';
    const W = 48;
    const D = 32;
    const H = 12; // (the bars' height and the cells on them, cleared)
    const site = { x: L.home.x + 5, y: F, z: L.home.z + 5 };
    // (the bot stands in the site's middle while the site is set or read: a server with the default tick distance loads
    // only the chunks within 4 of a player, and the site's far corner lies further from home)
    const mid = { x: site.x + W / 2 + 0.5, y: F, z: site.z + D + 5.5 };
    const clearSite = async (): Promise<void> => {
      await teleport(b, mid);
      for (let dx = 0; dx < W; dx += 28) for (let dz = 0; dz < D + 20; dz += 28) await clearArea(b.truth, { x: site.x + dx + 10, z: site.z + dz + 10 }, 14, H);
    };
    await clearSite();
    await freshSite(b); // (after: the site's clearing takes the home chest away)
    const chest2 = { x: L.chest.x, y: F, z: L.home.z - 2 };
    await truthLoaded(b.truth, 'set', [chest2.x, chest2.y, chest2.z, 'chest']);
    await truthLoaded(b.truth, 'container', [chest2.x, chest2.y, chest2.z, 'clear']);
    const BANDS = [
      ['cobblestone', 'cobblestone', 'cobblestone', 'cobblestone', 'light_gray_terracotta', 'light_gray_terracotta', 'light_gray_terracotta', 'dirt', 'white_wool', 'oak_planks'],
      ['cobblestone', 'cobblestone', 'dirt', 'dirt', 'dirt', 'dirt', 'white_wool', 'white_wool', 'smooth_stone', 'smooth_stone'],
      ['light_gray_terracotta', 'light_gray_terracotta', 'light_gray_terracotta', 'oak_planks', 'oak_planks', 'oak_planks', 'smooth_stone', 'smooth_stone', 'dirt', 'dirt'],
    ];
    const cells: JavaCell[] = [];
    for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) cells.push({ pos: { x, y: 0, z }, java: BANDS[Math.floor((z * 3) / D)]![(x * 7 + z * 3) % 10]! });
    // the hanging cobblestone (under the bar 9 up) and the dirt on the second bar (its top 10 up)
    const ROW = { x0: 16, x1: 31, hang: D + 3, top: D + 8 };
    const bars: JavaCell[] = [];
    for (let x = ROW.x0; x <= ROW.x1; x++) {
      cells.push({ pos: { x, y: 8, z: ROW.hang }, java: 'cobblestone' }, { pos: { x, y: 10, z: ROW.top }, java: 'dirt' });
      bars.push({ pos: { x, y: 9, z: ROW.hang }, java: 'stone' }, { pos: { x, y: 9, z: ROW.top }, java: 'stone' });
    }
    await teleport(b, mid);
    // (a floor of stone under the site and 3 blocks round it: grass beside the art's dirt turns it to grass over the
    // build's minutes, which the compare would count; after freshSite, whose clearing lays grass up to the site)
    await truthLoaded(b.truth, 'fill', [site.x - 3, F - 1, site.z - 3, site.x + W + 2, F - 1, site.z + ROW.top + 3, 'stone']);
    await truthLoaded(b.truth, 'fill', [site.x + ROW.x0, site.y + 9, site.z + ROW.hang, site.x + ROW.x1, site.y + 9, site.z + ROW.hang, 'stone']);
    await truthLoaded(b.truth, 'fill', [site.x + ROW.x0, site.y + 9, site.z + ROW.top, site.x + ROW.x1, site.y + 9, site.z + ROW.top, 'stone']);
    await teleport(b, centre(L.home));
    const size = { x: W, y: 11, z: ROW.top + 1 };
    writeFileSync(join(builds, 'kindsart.schem'), writeSchem(size, cells, 3));
    const kinds = new Map<string, number>();
    for (const x of cells) kinds.set(x.java, (kinds.get(x.java) ?? 0) + 1);
    for (const [i, [k, n0]] of [...kinds].entries()) {
      const at = i % 2 === 0 ? L.chest : chest2;
      const n = k === 'dirt' ? n0 - 64 : n0;
      if (n >= 64) await truthLoaded(b.truth, 'chestput', [at.x, at.y, at.z, k, 64, Math.floor(n / 64)]);
      if (n % 64) await truthLoaded(b.truth, 'chestput', [at.x, at.y, at.z, k, n % 64, 1]);
    }
    // (the stone pickaxe digs the scaffold: without one a round would go to make one)
    const tools = ['wooden_hoe', 'stone_hoe', 'iron_hoe', 'golden_hoe', 'diamond_hoe', 'wooden_shovel', 'stone_shovel', 'iron_shovel', 'golden_shovel', 'diamond_shovel', 'shears', 'fishing_rod', 'stone_pickaxe'];
    for (const t of tools) await b.truth.ok('give', [b.name, t, 1]);
    await b.truth.ok('give', [b.name, 'cobblestone', 64 * 3]);
    await b.truth.ok('give', [b.name, 'dirt', 64]);
    await until(() => (free(b) === 36 - 13 - 4 ? true : undefined), 10_000, `${36 - 13 - 4} free slots`);
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`nextkinds${tag}: kinds ${JSON.stringify(Object.fromEntries(kinds))} (dirt 64 fewer at home); kit ${free(b)} free | ${slotsLine(b)}`);
    const restore = before ? asBefore(b, only) : undefined;
    const label = `file kindsart at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const fetchFrom = b.build.fetched.length;
    const t0 = Date.now();
    try {
      await b.command(`!build file kindsart ${site.x} ${site.y} ${site.z} fetch`);
      // the end: the build's status idle again with this build as its last (an alert the job says on its way, such as a
      // round's or a short kind's, is no end), or a fetch that stopped before it began
      let busy = false;
      const end = await until(() => {
        const st = b.build.status();
        if (!st.startsWith('build: idle')) busy = true;
        else if (busy && st.includes(label)) return b.said.slice(from).filter((x) => x.startsWith(`build ${label}: `) && /: (done, |stopped at |nothing fetched)/.test(x)).at(-1) ?? st;
        return b.said.slice(from).find((x) => /^build: (nothing fetched|fetch for .* stopped)/.test(x));
      }, 2_700_000, 'the end line', 1000);
      say(`nextkinds${tag}: the end after ${((Date.now() - t0) / 1000).toFixed(0)} s: ${end}; said on the way: ${b.said.slice(from).filter((x) => x.startsWith(`build ${label}: `) && x !== end).join(' || ') || 'none'}`);
      await idle(b, 'the build over');
      const s = (Date.now() - t0) / 1000;
      await teleport(b, mid);
      const cmp = await compare(b, size, [...cells, ...bars], site, 4);
      const logs = b.logs.slice(logFrom);
      const asks = logs.filter((l) => /build: fetch round \d+ for .* free slots/.test(l) && !l.includes(' done in '));
      const rounds = logs.filter((l) => /build: fetch round \d+ for .* done in \d+ commands/.test(l));
      const after = rounds.map((l) => Number(/; (\d+) free slots after it/.exec(l)?.[1] ?? NaN));
      const stops = b.said.slice(from).filter((x) => /inventory is full|stopped|cannot get/.test(x));
      const made = b.said.slice(from).filter((x) => x.includes('made room at home: put '));
      const scaffold = scaffoldPlaced(logs, site, cells);
      const pillars = logs.filter((l) => /place \(.*: ok after .*, (jump|rising), landed/.test(l)).map((l) => /\) (\S+) via /.exec(l)?.[1] ?? '?');
      const pillarKinds: Record<string, number> = {};
      for (const k of pillars) pillarKinds[k] = (pillarKinds[k] ?? 0) + 1;
      say(`nextkinds${tag}: ${end} (${s.toFixed(0)} s); ${rounds.length} rounds, free slots after each ${JSON.stringify(after)}; ${stops.length} stops; ${made.length} rooms made; scaffold placed ${JSON.stringify(scaffold)}, pillar jumps ${JSON.stringify(pillarKinds)}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first.slice(0, 5))}; ${free(b)} free at the end`);
      say(`nextkinds: asks ${asks.join(' || ')}`);
      say(`nextkinds: rounds ${rounds.join(' || ')}`);
      say(`nextkinds: stops and rooms ${[...stops, ...made].join(' || ')}; fetch steps ${b.build.fetched.slice(fetchFrom).join(' | ')}`);
      if (before) return;
      expect(stops).toEqual([]);
      expect(end).toMatch(/: done, /);
      expect(placedOf(end)).toBe(cells.length);
      expect(cmp.diffs).toBe(0);
      // every round leaves a slot for a take at least (before: rounds ended at 1 free slot)
      for (const n of after) expect(n).toBeGreaterThanOrEqual(2);
      // the art's dirt is no scaffold (before: the hanging row's columns climbed on it)
      expect(pillars.length).toBeGreaterThan(0);
      expect(scaffold.dirt ?? 0).toBe(0);
    } finally {
      restore?.();
      await b.command('!build stop').catch(() => undefined);
      await idle(b, 'the stop over').catch(() => undefined);
      await truthLoaded(b.truth, 'container', [chest2.x, chest2.y, chest2.z, 'clear']).catch(() => undefined);
      await truthLoaded(b.truth, 'set', [chest2.x, chest2.y, chest2.z, 'air']).catch(() => undefined);
      await b.truth.ok('clear', [b.name]).catch(() => undefined);
      await clearSite().catch(() => undefined);
    }
  }, 3_300_000);

  // Track B29: with the live art stopped, the idle room chore threw 473 of the cobblestone the art places (`dropped 473
  // cobblestone (dropStone 64)`). Here a floor of cobblestone and dirt stopped after a few cells with 9 stacks of
  // cobblestone and 5 of dirt carried and tools to 2 free slots (under the chore's floor of 4): the chore throws none of
  // the build's while it can still go on.
  it.skipIf(!want('stopchore'))('stopchore: a stopped build with its blocks carried: the room chore throws none of them', async () => {
    const b = bot!;
    const before = process.env.B29_BEFORE === '1';
    await freshSite(b);
    const cells: JavaCell[] = [];
    for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) cells.push({ pos: { x, y: 0, z }, java: (x + z) % 2 ? 'cobblestone' : 'dirt' });
    writeFileSync(join(builds, 'stopfloor.schem'), writeSchem({ x: 6, y: 1, z: 6 }, cells, 3));
    const tools = ['wooden_hoe', 'stone_hoe', 'iron_hoe', 'golden_hoe', 'diamond_hoe', 'wooden_shovel', 'stone_shovel', 'iron_shovel', 'golden_shovel', 'diamond_shovel', 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'golden_pickaxe', 'diamond_pickaxe', 'wooden_axe', 'stone_axe', 'iron_axe', 'golden_axe', 'shears'];
    for (const t of tools) await b.truth.ok('give', [b.name, t, 1]);
    await b.truth.ok('give', [b.name, 'cobblestone', 64 * 9]);
    await b.truth.ok('give', [b.name, 'dirt', 64 * 5]);
    await until(() => (free(b) === 2 ? true : undefined), 10_000, '2 free slots');
    const room = homeControlOf(b.task)!.room!;
    const restore = before ? asBefore(b) : undefined;
    const dropStone0 = b.settings.get('dropStone');
    b.settings.set('dropStone', 64);
    const site = { x: L.home.x + 3, y: F, z: L.home.z + 4 };
    const label = `file stopfloor at ${site.x} ${site.y} ${site.z}`;
    let from = b.said.length;
    try {
      await b.command(`!build file stopfloor ${site.x} ${site.y} ${site.z}`);
      await until(() => ((!b.build.status().startsWith('build: idle') && placedOf(b.build.status()) >= 4) || ended(b, label, from) ? true : undefined), 300_000, '4 placed', 250);
      expect(ended(b, label, from)).toBeUndefined();
      from = b.said.length;
      await b.command('!build stop');
      await b.reply((x) => x.startsWith('stopped build ') || x.startsWith('build: '), from, 60_000);
      await idle(b, 'the stop over');
      const inv = b.built.mobility!.world.inventory;
      const c0 = inv.count('cobblestone');
      const d0 = inv.count('dirt');
      const logFrom = b.logs.length;
      const passes0 = room.stats.passes;
      const plan = room.plan();
      say(`stopchore${before ? ' (before)' : ''}: stopped (${b.build.status()}), ${free(b)} free, ${c0} cobblestone, ${d0} dirt; the chore's plan: ${plan.steps.map((x) => `${x.kind} ${'name' in x ? x.name : ''} ${'count' in x ? x.count : ''}`).join(', ') || 'none'}${plan.short?.length ? ` (short: ${plan.short.join('; ')})` : ''}`);
      // the chore's settle (3 s, nothing else in control and the inventory unchanged) and a pass, if it plans one
      await sleep(20_000);
      const thrown = b.logs.slice(logFrom).filter((l) => l.includes('(dropStone') || l.includes('inventory: threw'));
      say(`stopchore${before ? ' (before)' : ''}: after 20 s: ${inv.count('cobblestone')} cobblestone, ${inv.count('dirt')} dirt, ${free(b)} free; ${room.stats.passes - passes0} passes; ${thrown.join(' || ') || 'nothing thrown'}`);
      if (before) return;
      expect(plan.steps.filter((x) => x.kind === 'stone')).toEqual([]);
      expect(thrown).toEqual([]);
      expect(inv.count('cobblestone')).toBe(c0);
      expect(inv.count('dirt')).toBe(d0);
    } finally {
      restore?.();
      b.settings.set('dropStone', dropStone0);
      await b.truth.ok('clear', [b.name]).catch(() => undefined);
      await b.truth.ok('kill', ['@e[type=item]']).catch(() => undefined);
    }
  }, 600_000);
  // Track K9: on a Realm map art every fetch trip (about 210 to 280 blocks each way) was walked: the elytra (Mending, 51
  // uses) did not cover one, while membranes, levels and an anvil were at home. The upkeep decision at the fetch round,
  // after the take and before the trip back, renews it when the trips the build still expects save more than it costs.
  it.skipIf(!want('elytra'))('elytra: a worn Mending elytra, membranes and an anvil at home, a strip 200 blocks out: the first fetch round renews it, the trips after it fly', async () => {
    const b = bot!;
    const before = process.env.K9_BEFORE === '1';
    const OUT = 200;
    const LEN = 192;
    const site = { x: L.home.x + OUT, y: F, z: L.home.z + 4 };
    // the strip lies beyond the chunks loaded round home: the body stands by each stretch while it is cleared
    const clearStrip = async (): Promise<void> => {
      for (let x = 0; x < LEN + 28; x += 28) {
        await teleport(b, centre({ x: site.x + x, y: F, z: site.z }));
        await clearArea(b.truth, { x: site.x + x, z: site.z }, 14, 6);
      }
      await teleport(b, centre(L.home));
    };
    await clearStrip();
    await freshSite(b);
    const anvil = { x: L.home.x - 3, y: F, z: L.home.z - 2 };
    await truthLoaded(b.truth, 'set', [anvil.x, anvil.y, anvil.z, 'anvil']);
    const cells: JavaCell[] = [];
    for (let x = 0; x < LEN; x++) for (const z of [0, 1]) cells.push({ pos: { x, y: 0, z }, java: 'gray_terracotta' });
    const size = { x: LEN, y: 1, z: 2 };
    writeFileSync(join(builds, 'k9strip.schem'), writeSchem(size, cells, 3));
    for (let left = cells.length + 16; left > 0; left -= 64) await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'gray_terracotta', Math.min(64, left), 1]);
    await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'phantom_membrane', 8, 1]);
    // the kit: 256 loose rockets and no fireworks box (the live shape), an iron chestplate worn, the elytra (Mending,
    // Unbreaking III) at 51 uses, three Mending netherite pickaxes set aside (0, 10 and 150 uses), 30 levels, tools: 2
    // free slots
    const inv = b.built.mobility!.world.inventory;
    for (const slot of [0, 9, 10, 11]) await b.truth.ok('setslot', [b.name, slot, 'firework_rocket', 64]);
    await b.truth.ok('equip', [b.name, 'Chest', 'iron_chestplate', 1]);
    await b.truth.ok('setslot', [b.name, 2, 'elytra', 1, 432 - 51]);
    const ASIDE = [0, 10, 150];
    for (const [k, left] of ASIDE.entries()) await b.truth.ok('setslot', [b.name, 3 + k, 'netherite_pickaxe', 1, 2031 - left]);
    await until(() => (inv.slots[2]?.name === 'elytra' && inv.slots[5]?.name === 'netherite_pickaxe' ? true : undefined), 5000, 'the elytra and the pickaxes');
    const enchant = async (slot: number, list: readonly (readonly [string, number])[]): Promise<void> => {
      for (const [ench, lvl] of list) {
        const n = (inv.slots[slot]?.enchants ?? []).length;
        b.task.pve!.hotbar.select(slot);
        await b.built.mobility!.loop.waitTicks(4);
        await buildCmd('enchant', b.name, ench, String(lvl));
        await until(() => ((inv.slots[slot]?.enchants ?? []).length > n ? true : undefined), 5000, `${ench} on slot ${slot}`);
      }
    };
    await enchant(2, [
      ['mending', 1],
      ['unbreaking', 3],
    ]);
    for (const k of ASIDE.keys()) await enchant(3 + k, [['mending', 1]]);
    b.task.pve!.hotbar.select(8);
    await buildCmd('xp', '-30000L', b.name);
    await sleep(300);
    await buildCmd('xp', '30L', b.name);
    for (const t of [...TOOLS.filter((x) => !['wooden_sword', 'stone_sword', 'golden_sword', 'wooden_hoe', 'golden_hoe', 'wooden_shovel'].includes(x)), 'netherite_sword', 'netherite_axe']) await b.truth.ok('give', [b.name, t, 1]);
    await until(() => (free(b) === 2 ? true : undefined), 10_000, '2 free slots');
    const left = (): number | undefined => elytraControlOf(b.task)?.d.source.state().current?.left;
    await until(() => (left() === 51 && b.built.mobility!.world.self.level === 30 ? true : undefined), 5000, 'the elytra at 51, level 30');
    await teleport(b, centre(L.home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    say(`elytra${before ? ' (before)' : ''}: kit ${free(b)} free | ${slotsLine(b)}`);
    const fly0 = b.settings.get('autoFly');
    const flyMin0 = b.settings.get('flyMin');
    const repair0 = b.settings.get('autoRepair');
    b.settings.set('flyMin', 20);
    b.settings.set('autoFly', true);
    b.settings.set('autoRepair', false);
    const label = `file k9strip at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const uses: string[] = [];
    let polling = true;
    let last = left();
    const t0 = Date.now();
    void (async () => {
      while (polling) {
        const u = left();
        if (u !== last) uses.push(`${((Date.now() - t0) / 1000).toFixed(0)} s ${last} -> ${u}`);
        last = u;
        await sleep(250);
      }
    })();
    try {
      await b.command(`!build file k9strip ${site.x} ${site.y} ${site.z} fetch`);
      if (!before) {
        await until(() => (b.processes.userProcesses().length > 0 ? true : undefined), 120_000, 'the build holds the body', 50);
        b.settings.set('autoRepair', true);
      }
      const end = await until(() => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !/: (fetching|fetch round \d+: made room)/.test(x)) || /^build: (nothing fetched|fetch for .* stopped)/.test(x)), 1_500_000, 'the end line', 1000);
      await idle(b, 'the build over');
      const s = (Date.now() - t0) / 1000;
      const logs = b.logs.slice(logFrom);
      const rounds = logs.filter((l) => /build: fetch round \d+ for .* done in \d+ commands/.test(l));
      const upkeep = logs.filter((l) => l.includes(': upkeep: '));
      const renewed = b.said.slice(from).filter((l) => l.startsWith('upkeep: renewed the elytra'));
      // the build's trips home and back, flown or walked (build: trip ...: N blocks: flew in S s / walked (...) in S s)
      const tripLines = logs.filter((l) => /build: trip (home for|back to the build)/.test(l));
      const flights = tripLines.filter((l) => /: flew in \d+ s/.test(l)).length;
      const walks = tripLines.filter((l) => /: walked( \(.*\))? in \d+ s/.test(l)).length;
      const refused = logs.filter((l) => l.includes(': not flying')).length;
      const parkedLine = b.said.slice(from).filter((l) => l.startsWith('upkeep: put '));
      // the free slots each round starts with (before its take) and the Mending pickaxes still carried
      const roundFree = logs.flatMap((l) => /build: fetch round (\d+) for .*; (\d+) free slots$/.exec(l)?.slice(1, 3).join(': ') ?? []);
      const aside = inv.slots.slice(0, 36).filter((x) => x?.name === 'netherite_pickaxe' && (x.enchants ?? []).some((e) => e.id === 26)).length;
      const rockets = inv.slots.slice(0, 36).reduce((n, x) => n + (x?.name === 'firework_rocket' ? x.count : 0), 0);
      say(`elytra${before ? ' (before)' : ''}: ${end} (${s.toFixed(0)} s); ${rounds.length} rounds; free slots at each round's start ${roundFree.join(', ') || '-'}; set-aside pickaxes carried at the end ${aside}; rockets carried at the end ${rockets}; elytra uses ${uses.join(', ') || 'unchanged'} (now ${left()}); refused for its uses ${refused}; trips flown ${flights}, walked ${walks}; level ${b.built.mobility!.world.self.level}`);
      say(`elytra: said ${[...renewed, ...parkedLine].join(' || ') || '-'}`);
      for (const l of upkeep) say(`elytra: ${l}`);
      for (const l of logs.filter((x) => x.includes('build: trip back to the build: ') || x.includes('trip home for'))) say(`elytra: trip ${l}`);
      // the strip against the world, a stretch at a time with the body by it (its chunks are not loaded from home)
      const cmp = { diffs: 0, compared: 0 };
      for (let x0 = 0; x0 < LEN; x0 += 48) {
        const n = Math.min(48, LEN - x0);
        await teleport(b, centre({ x: site.x + x0 + n / 2, y: F, z: site.z - 3 }));
        const part = cells.filter((c0) => c0.pos.x >= x0 && c0.pos.x < x0 + n).map((c0) => ({ ...c0, pos: { ...c0.pos, x: c0.pos.x - x0 } }));
        const r = await compare(b, { x: n, y: 1, z: 2 }, part, { x: site.x + x0, y: site.y, z: site.z });
        cmp.diffs += r.diffs;
        cmp.compared += r.compared;
      }
      say(`elytra${before ? ' (before)' : ''}: blocksdiff ${cmp.diffs} of ${cmp.compared}`);
      expect(end).toMatch(/: done, /);
      expect(cmp.diffs).toBe(0);
      // Track B30: the end line's count is the build's (K9's first run said `384 / 336 placed`: a section's plan skips
      // were in no total)
      const [, placed, total] = /: done, (\d+) \/ (\d+) placed/.exec(end) ?? [];
      expect(placed).toBe(total);
      if (before) {
        expect(renewed).toEqual([]);
        expect(parkedLine).toEqual([]);
        expect(left()).toBe(51);
        expect(aside).toBe(3); // the rockets are only reported: a take's room rule may store the stacks over fireworksKeep
        expect(flights).toBe(0);
        return;
      }
      expect(renewed).toHaveLength(1);
      expect(renewed[0]).toMatch(/^upkeep: renewed the elytra with 4 phantom membranes \(4 levels\): the \d+ trips left on this build fly in about \d+ (s|min) less than walking$/);
      expect(uses.some((u) => u.endsWith('-> 432'))).toBe(true); // renewed, then worn by the flights after it
      expect(left()!).toBeGreaterThan(51);
      expect(flights).toBeGreaterThan(0);
      expect(parkedLine).toHaveLength(1);
      // the rockets beyond fireworksKeep go with the pieces, unless the take's room rule stored them first (loot now)
      expect(parkedLine[0]).toMatch(/^upkeep: put 3 netherite pickaxes set aside for mending \(nothing mends them here; the mend chore takes them back\)( and \d+ rockets over the 64 kept \(no fireworks box\))? into the home chests: \d more slots, about [\d.]+ fewer fetch rounds, about \d+ (s|min) less$/);
      expect(aside).toBe(0);
      expect(rockets).toBeGreaterThan(0);
      expect(rockets).toBeLessThanOrEqual(64);
    } finally {
      polling = false;
      b.settings.set('autoFly', fly0);
      b.settings.set('flyMin', flyMin0);
      b.settings.set('autoRepair', repair0);
      await b.command('!build stop').catch(() => undefined);
      await idle(b, 'the stop over').catch(() => undefined);
      await truthLoaded(b.truth, 'set', [anvil.x, anvil.y, anvil.z, 'air']).catch(() => undefined);
      await clearStrip().catch(() => undefined);
    }
  }, 1_800_000);
});
