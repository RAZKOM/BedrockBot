// e2e (tag @bds), Track RF26: the `!light` faults of Realm check 27 on BDS (light-env.ts: bds-light unless LIGHT_BDS_*
// say otherwise; the cases need no truth:light, any flat server with the truth pack does). One bot, its chunk radius 6
// (columns 8 chunks off are dropped), in survival unless said.
//   tower      a stone tower 9 x 9, 24 high: a dark room at its foot (a doorway) and a sealed dark room on its top. The
//              top's torch is out of reach on foot: skipped at once, no block of the tower dug, the end line says so
//              with `instant` (RC27: 40 to 80 s a tower spot, 24 cells of the castle dug)
//   unloaded   a dark room previewed, the bot teleported 250 blocks off (its columns dropped), then `!light yes`: it
//              walks back and places the torches (RC27: every torch "taken", `done` with none placed)
//   path       a glass room floored with grass_path but for 4 stone cells: no click refused, the torches on stone (RC27:
//              7 clicks refused on grass_path, the same cells chosen again)
//   undo       10 `!fill`s saved for !undo, then an instant `!light`: no save pushed out, `!undo yes` takes the torches
//              away (RC27: the instant job pushed a build's save out)
//   craft      4 coal and 4 sticks carried, 64 torches in the home chest 60 blocks off: the torches are crafted, the chest
//              not touched (RC27: a 230-block walk home for 13 torches)
// Every end line is the job's own once: `light: done: <area>: ...` (RC27: `light: done: light: ...`).
// Run: BDS_E2E=1 [LIGHT_BDS_PORT=19200 LIGHT_BDS_CONTAINER=bds-build] pnpm --filter bot exec vitest run --project e2e light-rf26 --silent=false
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { lightProcessOf } from '../../src/chat/commands-light.ts';
import { LightTruth, lightCmds } from './light-truth.ts';
import { E2E, FEET_Y, clearArea, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
interface Box { min: Vec3; max: Vec3 }
const words = (b: Box): string => `${b.min.x} ${b.min.y} ${b.min.z} ${b.max.x} ${b.max.y} ${b.max.z}`;
const label = (b: Box): string => `${b.min.x} ${b.min.y} ${b.min.z} to ${b.max.x} ${b.max.y} ${b.max.z}`;
const OWN_END = /^light: (done|partly done|failed): /;

describe.skipIf(!E2E)('@bds light: Realm check 27 faults (Track RF26)', () => {
  let bot: BuildBot;
  let lt: LightTruth;
  const area = privateArea();
  const A = { x: area.x + 44000, z: area.z };
  const home = v(A.x - 60, FEET_Y, A.z + 80);
  const chest = v(home.x - 2, FEET_Y, home.z + 2);
  const notes: string[] = [];
  const say = (l: string): void => {
    notes.push(l);
    console.log(`[rf26] ${l}`);
  };

  /** A stone shell round `inside`, its inside air. */
  async function shell(inside: Box, block = 'stone'): Promise<void> {
    await lt.fill(v(inside.min.x - 1, inside.min.y - 1, inside.min.z - 1), v(inside.max.x + 1, inside.max.y + 1, inside.max.z + 1), block);
    await lt.fill(inside.min, inside.max, 'air');
  }

  /** The end line of a `!light` (its own, said once), after `from`. */
  async function endOf(from: number, timeoutMs: number): Promise<string> {
    const line = await bot.reply((s) => /^light: .*(placed|no torch placed|done:|failed)/.test(s) && !/^light: (running|placing)/.test(s), from, timeoutMs);
    await until(() => (lightProcessOf(bot.task) ? undefined : true), 20_000, 'the light job over');
    await sleep(5000); // the job-end check settles (3 s): a second copy would come now
    const copies = bot.said.slice(from).filter((s) => s.includes(line.replace(/^light: (done|partly done|failed): /, '')));
    expect(copies.length).toBe(1);
    return line;
  }

  /** Torches in a box (truth:blockstates). */
  async function torchesIn(b: Box): Promise<number> {
    const s = await lt.states(b.min, b.max);
    return s.runs.filter(([i]) => s.palette[i]!.typeId === 'minecraft:torch').reduce((n, [, len]) => n + len, 0);
  }

  beforeAll(async () => {
    bot = await startBuildBot('lr', '', { home }, { at: v(A.x + 0.5, FEET_Y + 4, A.z - 9.5), viewDistance: 6, settings: { autoUnload: false, autoMend: false, autoFly: false, autoRepair: false, buildResume: false, allowBreak: true, allowPlace: true, digWay: true } });
    lt = new LightTruth(bot.truth);
    await lightCmds(['gamerule', 'dodaylightcycle', 'false'], ['gamerule', 'domobspawning', 'false'], ['gamerule', 'randomtickspeed', '0'], ['time', 'set', 'noon'], ['difficulty', 'peaceful'], ['gamemode', 'survival', bot.name], ['clear', bot.name]);
  }, 180_000);

  afterAll(async () => {
    for (const l of notes) console.log(`[rf26] ${l}`);
    await lightCmds(['gamerule', 'randomtickspeed', '1'], ['deop', bot?.name ?? 'x']).catch(() => undefined);
    await bot?.truth.ok('clear', [bot.name]).catch(() => undefined);
    await bot?.stop();
  });

  it('tower: the sealed top is out of reach: skipped at once, no block of the tower dug, `instant` said', async () => {
    const x0 = A.x - 4;
    const z0 = A.z - 4;
    const TOP = FEET_Y + 20;
    await teleport(bot, v(A.x + 0.5, FEET_Y + 2, A.z - 9.5));
    await clearArea(bot.truth, A, 14, 28);
    const outer: Box = { min: v(x0, FEET_Y - 1, z0), max: v(x0 + 8, TOP + 4, z0 + 8) };
    await lt.fill(outer.min, outer.max, 'stone');
    await lt.fill(v(x0 + 1, FEET_Y, z0 + 1), v(x0 + 7, FEET_Y + 2, z0 + 7), 'air'); // the foot room
    await lt.fill(v(x0 + 4, FEET_Y, z0), v(x0 + 4, FEET_Y + 1, z0), 'air'); // its doorway
    await lt.fill(v(x0 + 1, TOP + 1, z0 + 1), v(x0 + 7, TOP + 3, z0 + 7), 'air'); // the sealed top room
    const before = await lt.states(outer.min, outer.max);
    await lightCmds(['clear', bot.name], ['give', bot.name, 'torch', '16']);
    await teleport(bot, v(x0 + 4.5, FEET_Y, z0 - 2.5));
    const box: Box = { min: v(x0 + 1, FEET_Y, z0 + 1), max: v(x0 + 7, TOP + 3, z0 + 7) };
    const from = bot.said.length;
    const t0 = Date.now();
    await bot.command(`!light ${words(box)} yes`);
    const end = await endOf(from, 300_000);
    const secs = (Date.now() - t0) / 1000;
    say(`tower: ${end} (${secs.toFixed(0)} s)`);
    expect(end).toMatch(OWN_END);
    expect(end).toMatch(/out of reach on foot: `instant` places (it|them) if I am op'd/);
    expect(secs).toBeLessThan(90);
    // every block of the tower as it was (the torches went into air)
    const after = await lt.states(outer.min, outer.max);
    const cells = (s: typeof before): string[] => s.runs.flatMap(([i, n]) => Array<string>(n).fill(s.palette[i]!.typeId));
    const b0 = cells(before);
    const b1 = cells(after);
    const dug = b0.map((t, i) => (t !== 'minecraft:air' && b1[i] !== t ? i : -1)).filter((i) => i >= 0);
    say(`tower: ${dug.length} cells of the tower changed`);
    expect(dug).toEqual([]);
    expect(await torchesIn({ min: v(x0 + 1, FEET_Y, z0 + 1), max: v(x0 + 7, FEET_Y + 2, z0 + 7) })).toBeGreaterThan(0);
    await clearArea(bot.truth, A, 14, 28);
  }, 420_000);

  it('unloaded: previewed, the bot 250 blocks off, `!light yes`: it walks back and places the torches', async () => {
    const c = { x: A.x, z: A.z + 30 };
    await teleport(bot, v(c.x + 0.5, FEET_Y + 2, c.z - 6.5));
    await clearArea(bot.truth, c, 8, 6);
    const room: Box = { min: v(c.x - 3, FEET_Y, c.z - 3), max: v(c.x + 3, FEET_Y + 2, c.z + 3) };
    await shell(room);
    await lt.fill(v(c.x, FEET_Y, room.min.z - 1), v(c.x, FEET_Y + 1, room.min.z - 1), 'air'); // a doorway
    await lightCmds(['clear', bot.name], ['give', bot.name, 'torch', '16']);
    await teleport(bot, v(c.x + 0.5, FEET_Y, c.z - 6.5));
    let from = bot.said.length;
    await bot.command(`!light ${words(room)}`);
    const preview = await bot.reply((s) => /^light: .* dark spawn spots? of/.test(s), from, 30_000);
    say(`unloaded: preview ${preview}`);
    // far off: the area's columns dropped
    const mob = bot.built.mobility!;
    await teleport(bot, v(c.x + 250.5, FEET_Y, c.z + 0.5));
    await until(() => (mob.world.chunks.topY(c.x, c.z) === undefined ? true : undefined), 20_000, 'the room unloaded');
    from = bot.said.length;
    await bot.command('!light yes');
    const end = await endOf(from, 360_000);
    say(`unloaded: ${end}`);
    expect(end).toMatch(new RegExp(`^light: done: ${label(room)}: placed [1-9]\\d* torch(es)? in \\d+ s, no dark spawn spot left$`));
    expect(await torchesIn(room)).toBeGreaterThan(0);
  }, 480_000);

  it('path: a grass_path floor takes no torch: none refused, the torches on the stone cells', async () => {
    const c = { x: A.x + 40, z: A.z };
    await teleport(bot, v(c.x + 0.5, FEET_Y + 2, c.z - 10.5));
    await clearArea(bot.truth, c, 10, 6);
    const room: Box = { min: v(c.x - 6, FEET_Y, c.z - 6), max: v(c.x + 6, FEET_Y + 2, c.z + 6) };
    await shell(room, 'glass');
    await lt.fill(v(room.min.x, FEET_Y - 1, room.min.z), v(room.max.x, FEET_Y - 1, room.max.z), 'grass_path');
    for (const [dx, dz] of [[2, 2], [-2, -2], [2, -2], [-2, 2]] as const) await lt.set(v(c.x + dx, FEET_Y - 1, c.z + dz), 'stone');
    await lt.fill(v(c.x, FEET_Y, room.min.z - 1), v(c.x, FEET_Y + 1, room.min.z - 1), 'air'); // a doorway
    await lightCmds(['clear', bot.name], ['give', bot.name, 'torch', '16']);
    await teleport(bot, v(c.x + 0.5, FEET_Y, c.z - 9.5));
    const logFrom = bot.logs.length;
    const from = bot.said.length;
    await bot.command(`!light ${words(room)} yes`);
    const end = await endOf(from, 300_000);
    say(`path: ${end}`);
    const refused = bot.logs.slice(logFrom).filter((l) => l.includes('did not go in'));
    say(`path: ${refused.length} refused: ${refused.slice(0, 3).join(' | ')}`);
    expect(refused).toEqual([]);
    expect(end).toMatch(new RegExp(`^light: done: ${label(room)}: placed [1-9]\\d* torch(es)? in \\d+ s, no dark spawn spot left$`));
  }, 420_000);

  it('undo: 10 saves for !undo, then an instant `!light`: none pushed out, `!undo yes` takes the torches away', async () => {
    const c = { x: A.x + 40, z: A.z + 30 };
    await lightCmds(['op', bot.name], ['gamemode', 'creative', bot.name]);
    await teleport(bot, v(c.x + 0.5, FEET_Y + 2, c.z - 8.5));
    await clearArea(bot.truth, c, 10, 6);
    const room: Box = { min: v(c.x - 2, FEET_Y, c.z - 2), max: v(c.x + 2, FEET_Y + 2, c.z + 2) };
    await shell(room);
    const say1 = async (cmd: string, match: RegExp, ms = 60_000): Promise<string> => {
      const from = bot.said.length;
      await bot.command(cmd);
      return bot.reply((s) => match.test(s), from, ms);
    };
    // the book: 10 saves (one block each)
    await say1('!undo list', /^undo: /);
    for (let i = 0; i < 10; i++) await say1(`!fill ${c.x - 8 + i} ${FEET_Y} ${c.z - 8} ${c.x - 8 + i} ${FEET_Y} ${c.z - 8} cobblestone yes`, /^fill: (done|failed)/);
    const list0 = await say1('!undo list', /^undo: /);
    say(`undo: ${list0}`);
    expect(list0).toMatch(/^undo: 10 kept/);
    const end = await say1(`!light ${words(room)} instant yes`, /^light: (done|failed)/, 120_000);
    say(`undo: ${end}`);
    expect(end).toMatch(/^light: done: -?\d+ -?\d+ -?\d+ to -?\d+ -?\d+ -?\d+: \d+ torch(es)? in [\d.]+ s; !undo takes them away$/); // (Track RF28: the area named)
    const list1 = await say1('!undo list', /^undo: /);
    say(`undo: ${list1}`);
    expect(list1).toMatch(/^undo: 11 kept/);
    expect(await torchesIn(room)).toBeGreaterThan(0);
    const undo = await say1('!undo yes', /^undo: (took away|put back|failed|\d+ of)/);
    say(`undo: ${undo}`);
    expect(undo).toMatch(/^undo: took away \d+ torch(es)? of light /);
    expect(await torchesIn(room)).toBe(0);
    const list2 = await say1('!undo list', /^undo: /);
    expect(list2).toMatch(/^undo: 10 kept, newest first: next: fill /);
    await lightCmds(['deop', bot.name], ['gamemode', 'survival', bot.name]);
  }, 600_000);

  it('craft: 4 coal and 4 sticks carried: the torches crafted, the home chest of torches not touched', async () => {
    // the home chest, read by the bot (`!chests scan` at home)
    await teleport(bot, v(home.x + 0.5, FEET_Y + 2, home.z + 0.5));
    await clearArea(bot.truth, { x: home.x, z: home.z }, 6, 4);
    await truthLoaded(bot.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    await truthLoaded(bot.truth, 'container', [chest.x, chest.y, chest.z, 'clear']);
    await truthLoaded(bot.truth, 'chestput', [chest.x, chest.y, chest.z, 'torch', 64, 1]);
    await teleport(bot, v(home.x + 0.5, FEET_Y, home.z + 0.5));
    let from = bot.said.length;
    await bot.command('!chests scan');
    await bot.reply((s) => /^chests?:/.test(s) || s.includes('home'), from, 60_000).catch(() => undefined);
    await sleep(3000);
    // the room 60 blocks off
    const c = { x: home.x + 60, z: home.z };
    await teleport(bot, v(c.x + 0.5, FEET_Y + 2, c.z - 6.5));
    await clearArea(bot.truth, c, 8, 6);
    const room: Box = { min: v(c.x - 3, FEET_Y, c.z - 3), max: v(c.x + 3, FEET_Y + 2, c.z + 3) };
    await shell(room);
    await lt.fill(v(c.x, FEET_Y, room.min.z - 1), v(c.x, FEET_Y + 1, room.min.z - 1), 'air'); // a doorway
    await lightCmds(['clear', bot.name], ['give', bot.name, 'coal', '4'], ['give', bot.name, 'stick', '4']);
    await teleport(bot, v(c.x + 0.5, FEET_Y, c.z - 6.5));
    from = bot.said.length;
    const logFrom = bot.logs.length;
    await bot.command(`!light ${words(room)} yes`);
    const end = await endOf(from, 300_000);
    say(`craft: ${end}`);
    expect(end).toMatch(new RegExp(`^light: done: ${label(room)}: placed [1-9]\\d* torch(es)? in \\d+ s, no dark spawn spot left$`));
    expect(bot.logs.slice(logFrom).some((l) => l.includes('light: crafted from what was carried'))).toBe(true);
    const r = await bot.truth.ok<{ counts?: Record<string, number> }>('container', [chest.x, chest.y, chest.z]);
    say(`craft: home chest ${JSON.stringify(r.counts)}`);
    expect(Object.entries(r.counts ?? {}).filter(([k]) => k.endsWith("torch")).reduce((n, [, k]) => n + k, 0)).toBe(64);
  }, 420_000);
});
