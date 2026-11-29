// e2e (tag @bds), Track B16 (docs/build.md "A start that loses the connection", docs/home.md "Boxes a chore left out",
// decision 0145). On the Realm a fresh hands-off rebuild of a house was set up at home: the bill loose in home chests,
// the build's empty boxes in another chest, the bot carrying its kit, banners and buckets. A start straddled a network
// drop and then counted most of the house as `cannot get`; the idle home chore then boxed the build's items into one of
// its own boxes and left that box standing when a `!build` interrupted it; the next start ignored a fresh chest record
// 33 path blocks from where the chore had left the bot. On a flat, peaceful server with the truth pack (bds-build).
//   kick    a fetch build whose start reads the home chests again; the bot is kicked during that scan and rejoins:
//           the build starts (or ends with a line that says the connection was lost), never `cannot get` of what home holds
//   refused a fetch build refused for one missing kind (`nothing fetched`), then the idle home chore with autoUnload on:
//           no box of the build's kind used, no build item boxed, the banners and buckets still carried
//   boxing  a home chore boxing chest stacks into a spare it placed, interrupted by a `!build`: the box is picked up again
//   row     home chests in a row longer than homeChestWalk path blocks from where the bot stands: the bill counts them all
//   BUILD_START=1        run it (with BDS_E2E=1)
//   BUILD_START_ONLY     a regular expression of the cases to run (kick|refused|boxing|row)
//   BUILD_START_OUT      a file the summary lines are appended to
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1, BUILD_LOG_FILE.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeCounts } from '../../src/chat/commands-build.ts';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { writeSchem, type JavaCell } from '../../src/skills/build/formats/schem.ts';
import { isShulkerBox, shulkerContents } from '../../src/skills/container/chest.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_START === '1';
const ONLY = process.env.BUILD_START_ONLY ? new RegExp(process.env.BUILD_START_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_START_OUT;
/** Kinds no recipe and no `!get` makes: a bill without them in the home chests says `cannot get`. */
const KINDS = ['smooth_quartz', 'azalea_leaves', 'sea_lantern'];
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });

describe.skipIf(!RUN)('@bds build: a start and the home chores never undo each other (Track B16)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const c = area;
  const home = { x: c.x, y: F, z: c.z };
  const say = (l: string): void => {
    notes.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const slotsLine = (b: BuildBot): string => {
    const inv = b.built.mobility!.world.inventory;
    return inv.slots
      .slice(0, 36)
      .map((s, i) => (s ? `${i}:${s.name}${s.metadata ? `/${s.metadata}` : ''}x${s.count}` : undefined))
      .filter(Boolean)
      .join(' ');
  };
  const boxes = (b: BuildBot): { slot: number; name: string; contents: Record<string, number> }[] => {
    const inv = b.built.mobility!.world.inventory;
    return inv.slots.slice(0, 36).flatMap((s, i) => (s && isShulkerBox(s.name) ? [{ slot: i, name: s.name, contents: shulkerContents(inv.rawItem(0, i)) }] : []));
  };
  const ended = (b: BuildBot, label: string, from: number): string | undefined => b.said.slice(from).find((x) => (x.startsWith(`build ${label}:`) && !x.includes(': fetching')) || /^build: (nothing fetched|fetch for .* stopped|the connection)/.test(x));
  const idle = (b: BuildBot, what: string): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, what, 500);
  /** What the bill reads at each call (the measure behind a bill after a reconnect). */
  const billSeen: string[] = [];
  const watchBill = (b: BuildBot): void => {
    const ctl = b.build as unknown as { billFor: (...a: unknown[]) => { cannot: { item: string; n: number }[] } };
    const orig = ctl.billFor.bind(ctl);
    const mob = b.built.mobility!;
    ctl.billFor = (...a: unknown[]) => {
      const bill = orig(...a);
      const inv = mob.world.inventory;
      const recs = homeControlOf(b.task)?.logistics.records() ?? [];
      const loaded = mob.world.isLoaded(home.x >> 4, home.z >> 4);
      billSeen.push(
        `${new Date().toISOString()} bill: conn ${b.conn.state}, inventory generation ${inv.contentGeneration}, ${inv.slots.slice(0, 36).filter((s) => s && s.count > 0).length} stacks (banner ${inv.count('banner')}), records ${recs.length} (${recs.filter((r) => r.readAt > 0).length} read, ${recs.filter((r) => r.unreachable).length} unreachable: ${recs.filter((r) => r.unreachable).map((r) => r.unreachable).slice(0, 3).join('; ')}), home ${JSON.stringify(Object.fromEntries(homeCounts(b.task)))}, home chunk loaded ${loaded}, at ${JSON.stringify(mob.position())}; cannot ${bill.cannot.map((x) => `${x.n} ${x.item}`).join(', ') || 'none'}`,
      );
      return bill;
    };
  };

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Start', builds, { home }, { reconnect: true, values: { buildProgress: join(builds, 'progress.json') }, settings: { autoUnload: false, autoMend: false, autoFly: false } });
    await teleport(bot, centre(home));
    watchBill(bot);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearArea(bot.truth, home, 30, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    console.log(`[build-start e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  /** Single chests in a row west to east, `gap` apart, at `dz` from home; their cells. */
  async function chestRow(b: BuildBot, n: number, dz: number, gap: number, x0: number): Promise<Vec3[]> {
    const out: Vec3[] = [];
    for (let i = 0; i < n; i++) {
      const p = { x: home.x + x0 + gap * i, y: F, z: home.z + dz };
      await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
      await truthLoaded(b.truth, 'container', [p.x, p.y, p.z, 'clear']);
      out.push(p);
    }
    return out;
  }

  it.skipIf(!want('kick'))("kick: the bot kicked during the start's scan of the home chests, back: never `cannot get` of what home holds", async () => {
    const b = bot!;
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 16, 6);
    await b.truth.ok('clear', [b.name]);
    // 10 single chests in a row 4 north of home, 2 apart; the bill in the first 3, other blocks in the rest
    const chests = await chestRow(b, 10, -4, 2, -9);
    await teleport(b, centre(home));
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    // the bill put in after the bot read the chests: its records say empty (a start reads them again before a cannot)
    for (const [i, k] of KINDS.entries()) await truthLoaded(b.truth, 'chestput', [chests[i]!.x, F, chests[i]!.z, k, 32, 1]);
    for (let i = 3; i < 10; i++) await truthLoaded(b.truth, 'chestput', [chests[i]!.x, F, chests[i]!.z, 'dirt', 64, 3]);
    await buildCmd('give', b.name, 'banner', '2', '15');
    await until(() => (b.built.mobility!.world.inventory.count('banner') === 2 ? true : undefined), 10_000, '2 banners');
    const cells: JavaCell[] = [];
    for (const [z, java] of KINDS.entries()) for (let x = 0; x < 8; x++) cells.push({ pos: { x, y: 0, z }, java });
    cells.push({ pos: { x: 0, y: 1, z: 0 }, java: 'white_banner[rotation=0]' }, { pos: { x: 7, y: 1, z: 0 }, java: 'white_banner[rotation=0]' });
    writeFileSync(join(builds, 'kickrow.schem'), writeSchem({ x: 8, y: 2, z: 3 }, cells, 3));
    const site = { x: home.x - 4, y: F, z: home.z + 4 };
    const label = `file kickrow at ${site.x} ${site.y} ${site.z}`;
    const from = b.said.length;
    const logFrom = b.logs.length;
    const billFrom = billSeen.length;
    const spawns: string[] = [];
    const inv = b.built.mobility!.world.inventory;
    const stacks = (): number => inv.slots.slice(0, 36).filter((s) => s && s.count > 0).length;
    let spawnT = 0;
    let firstInv = '';
    const offInv = inv.onChange((w) => {
      if (spawnT && !firstInv && w === 0) firstInv = `first inventory change ${Date.now() - spawnT} ms after the spawn: generation ${inv.contentGeneration}, ${stacks()} stacks`;
    });
    const offClose = b.conn.onClose(() => spawns.push(`${new Date().toISOString()} close: generation ${inv.contentGeneration}, ${stacks()} stacks, active ${b.processes.active?.name ?? 'none'}`));
    // (the test server brings a returning player back at the world spawn with an empty inventory; the Realm keeps both:
    // put back at once as it was, the way the Realm sends them)
    const offSpawn = b.conn.onSpawn(() => {
      spawnT = Date.now();
      spawns.push(`${new Date().toISOString()} spawn at ${JSON.stringify(b.built.mobility!.position())}: generation ${inv.contentGeneration}, ${stacks()} stacks, active ${b.processes.active?.name ?? 'none'}`);
      void b.truth.tp(b.name, centre(home), 0, 0).catch(() => undefined);
      void buildCmd('give', b.name, 'banner', '2', '15').catch(() => undefined);
    });
    const t0 = Date.now();
    await b.command(`!build file kickrow ${site.x} ${site.y} ${site.z} fetch`);
    // the kick once the start's scan visits the chests (after its probes)
    await until(() => (b.logs.slice(logFrom).some((l) => /chests: probed|chests: (chest|barrel) at/.test(l)) ? true : undefined), 120_000, "the start's scan", 50);
    const kickAt = Date.now() - t0;
    await buildCmd('kick', b.name, 'e2e drop');
    await until(() => (spawns.length > 1 ? true : undefined), 60_000, 'the rejoin', 100);
    const back = b.built.mobility!.position();
    await sleep(500);
    await teleport(b, centre(home));
    const end = await until(() => ended(b, label, from) ?? b.said.slice(from).find((x) => x.startsWith('build: nothing fetched') || x.startsWith('building ')), 300_000, 'a start or an end line', 500);
    offSpawn();
    offClose();
    offInv();
    await idle(b, 'the build over').catch(() => undefined);
    const logs = b.logs.slice(logFrom).filter((l) => /build|chests|connection|session/.test(l)).slice(0, 80);
    say(`kick: kicked ${kickAt} ms after the command; back at ${JSON.stringify(back)}; ${spawns.join(' | ')}; ${firstInv}; first line after: ${end}`);
    say(`kick: bills ${billSeen.slice(billFrom).join(' || ')}`);
    say(`kick: replies ${b.said.slice(from).join(' || ')}`);
    say(`kick: logs ${logs.join(' || ')}`);
    say(`kick: carried ${slotsLine(b)}`);
    expect(b.said.slice(from).some((x) => x.includes('cannot get'))).toBe(false);
  }, 900_000);

  /** The shulker boxes standing as blocks within `r` of home (the bot's model of the loaded world). */
  const standing = (b: BuildBot, r = 16): string[] => {
    const w = b.built.mobility!.world;
    const out: string[] = [];
    for (let x = home.x - r; x <= home.x + r; x++) for (let z = home.z - r; z <= home.z + r; z++) for (let y = F - 1; y <= F + 4; y++) {
      const n = w.blockAt({ x, y, z })?.name ?? '';
      if (isShulkerBox(n)) out.push(`${n} at ${x - home.x} ${y - F} ${z - home.z}`);
    }
    return out;
  };
  const chestCounts = async (b: BuildBot, ps: readonly Vec3[]): Promise<Record<string, number>[]> => {
    const out: Record<string, number>[] = [];
    for (const p of ps) out.push((await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [p.x, p.y, p.z])).counts ?? {});
    return out;
  };
  const strip = (r: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/^minecraft:/, ''), v]));

  it.skipIf(!want('refused'))('refused: a fetch build refused for one missing kind, then the idle home chore: no box of its kind used, none of its items boxed, its banners and buckets carried', async () => {
    const b = bot!;
    b.settings.set('autoUnload', false);
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 16, 6);
    await b.truth.ok('clear', [b.name]);
    // chest 0: full of stone (26 stacks, 1 slot free); chest 1: the build's 2 empty red boxes; chest 2: empty
    const chests = await chestRow(b, 3, -4, 3, -3);
    await truthLoaded(b.truth, 'chestput', [chests[0]!.x, F, chests[0]!.z, 'stone', 64, 26]);
    await truthLoaded(b.truth, 'chestput', [chests[1]!.x, F, chests[1]!.z, 'red_shulker_box', 1, 2]);
    // carried: 12 stacks of stone (a build item), 2 empty white boxes and one holding stone, 2 white banners, 2 buckets
    for (let i = 0; i < 12; i++) await b.truth.ok('give', [b.name, 'stone', 64]);
    for (let i = 0; i < 2; i++) await b.truth.ok('give', [b.name, 'white_shulker_box', 1]);
    await buildCmd('give', b.name, 'banner', '2', '15');
    await b.truth.ok('give', [b.name, 'bucket', 2]);
    await sleep(1500);
    // the stone box: placed, filled and picked up by the test (a box item with contents)
    const bp = { x: home.x + 3, y: F, z: home.z + 3 };
    await truthLoaded(b.truth, 'set', [bp.x, bp.y, bp.z, 'white_shulker_box']);
    await truthLoaded(b.truth, 'chestput', [bp.x, bp.y, bp.z, 'stone', 64, 4]);
    await sleep(500);
    await buildCmd('setblock', String(bp.x), String(bp.y), String(bp.z), 'air', '[]', 'destroy');
    await teleport(b, centre({ x: bp.x - 1, y: F, z: bp.z }));
    for (let i = 0; i < 6 && boxes(b).length < 3; i++) {
      await b.built.mobility!.skills.collect(6, 200, { filter: (it) => isShulkerBox(it.name) });
      await sleep(500);
    }
    await teleport(b, centre(home));
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const before = { boxes: boxes(b).map((x) => `${x.name} ${JSON.stringify(x.contents)}`), banners: b.built.mobility!.world.inventory.count('banner'), buckets: b.built.mobility!.world.inventory.count('bucket'), chests: (await chestCounts(b, chests)).map(strip) };
    // the build: stone, a red box, a banner, water (its buckets), and sea lanterns nobody has
    const cells: JavaCell[] = [];
    for (let x = 0; x < 6; x++) cells.push({ pos: { x, y: 0, z: 0 }, java: 'stone' });
    cells.push({ pos: { x: 0, y: 0, z: 1 }, java: 'red_shulker_box[facing=up]' }, { pos: { x: 2, y: 0, z: 1 }, java: 'white_banner[rotation=0]' }, { pos: { x: 4, y: 0, z: 1 }, java: 'sea_lantern' }, { pos: { x: 5, y: 0, z: 1 }, java: 'sea_lantern' });
    cells.push({ pos: { x: 1, y: 0, z: 2 }, java: 'water[level=0]' }, { pos: { x: 0, y: 0, z: 2 }, java: 'stone' }, { pos: { x: 2, y: 0, z: 2 }, java: 'stone' }, { pos: { x: 1, y: 0, z: 3 }, java: 'stone' });
    writeFileSync(join(builds, 'refusedone.schem'), writeSchem({ x: 6, y: 1, z: 4 }, cells, 3));
    const site = { x: home.x - 3, y: F, z: home.z + 5 };
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command(`!build file refusedone ${site.x} ${site.y} ${site.z} fetch`);
    const r = await until(() => b.said.slice(from).find((x) => x.startsWith('build: nothing fetched') || x.startsWith('building ')), 120_000, 'the refusal', 500);
    expect(r).toMatch(/^build: nothing fetched: cannot get 2 sea_lantern/);
    await idle(b, 'the refusal over');
    const kinds = b.build.buildKinds();
    // the idle chore, autoUnload on (12 stacks of stone and more: over its trigger)
    b.settings.set('autoUnload', true);
    await until(() => (b.logs.slice(logFrom).some((l) => l.includes(' unload: ') && !l.includes('spare boxes')) ? true : undefined), 240_000, 'the idle unload', 1000).catch(() => undefined);
    await sleep(3000);
    await idle(b, 'the chore over').catch(() => undefined);
    b.settings.set('autoUnload', false);
    const after = { boxes: boxes(b).map((x) => `${x.name} ${JSON.stringify(x.contents)}`), banners: b.built.mobility!.world.inventory.count('banner'), buckets: b.built.mobility!.world.inventory.count('bucket'), chests: (await chestCounts(b, chests)).map(strip) };
    const unloads = b.logs.slice(logFrom).filter((l) => / unload|chests: |boxing|box step/.test(l)).slice(0, 30);
    say(`refused: ${r}; kinds kept ${JSON.stringify(kinds)}`);
    say(`refused: before ${JSON.stringify(before)}`);
    say(`refused: after ${JSON.stringify(after)}; standing ${JSON.stringify(standing(b))}`);
    say(`refused: logs ${unloads.join(' || ')}`);
    expect(kinds.loose).toEqual(expect.arrayContaining(['banner', 'bucket']));
    expect(after.boxes.sort()).toEqual(before.boxes.sort()); // the 3 white boxes carried as they were (none filled, none stored)
    expect(after.banners).toBe(before.banners);
    expect(after.buckets).toBe(before.buckets);
    expect(after.chests[1]!.red_shulker_box).toBe(2); // the build's red boxes stay where they are, empty
    expect(after.chests.some((c) => (c.white_shulker_box ?? 0) > 0)).toBe(false);
    expect(standing(b)).toEqual([]);
  }, 900_000);

  it.skipIf(!want('boxing'))('boxing: a home chore boxing chest stacks into a spare it placed, interrupted by `!build`: the box is picked up again, none left in the world', async () => {
    const b = bot!;
    b.settings.set('autoUnload', false);
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 16, 6);
    await b.truth.ok('clear', [b.name]);
    // chest 0: full of cobblestone; chest 1: one empty white box (the spare); chest 2: empty
    const chests = await chestRow(b, 3, -4, 3, -3);
    await truthLoaded(b.truth, 'chestput', [chests[0]!.x, F, chests[0]!.z, 'cobblestone', 64, 27]);
    await truthLoaded(b.truth, 'chestput', [chests[1]!.x, F, chests[1]!.z, 'white_shulker_box', 1, 1]);
    for (let i = 0; i < 12; i++) await b.truth.ok('give', [b.name, 'cobblestone', 64]);
    await b.truth.ok('give', [b.name, 'dirt', 16]);
    await sleep(1500);
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const total = async (): Promise<number> => (await chestCounts(b, chests)).reduce((a, c) => a + (strip(c).white_shulker_box ?? 0), 0) + boxes(b).length + standing(b).length;
    const boxesBefore = await total();
    const logFrom = b.logs.length;
    b.settings.set('autoUnload', true);
    // the moment the chore sets its spare down at the chests
    await until(() => (b.logs.slice(logFrom).some((l) => /place .* white_shulker_box .*: ok/.test(l)) ? true : undefined), 240_000, 'the chore placing its box', 50);
    const placedSeen = standing(b);
    const from = b.said.length;
    await b.command(`!build wall ${home.x + 2} ${F} ${home.z + 6} ${home.x + 3} ${home.z + 6} 1 dirt`);
    b.settings.set('autoUnload', false);
    await until(() => b.said.slice(from).find((x) => /^build .*: done|^build: /.test(x)), 120_000, 'the wall', 500).catch(() => undefined);
    await idle(b, 'all over');
    // (the interrupted step breaks its box and picks it up: 2 to 5 s after the interruption, measured)
    const t0 = Date.now();
    await until(() => (standing(b).length === 0 ? true : undefined), 30_000, 'the box picked up', 250).catch(() => undefined);
    say(`boxing: the box gone ${Date.now() - t0} ms after the build was over`);
    await sleep(3000);
    const left = standing(b);
    const boxesAfter = await total();
    say(`boxing: standing when the build came ${JSON.stringify(placedSeen)}; after ${JSON.stringify(left)}; boxes ${boxesBefore} before, ${boxesAfter} after (chests, carried, standing); replies ${b.said.slice(from).join(' || ')}`);
    say(`boxing: logs ${b.logs.slice(logFrom).filter((l) => /white_shulker_box|box|interrupt|recover|build/.test(l)).slice(0, 40).join(' || ')}`);
    expect(left).toEqual([]);
    expect(boxesAfter).toBe(boxesBefore);
  }, 900_000);

  it.skipIf(!want('row'))('row: home chests in a row longer than homeChestWalk path blocks from where the bot stands: the bill counts them all', async () => {
    const b = bot!;
    b.settings.set('autoUnload', false);
    b.settings.set('homeChestWalk', 32);
    b.settings.set('homeChestRadius', 30);
    await teleport(b, centre(home));
    await clearArea(b.truth, home, 30, 6);
    await b.truth.ok('clear', [b.name]);
    // 8 chests from 0 to 28 east of home, 4 north; the bill's kinds in the last 3 (25 to 28 path blocks from home)
    const chests = await chestRow(b, 8, -4, 4, 0);
    for (const [i, k] of KINDS.entries()) await truthLoaded(b.truth, 'chestput', [chests[5 + i]!.x, F, chests[5 + i]!.z, k, 16, 1]);
    for (let i = 0; i < 5; i++) await truthLoaded(b.truth, 'chestput', [chests[i]!.x, F, chests[i]!.z, 'dirt', 64, 2]);
    // the bot 7 west of home (within the home's reach), its scan from there
    await teleport(b, centre({ x: home.x - 7, y: F, z: home.z }));
    await sleep(1500);
    const scan = await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    const cells: JavaCell[] = [];
    for (const [x, java] of KINDS.entries()) cells.push({ pos: { x, y: 0, z: 0 }, java }, { pos: { x, y: 0, z: 1 }, java });
    writeFileSync(join(builds, 'rowfar.schem'), writeSchem({ x: 3, y: 1, z: 2 }, cells, 3));
    const site = { x: home.x - 4, y: F, z: home.z + 4 };
    const from = b.said.length;
    await b.command(`!build file rowfar ${site.x} ${site.y} ${site.z} fetch`);
    const r = await until(() => b.said.slice(from).find((x) => x.startsWith('build: nothing fetched') || /^build .*: fetching first/.test(x) || x.startsWith('building ')), 120_000, 'the start', 500);
    const end = await until(() => b.said.slice(from).find((x) => /^build file rowfar .*: (done|stopped)|^build: (nothing|fetch for)/.test(x)), 600_000, 'the end', 1000).catch(() => 'no end line');
    await idle(b, 'the build over').catch(() => undefined);
    say(`row: scan ${scan.read.length} read, ${scan.unreachable?.length ?? 0} unreachable (${(scan.unreachable ?? []).map((u) => `${u.p.x - home.x} ${u.reason}`).join(', ')}); first ${r}; end ${end}`);
    say(`row: replies ${b.said.slice(from).join(' || ')}`);
    b.settings.set('homeChestWalk', 64);
    b.settings.set('homeChestRadius', 16);
    expect(scan.unreachable ?? []).toEqual([]);
    expect(b.said.slice(from).some((x) => x.includes('cannot get'))).toBe(false);
    expect(end).toMatch(/: done/);
  }, 900_000);
});
