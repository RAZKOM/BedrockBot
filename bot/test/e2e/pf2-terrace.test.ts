// e2e (tag @bds), Track PF2, docs/dev/farming.md "Terraced fields": a jump up a terrace onto farmland. On the Realm's
// terraced carrot field (rows of farmland one block apart) 183 pickups of the farm's drops lying one terrace up ended
// `unreachable: left where it lies` within a few ticks, and 627 walks to stands one terrace up the same way: the planner
// priced every jump landing on farmland as a fall onto it (farmlandDropCost, 200 ticks; since Track RF37 no price: such
// a fall is no move, an up-jump that falls 0.75 or less from its apex is), and a near walk's bound
// (nearWay) has no room for that price.
// On bds-home (flat, peaceful, truth pack): three terraces of farmland with young carrots, each 4 wide and 17 deep,
// one block apart (T1 at the ground, T2 one up, T3 two up), random ticks off.
// 1. the drops: 4 carrots lying on T2 and T3, the bot on T1, the farmer's collect (avoidFarmlandDrops, the pickup's near
//    bound). Before: each `unreachable`, left where it lies; now: all 4 picked up, nothing trampled.
// 2. the trample probe: 12 lanes, in each the navigator's walk from T1 up onto T2, then up onto T3 (a jump up a block
//    onto farmland each), the three cells of the lane read back after each walk.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, PF2_BEFORE=1 (the old code's
// run: the drops are expected to be left).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.PF2_BEFORE === '1';
/** a terrace's width (x) and the field's depth (z). */
const W = 4;
const D = 17;

interface Soil {
  soil: string[];
  soilCounts: Record<string, number>;
}

describe.skipIf(!E2E)('@bds Track PF2: a jump up a terrace onto farmland', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const x0 = c.x - 6;
  const z0 = c.z - 8;
  /** each terrace's farmland layer (its soil y) and first x. */
  const T = [
    { x: x0, y: F - 1 },
    { x: x0 + W, y: F },
    { x: x0 + 2 * W, y: F + 1 },
  ] as const;
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const soil = async (b: HomeBot, t: (typeof T)[number], z = z0, d = D): Promise<Soil> => truthLoaded<Soil>(b.truth, 'crops', [t.x, t.y, z, W, d]);
  const dirt = (s: Soil): number => s.soil.filter((n) => n !== 'farmland').length;

  beforeAll(async () => {
    await prepareServer();
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const b = await startHomeBot('Pf2Ter');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: x0 + 1.5, y: F - 0.0625, z: z0 + 2.5 });
    await clearAreaHome(b.truth, c, 14, 6);
    // the terraces: T2's farmland on the ground's grass, T3's on a dirt step
    await truthLoaded(b.truth, 'fill', [T[2].x, F, z0, T[2].x + W - 1, F, z0 + D - 1, 'dirt']);
    for (const t of T) await truthLoaded(b.truth, 'field', [t.x, t.y, z0, W, D, 'carrots', 0]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, c, 14, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
    console.log(`[pf2-terrace e2e] area cell ${area.cell} (${area.x}, ${area.z})${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it("the farmer's collect picks up the drops lying one and two terraces up", async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await teleport(b, { x: x0 + 1.5, y: F - 0.0625, z: z0 + 2.5 });
    const w = mob.world;
    await until(() => (w.blockAt({ x: T[2].x + 1, y: T[2].y, z: z0 + 1 })?.name === 'farmland' ? true : undefined), 15_000, 'the terraces in the world model');
    // two carrots on T2, two on T3 (lanes z0 .. z0 + 3: the probe's lanes start at z0 + 5)
    const drops = [
      { x: T[1].x + 1.5, y: T[1].y + 1.2, z: z0 + 0.5 },
      { x: T[1].x + 2.5, y: T[1].y + 1.2, z: z0 + 3.5 },
      { x: T[2].x + 1.5, y: T[2].y + 1.2, z: z0 + 1.5 },
      { x: T[2].x + 2.5, y: T[2].y + 1.2, z: z0 + 3.5 },
    ];
    for (const p of drops) await b.truth.ok('spawnitem', [p.x, p.y, p.z, 'carrot', 1]);
    const seen = (): number => [...w.entities.values()].filter((e) => e.type === 'minecraft:item' && e.item?.name === 'carrot').length;
    await until(() => (seen() >= drops.length ? true : undefined), 10_000, 'the four carrots in view');
    await sleep(500); // settled
    const logs0 = b.logs.length;
    const t0 = Date.now();
    const me = b.task.position()!;
    const r = await mob.skills.collect(14, 600, { origin: me, filter: (i) => i.name === 'carrot', avoidFarmlandDrops: true });
    const ms = Date.now() - t0;
    const left = (await b.truth.ok<{ items: unknown[] }>('items', [c.x, F, c.z, 24, 'carrot'])).items.length;
    const carried = w.inventory.count('carrot');
    const trampled = [];
    for (const t of T) trampled.push(dirt(await soil(b, t, z0, 5)));
    const lines = b.logs.slice(logs0).filter((l) => l.includes('collect')).map((l) => l.replace(/^\S+ \w+ /, ''));
    notes.push(`drops ${BEFORE ? 'before' : 'now'}: ${r.ok ? 'ok' : r.reason} in ${(ms / 1000).toFixed(1)} s, ${r.pickedUp} picked up, ${r.skipped} skipped; ${carried} carried, ${left} left on the ground; trampled T1 ${trampled[0]}, T2 ${trampled[1]}, T3 ${trampled[2]} (of 20 each)`);
    notes.push(...lines.map((l) => `  ${l}`));
    if (BEFORE) {
      expect(left).toBeGreaterThan(0);
      return;
    }
    expect(left).toBe(0);
    expect(carried).toBe(4);
    expect(trampled).toEqual([0, 0, 0]);
  }, 180_000);

  it('the trample probe: 12 walks up T1 -> T2 -> T3, a jump up onto farmland each', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const lanes = 12;
    let up = 0;
    let walked = 0;
    const bad: string[] = [];
    for (let i = 0; i < lanes; i++) {
      const z = z0 + 5 + i;
      await teleport(b, { x: T[0].x + 1.5, y: F - 0.0625, z: z + 0.5 });
      for (const [k, t] of [T[1], T[2]].entries()) {
        const g = await mob.skills.goto({ type: 'block', p: { x: t.x + 1, y: t.y, z } }, { timeoutTicks: 200, avoidFarmlandDrops: true, digWay: false });
        if (!g.ok) {
          bad.push(`lane ${i} to T${k + 2}: ${g.reason}`);
          continue;
        }
        walked++;
        await mob.loop.waitTicks(10);
        const rows = [];
        for (const tt of T) rows.push(await soil(b, tt, z, 1));
        const d = rows.map(dirt);
        if (d.some((n) => n > 0)) bad.push(`lane ${i} after T${k + 2}: dirt T1 ${d[0]} T2 ${d[1]} T3 ${d[2]}`);
        up++;
      }
    }
    const total: number[] = [];
    for (const t of T) total.push(dirt(await soil(b, t, z0 + 5, lanes)));
    notes.push(`probe: ${walked} of ${2 * lanes} walks up a terrace ended ok; cells trampled: T1 ${total[0]}, T2 ${total[1]}, T3 ${total[2]} (of ${W * lanes} each)${bad.length ? `; ${bad.join('; ')}` : ''}`);
    expect(up).toBe(2 * lanes);
  }, 600_000);
});
