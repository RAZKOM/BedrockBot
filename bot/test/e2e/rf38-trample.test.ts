// e2e probe (tag @bds), Track RF38 (Realm check 37), docs/dev/farming.md "Trampling": a fall of one terrace onto farmland
// (farmland onto farmland one block lower, as on the owner's terraced carrot field) on BDS 1.26, by the pace of the step
// off, and what the bot can do on the cell it trampled.
// On bds-home (flat, peaceful, truth pack, random ticks off). Each try gets a fresh lane in x: two cells of farmland one
// block up (stone under them) and three cells of farmland with ripe carrots at the ground beyond; the bot stands on the
// upper cell and goes off the edge in +x:
//   walk     forward held, no sprint (the slowest step off a body makes without stopping at the edge)
//   sprint   forward and sprint held from the start (the navigator's pace on a long walk)
//   goto     the navigator's own walk to the lower lane's last cell (its drop move, sprint allowed)
// The truth pack reads the lane's soil back after 10 ticks (any cell not farmland = trampled). Conditions are
// interleaved try by try. Then on trampled ground (dirt, the bot standing on it): the hoe used on the cell under the
// feet, and a carrot planted in the cell the body stands in.
// Env: RF38_TRIES (tries per condition, default 16), HOME_* (home-truth.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { farmerOf } from '../../src/chat/commands-farm.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const TRIES = Number(process.env.RF38_TRIES ?? 16);
const PROBE = process.env.RF38_PROBE === '1';
const F = FEET_Y;
const SOIL = F - 1; // the ground's layer: the lower lane's farmland
type Pace = 'walk' | 'sprint' | 'goto';
const PACES: Pace[] = ['walk', 'sprint', 'goto'];

interface Try {
  pace: Pace;
  trampled: boolean;
  cells: string[];
  fall: number;
  speed: number;
}

interface Soil {
  soil: (string | null)[];
  crop?: (string | null)[];
}

describe.skipIf(!E2E || !PROBE)('@bds Track RF38 probe: one terrace down onto farmland', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const tries: Try[] = [];
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  /** lane origins: 3 columns (9 apart) x 20 rows (2 apart) round the area's centre. */
  const lanes: { x: number; z: number }[] = [];
  for (let row = 0; row < 20; row++) for (let col = 0; col < 3; col++) lanes.push({ x: c.x - 14 + 9 * col, z: c.z - 20 + 2 * row });

  beforeAll(async () => {
    await prepareServer();
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const b = await startHomeBot('Rf38Tramp');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 24, 4);
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    const lines: string[] = [];
    for (const p of PACES) {
      const ts = tries.filter((t) => t.pace === p);
      lines.push(`${p}: trampled ${ts.filter((t) => t.trampled).length}/${ts.length}; falls ${[...new Set(ts.map((t) => t.fall.toFixed(3)))].join(' ')}; speed off the edge ${ts.map((t) => t.speed.toFixed(3)).join(' ')}`);
    }
    process.stdout.write(`[rf38-trample e2e] BDS ${E2E_VERSION}, area cell ${area.cell}\n  ${[...lines, ...notes].join('\n  ')}\n`);
    if (bot) {
      await clearAreaHome(bot.truth, c, 24, 4).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
  }, 120_000);

  /** a lane at `l`: the upper cells x..x+1 (farmland one up), the lower x+2..x+4 (farmland, ripe carrots). */
  async function lane(b: HomeBot, l: { x: number; z: number }): Promise<void> {
    await truthLoaded(b.truth, 'fill', [l.x, SOIL, l.z, l.x + 1, SOIL, l.z, 'stone']);
    await truthLoaded(b.truth, 'field', [l.x, SOIL + 1, l.z, 2, 1, 'none', 0, 7]);
    await truthLoaded(b.truth, 'field', [l.x + 2, SOIL, l.z, 3, 1, 'carrots', 7, 7]);
  }

  async function step(b: HomeBot, l: { x: number; z: number }, pace: Pace): Promise<Try> {
    const mob = b.built.mobility!;
    await lane(b, l);
    await teleport(b, { x: l.x + 0.5, y: SOIL + 1 + 0.9375, z: l.z + 0.5 });
    const loop = mob.loop;
    let left = false;
    let landed = -1;
    let ticks = 0;
    let top = loop.state.pos.y;
    let bottom = top;
    let speed = 0;
    let last = loop.state.pos;
    if (pace === 'goto') {
      const off = loop.onBeforeStep((_t, s) => {
        const v = Math.hypot(s.pos.x - last.x, s.pos.z - last.z);
        last = s.pos;
        if (!s.onGround && !left) speed = v;
        if (!s.onGround) left = true;
        top = Math.max(top, s.pos.y);
        bottom = s.pos.y;
      });
      const g = await mob.skills.goto({ type: 'block', p: { x: l.x + 4, y: SOIL, z: l.z } }, { timeoutTicks: 200 });
      off();
      if (!g.ok) notes.push(`goto at ${l.x} ${l.z}: ${g.reason}`);
    } else {
      const done = new Promise<void>((resolve) => {
        const off = loop.onBeforeStep((_t, s) => {
          ticks++;
          const v = Math.hypot(s.pos.x - last.x, s.pos.z - last.z);
          last = s.pos;
          if (!s.onGround && !left) speed = v;
          if (!s.onGround) {
            left = true;
            top = Math.max(top, s.pos.y);
          }
          if (left && s.onGround && landed < 0) {
            landed = ticks;
            bottom = s.pos.y;
          }
          // east (+x: yaw -90), forward until airborne, then no keys until 10 ticks after landing
          loop.setCommand({ yaw: -90, pitch: 0, forward: left ? 0 : 1, strafe: 0, sprint: pace === 'sprint' && !left, jump: false, sneak: false });
          if ((landed >= 0 && ticks - landed >= 10) || ticks > 200) {
            off();
            loop.release();
            resolve();
          }
        });
      });
      await done;
    }
    await loop.waitTicks(10);
    const s = await truthLoaded<Soil>(b.truth, 'crops', [l.x + 2, SOIL, l.z, 3, 1]);
    const cells = s.soil.map((n) => String(n).replace('minecraft:', ''));
    const t: Try = { pace, trampled: cells.some((n) => n !== 'farmland'), cells, fall: top - bottom, speed };
    tries.push(t);
    return t;
  }

  it('one terrace down onto farmland at walking pace, sprinting and by the navigator: how often it tramples', async () => {
    const b = bot!;
    expect(TRIES * PACES.length).toBeLessThanOrEqual(lanes.length);
    let k = 0;
    for (let i = 0; i < TRIES; i++) for (const p of PACES) await step(b, lanes[k++]!, p);
    expect(tries.every((t) => t.fall > 0.9)).toBe(true);
  }, 1_800_000);

  it('on a trampled cell: the hoe on the cell under the feet, a carrot planted in the cell the body stands in', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const clicker = farmerOf(b.chat)?.clicker;
    expect(clicker).toBeDefined();
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await b.truth.ok('give', [b.name, 'carrot', 16]);
    await until(() => (mob.world.inventory.count('iron_hoe') > 0 && mob.world.inventory.count('carrot') >= 16 ? true : undefined), 10_000, 'the hoe and carrots');
    for (let i = 0; i < 4; i++) {
      const l = { x: c.x - 14 + 9 * i, z: c.z + 22 };
      await truthLoaded(b.truth, 'fill', [l.x, SOIL, l.z, l.x + 2, SOIL, l.z, 'dirt']);
      await teleport(b, { x: l.x + 1.5, y: F, z: l.z + 0.5 });
      const under = { x: l.x + 1, y: SOIL, z: l.z };
      const till = await clicker!.useOn(under, 'iron_hoe');
      await mob.loop.waitTicks(5);
      const after = mob.world.blockAt(under)?.name;
      // a crop has no collision box: `box: []` lets the placer click the cell the body stands in
      const plant = await mob.skills.placer!.place({ x: under.x, y: under.y + 1, z: under.z }, { face: 'up', item: 'carrot', box: [] });
      await mob.loop.waitTicks(5);
      const crop = mob.world.blockAt({ x: under.x, y: under.y + 1, z: under.z })?.name;
      const s = await truthLoaded<Soil>(b.truth, 'crops', [under.x, under.y, under.z, 1, 1]);
      notes.push(`under the feet ${i}: till ${till.ok ? 'ok' : till.reason} -> ${after} (truth ${s.soil[0]}); plant ${plant.ok ? 'ok' : plant.reason} -> ${crop} (truth crop ${s.crop?.[0] ?? '?'})`);
    }
  }, 300_000);
});
