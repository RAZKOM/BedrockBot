// e2e (tag @bds), Track RF28: `!light`'s out-of-reach spots of Realm check 28 on BDS (light-env.ts: bds-light unless
// LIGHT_BDS_* say otherwise; any flat server with the truth pack does). One bot, its chunk radius 6, in survival.
//   keep   a stone keep 15 x 15, 10 high, its roof walked onto by a ramp on its far side, and two sealed dark rooms on
//          the roof (a tower top each). The bot on the roof, beside them. Every torch of the rooms is out of reach on foot:
//          each is skipped on the probe's word (bounded by the walk's own bound), no walk to it, no fall off the roof,
//          the job over in seconds (RC28: 3 of 34 tower-top spots took 19 to 38 s with walks of 99 to 193 blocks)
// Run: BDS_E2E=1 [LIGHT_BDS_PORT=19200 LIGHT_BDS_CONTAINER=bds-build] pnpm --filter bot exec vitest run --project e2e light-rf28 --silent=false
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { lightProcessOf } from '../../src/chat/commands-light.ts';
import { LightTruth, lightCmds } from './light-truth.ts';
import { E2E, FEET_Y, clearArea, privateArea, settled, sleep, startBuildBot, teleport, until, watchFalls, type BuildBot } from './build-truth.ts';

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
interface Box { min: Vec3; max: Vec3 }
const words = (b: Box): string => `${b.min.x} ${b.min.y} ${b.min.z} ${b.max.x} ${b.max.y} ${b.max.z}`;

describe.skipIf(!E2E)('@bds light: Realm check 28 out-of-reach spots (Track RF28)', () => {
  let bot: BuildBot;
  let lt: LightTruth;
  const area = privateArea();
  const A = { x: area.x + 46000, z: area.z };
  const notes: string[] = [];
  const say = (l: string): void => {
    notes.push(l);
    console.log(`[rf28] ${l}`);
  };

  beforeAll(async () => {
    bot = await startBuildBot('lq', '', {}, { at: v(A.x + 0.5, FEET_Y + 4, A.z - 12.5), viewDistance: 6, settings: { autoUnload: false, autoMend: false, autoFly: false, autoRepair: false, buildResume: false, allowBreak: true, allowPlace: true, digWay: true } });
    lt = new LightTruth(bot.truth);
    await lightCmds(['gamerule', 'dodaylightcycle', 'false'], ['gamerule', 'domobspawning', 'false'], ['gamerule', 'randomtickspeed', '0'], ['time', 'set', 'noon'], ['difficulty', 'peaceful'], ['gamemode', 'survival', bot.name], ['clear', bot.name]);
  }, 180_000);

  afterAll(async () => {
    for (const l of notes) console.log(`[rf28] ${l}`);
    await lightCmds(['gamerule', 'randomtickspeed', '1']).catch(() => undefined);
    await bot?.truth.ok('clear', [bot.name]).catch(() => undefined);
    await bot?.stop();
  });

  it('keep: the tower tops on a roof are skipped on the probe\'s word in seconds, no walk to them, no fall', async () => {
    const x0 = A.x - 7;
    const z0 = A.z - 7;
    const ROOF = FEET_Y + 10; // the feet on the roof
    await teleport(bot, v(A.x + 0.5, FEET_Y + 2, A.z - 12.5));
    await clearArea(bot.truth, A, 20, 20);
    await lt.fill(v(x0, FEET_Y - 1, z0), v(x0 + 14, ROOF - 1, z0 + 14), 'stone');
    // the ramp up on the keep's south side, a block a step, from the far (east) end
    for (let k = 1; k <= 10; k++) await lt.fill(v(x0 + 14 - k + 1, FEET_Y - 1, z0 + 15), v(x0 + 14 - k + 1, FEET_Y - 1 + k, z0 + 15), 'stone');
    // two sealed rooms on the roof: shells 5 x 5 x 5, their insides 3 x 3 x 3 a block over the roof
    const rooms: Box[] = [];
    for (const dx of [1, 9]) {
      const o = v(x0 + dx, ROOF, z0 + 1);
      await lt.fill(o, v(o.x + 4, o.y + 4, o.z + 4), 'stone');
      const inside: Box = { min: v(o.x + 1, o.y + 1, o.z + 1), max: v(o.x + 3, o.y + 3, o.z + 3) };
      await lt.fill(inside.min, inside.max, 'air');
      rooms.push(inside);
    }
    const box: Box = { min: rooms[0]!.min, max: rooms[1]!.max };
    await lightCmds(['clear', bot.name], ['give', bot.name, 'torch', '16']);
    // the bot on the roof, south of the rooms
    const start = v(x0 + 7.5, ROOF, z0 + 9.5);
    await teleport(bot, start);
    await settled(bot);
    const falls = watchFalls(bot);
    const logFrom = bot.logs.length;
    const from = bot.said.length;
    const t0 = Date.now();
    await bot.command(`!light ${words(box)} yes`);
    const end = await bot.reply((s) => /^light: (done|partly done|failed): /.test(s), from, 300_000);
    const secs = (Date.now() - t0) / 1000;
    await until(() => (lightProcessOf(bot.task) ? undefined : true), 20_000, 'the light job over');
    await sleep(1000);
    const f = falls.stop();
    const logs = bot.logs.slice(logFrom);
    const skipped = logs.filter((l) => /light: -?\d+ -?\d+ -?\d+ is out of reach on foot/.test(l));
    const walks = logs.filter((l) => l.includes('goto {"type":"getToBlock"'));
    const pos = bot.task.position()!;
    say(`keep: ${end} (${secs.toFixed(1)} s); ${skipped.length} skipped on the probe, ${walks.length} walks, ${f.falls} falls, ${f.hpLost} hp lost; at ${pos.x.toFixed(1)} ${pos.y.toFixed(1)} ${pos.z.toFixed(1)}`);
    for (const l of [...skipped, ...walks].slice(0, 12)) say(`keep: ${l.slice(0, 260)}`);
    expect(end).toMatch(/out of reach on foot: `instant` places (it|them) if I am op'd/);
    expect(skipped.length).toBeGreaterThan(0);
    expect(walks).toEqual([]);
    expect(f.falls).toBe(0);
    expect(f.hpLost).toBe(0);
    expect(Math.abs(pos.y - ROOF)).toBeLessThan(0.6); // still on the roof
    expect(secs).toBeLessThan(5 + 1.5 * skipped.length);
    await clearArea(bot.truth, A, 20, 20);
  }, 420_000);
});
