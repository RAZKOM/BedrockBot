// e2e (tag @bds), Track LT1, docs/light.md: `!light` on bds-light (light-env.ts), the bot in survival.
//   room + yard   a dark stone room 21 x 3 x 21 inside (grass floor, a doorway, a redstone line with a lever and a
//                 door on it) and an open grass yard 25 x 25 beside it. Before: natural spawns at night
//                 (truth:spawnlog, LIGHT_SPAWN_S seconds, the bot a creative onlooker on a pillar) find hostiles in
//                 both. Then by day, in survival with only coal and sticks: `!light <box> yes`: the torches crafted,
//                 placed, the end line with the count and the time. After: the server's light at every spawn spot is
//                 1 or more (truth:light), no torch touches the redstone, and the same night spawn test finds
//                 none (slimes and endermen apart: they spawn at any light).
//   instant       a second dark room lit by `!light ... instant yes` (op'd: /setblock), every spot lit, then `!undo yes`
//                 takes the torches away again.
// Run: BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e light-cmd --silent=false (LIGHT_SPAWN_S, default 150).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { lightProcessOf } from '../../src/chat/commands-light.ts';
import { LightTruth, lightCmds, lightIndex, type SpawnRow } from './light-truth.ts';
import { E2E, FEET_Y, clearArea, privateArea, sleep, startBuildBot, teleport, until, type BuildBot } from './build-truth.ts';

const SPAWN_S = Number(process.env.LIGHT_SPAWN_S ?? 150);
const FLOOR = FEET_Y - 1;
const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
interface Box { min: Vec3; max: Vec3 }
const inBox = (b: Box, c: Vec3): boolean => c.x >= b.min.x && c.x <= b.max.x && c.y >= b.min.y && c.y <= b.max.y && c.z >= b.min.z && c.z <= b.max.z;

describe.skipIf(!E2E)('@bds light: !light (bds-light)', () => {
  let bot: BuildBot;
  let lt: LightTruth;
  const area = privateArea();
  const A = { x: area.x + 41000, z: area.z };
  // the room's inside and the yard (feet cells), the instant room
  const room: Box = { min: v(A.x - 10, FEET_Y, A.z - 10), max: v(A.x + 10, FEET_Y + 2, A.z + 10) };
  const yard: Box = { min: v(A.x + 13, FEET_Y, A.z - 12), max: v(A.x + 37, FEET_Y + 2, A.z + 12) };
  // what `!light` lights: the room, the strip round it and the yard
  const whole: Box = { min: v(room.min.x, FEET_Y, yard.min.z), max: yard.max };
  const room2: Box = { min: v(A.x - 10, FEET_Y, A.z + 30), max: v(A.x + 10, FEET_Y + 2, A.z + 50) };
  const watch = v(A.x + 11.5, FEET_Y + 12, A.z - 30.5); // the onlooker's pillar top
  const notes: string[] = [];
  const say = (l: string): void => {
    notes.push(l);
    console.log(`[lt1] ${l}`);
  };

  /** A stone shell round `inside` (its floor grass under it, the roof over it). */
  async function shell(inside: Box): Promise<void> {
    const o = { min: v(inside.min.x - 1, FLOOR, inside.min.z - 1), max: v(inside.max.x + 1, inside.max.y + 1, inside.max.z + 1) };
    await lt.fill(o.min, o.max, 'stone');
    await lt.fill(v(inside.min.x, FLOOR, inside.min.z), v(inside.max.x, FLOOR, inside.max.z), 'grass_block');
    await lt.fill(inside.min, inside.max, 'air');
  }

  /** Natural hostile spawns in `boxes` at night over SPAWN_S seconds, the bot a creative onlooker. */
  async function nightSpawns(what: string, boxes: Box[]): Promise<SpawnRow[]> {
    await lightCmds(['gamemode', 'creative', bot.name]);
    await teleport(bot, watch);
    await lightCmds(['time', 'set', 'midnight'], ['kill', '@e[type=!player]']);
    await lt.spawnStart(undefined, true);
    await lightCmds(['gamerule', 'domobspawning', 'true']);
    const t0 = Date.now();
    while (Date.now() - t0 < SPAWN_S * 1000) {
      await sleep(4000);
      await bot.truth.clearAround(v(A.x, FEET_Y, A.z), 120);
    }
    await lightCmds(['gamerule', 'domobspawning', 'false'], ['time', 'set', 'noon']);
    const all = await lt.spawnStop();
    await bot.truth.clearAround(v(A.x, FEET_Y, A.z), 120);
    const hostile = all.filter((s) => s.monster);
    const inside = hostile.filter((s) => boxes.some((b) => inBox(b, s.cell)));
    say(`${what}: ${all.length} natural spawns, ${hostile.length} hostile, ${inside.length} in the areas ${JSON.stringify(inside.slice(0, 4).map((s) => `${s.typeId} ${s.cell.x} ${s.cell.y} ${s.cell.z} light ${s.light}`))}`);
    return inside;
  }

  /**
   * `fn` with the whole lit area (the room, the strip round it and the yard: `whole`) closed in a sponge box (the bot a
   * creative onlooker on its pillar): no sky light inside, so the server's light (the larger of block and sky light) is
   * the block light the spawn rule reads. Only air becomes sponge (and sponge air again): the room's walls stay, and
   * no path of the torches' light inside the area is cut (a wall between the room and the yard would darken the yard's
   * cells a torch on the room's outer wall lights).
   */
  async function sealed<T>(fn: () => Promise<T>): Promise<T> {
    await lightCmds(['gamemode', 'creative', bot.name]);
    await teleport(bot, watch);
    const lo = v(whole.min.x - 1, FEET_Y, whole.min.z - 1);
    const hi = v(whole.max.x + 1, FEET_Y + 3, whole.max.z + 1);
    const shell: Box[] = [
      { min: v(lo.x, lo.y, lo.z), max: v(hi.x, hi.y - 1, lo.z) },
      { min: v(lo.x, lo.y, hi.z), max: v(hi.x, hi.y - 1, hi.z) },
      { min: v(lo.x, lo.y, lo.z), max: v(lo.x, hi.y - 1, hi.z) },
      { min: v(hi.x, lo.y, lo.z), max: v(hi.x, hi.y - 1, hi.z) },
      { min: v(lo.x, hi.y, lo.z), max: hi },
    ];
    const words = (b: Box): string[] => [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map(String);
    for (const b of shell) await lightCmds(['fill', ...words(b), 'sponge', 'replace', 'air']);
    try {
      return await fn();
    } finally {
      for (const b of shell) await lightCmds(['fill', ...words(b), 'air', 'replace', 'sponge']);
    }
  }

  /** The spawn spots of a box (grass under, two air over) whose server light is 0. */
  async function darkCells(b: Box): Promise<Vec3[]> {
    const dark: Vec3[] = [];
    for (let z0 = b.min.z; z0 <= b.max.z; z0 += 20) {
      const max = v(b.max.x, b.min.y, Math.min(b.max.z, z0 + 19));
      const min = v(b.min.x, b.min.y, z0);
      const r = await lt.light(min, max);
      for (let z = min.z; z <= max.z; z++)
        for (let x = min.x; x <= max.x; x++) {
          const c = v(x, b.min.y, z);
          if (r.light[lightIndex(r, c)] === 0) dark.push(c);
        }
    }
    return dark;
  }

  /** `!light ...` to its end line (after a preview, `!light yes`). */
  async function light(cmd: string, timeoutMs: number): Promise<string> {
    const from = bot.said.length;
    await bot.command(cmd);
    return bot.reply((s) => /light: .*(placed|no torch placed|done:|failed|cannot)/.test(s), from, timeoutMs);
  }

  beforeAll(async () => {
    bot = await startBuildBot('lc', '', {}, { at: watch, settings: { autoUnload: false, autoMend: false, autoFly: false, autoRepair: false, buildResume: false, allowBreak: false, allowPlace: false } });
    lt = new LightTruth(bot.truth);
    await lightCmds(['difficulty', 'normal'], ['gamerule', 'dodaylightcycle', 'false'], ['gamerule', 'doweathercycle', 'false'], ['gamerule', 'domobspawning', 'false'], ['gamerule', 'randomtickspeed', '0'], ['time', 'set', 'noon'], ['weather', 'clear'], ['op', bot.name]);
    await teleport(bot, v(A.x + 0.5, FEET_Y + 10, A.z + 0.5));
    await clearArea(bot.truth, A, 48, 12);
    await clearArea(bot.truth, { x: A.x, z: A.z + 40 }, 24, 8);
    await shell(room);
    // a doorway toward the yard, 2 high
    await lt.fill(v(room.max.x + 1, FEET_Y, A.z), v(room.max.x + 1, FEET_Y + 1, A.z), 'air');
    // a redstone line along the north wall: a lever, dust, a door it opens
    await lt.fill(v(A.x - 6, FEET_Y, room.min.z), v(A.x + 4, FEET_Y, room.min.z), 'redstone_wire');
    await lt.set(v(A.x - 7, FEET_Y, room.min.z), 'lever', { lever_direction: 'up_north_south' });
    await lt.set(v(A.x + 5, FEET_Y, room.min.z), 'wooden_door', { direction: 1 });
    await lt.set(v(A.x + 5, FEET_Y + 1, room.min.z), 'wooden_door', { direction: 1, upper_block_bit: true });
    await shell(room2);
    // the onlooker's pillar, out of both areas
    await lt.fill(v(watch.x - 0.5, FLOOR, watch.z - 0.5), v(watch.x - 0.5, watch.y - 1, watch.z - 0.5), 'stone');
    await teleport(bot, watch);
  }, 240_000);

  afterAll(async () => {
    for (const l of notes) console.log(`[lt1] ${l}`);
    await lightCmds(['gamerule', 'domobspawning', 'false'], ['time', 'set', 'noon'], ['gamerule', 'randomtickspeed', '1'], ['deop', bot?.name ?? 'x']).catch(() => undefined);
    await bot?.truth.ok('clear', [bot.name]).catch(() => undefined);
    await bot?.stop();
  });

  it('a dark room and a dark yard: hostiles spawn; `!light` crafts and places torches; then none spawn', async () => {
    const before = await nightSpawns('before', [room, yard]);
    expect(before.length).toBeGreaterThan(0);
    const darkBefore = await sealed(async () => [(await darkCells(room)).length, (await darkCells(yard)).length]);
    say(`before: dark spawn spots by the server: room ${darkBefore[0]}, yard ${darkBefore[1]}`);
    expect(darkBefore[0]).toBeGreaterThan(400);
    expect(darkBefore[1]).toBe(25 * 25);
    // by day, in survival, with only coal and sticks
    await lightCmds(['gamemode', 'survival', bot.name], ['clear', bot.name], ['give', bot.name, 'coal', '16'], ['give', bot.name, 'stick', '16']);
    await teleport(bot, v(A.x + 0.5, FEET_Y, A.z + 0.5));
    const box = `${whole.min.x} ${whole.min.y} ${whole.min.z} ${whole.max.x} ${whole.max.y} ${whole.max.z}`;
    const from = bot.said.length;
    await bot.command(`!light ${box}`);
    const preview = await bot.reply((s) => /^light: .* dark spawn spots? of/.test(s), from, 30_000);
    say(`preview: ${preview}`);
    const n = Number(/: (\d+) torch/.exec(preview)?.[1]);
    expect(n).toBeGreaterThan(0);
    const t0 = Date.now();
    const end = await light('!light yes', 900_000);
    say(`end: ${end} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    expect(end).toMatch(/placed \d+ torch(es)? in \d+ s, no dark spawn spot left/);
    await until(() => (lightProcessOf(bot.task) ? undefined : true), 10_000, 'the light job over');
    // the server agrees: no spawn spot of the room or the yard is dark
    const [darkRoom, darkYard] = await sealed(async () => [await darkCells(room), await darkCells(yard)]);
    say(`after: dark spawn spots by the server: room ${darkRoom.length}, yard ${darkYard.length}`);
    expect([...darkRoom, ...darkYard].filter((c) => !(c.z === room.min.z && c.x >= A.x - 8 && c.x <= A.x + 6))).toEqual([]);
    // no torch next to the redstone line, the lever or the door
    const line = await lt.states(v(A.x - 8, FEET_Y - 1, room.min.z - 1), v(A.x + 6, FEET_Y + 2, room.min.z + 1));
    expect(JSON.stringify(line.palette)).not.toMatch(/"minecraft:torch"/);
    const after = await nightSpawns('after', [room, yard]);
    // slimes (slime chunks low in a flat world) and endermen spawn whatever the light (docs/light.md "The spawn rule")
    expect(after.filter((s) => !/slime|enderman/.test(s.typeId))).toEqual([]);
  }, 1_800_000);

  it('instant: `!light ... instant yes` by /setblock, every spot lit; `!undo yes` takes them away', async () => {
    await lightCmds(['gamemode', 'creative', bot.name]);
    await teleport(bot, v(A.x + 0.5, FEET_Y + 6, A.z + 25.5));
    const t0 = Date.now();
    const end = await light(`!light ${room2.min.x} ${room2.min.y} ${room2.min.z} ${room2.max.x} ${room2.max.y} ${room2.max.z} instant yes`, 120_000);
    say(`instant: ${end} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    expect(end).toMatch(/^light: done: -?\d+ -?\d+ -?\d+ to -?\d+ -?\d+ -?\d+: \d+ torch(es)? in [\d.]+ s; !undo takes them away$/); // (Track RF28: the area named)
    expect(await darkCells(room2)).toEqual([]);
    const from = bot.said.length;
    await bot.command('!undo yes');
    const undo = await bot.reply((s) => /^undo: (put back|failed)/.test(s), from, 60_000);
    say(`undo: ${undo}`);
    expect(undo).toMatch(/^undo: put back/);
    expect((await darkCells(room2)).length).toBe(21 * 21);
  }, 300_000);
});
