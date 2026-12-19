// e2e (tag @bds), Track RF40 (Realm check 38), docs/dev/farming.md "Trampling": the farm's step down a terrace onto
// farmland, as `dropDown` makes it (the walk to the take-off, then one move onto the landing, maxWay 4), on lanes
// copied from the owner's field: the take-off farmland with air under it (the field's upper terraces stand hollow, 1
// to 2 blocks over the grass), the landing either with air under it (T7 onto T6: x 393 onto 392 on the Realm, 4 of 4
// trampled) or on dirt (T6 onto T5: x 386 onto 385, 1 of 7).
// On bds-home (flat, peaceful, truth pack, random ticks off). A fresh lane per try, conditions interleaved.
// RF40_PROBE=1: the probe (`RF40_TRIES` a condition, default 16), each step from rest at the take-off's centre, as the
// navigator walks a drop (forward held: 0.211 a tick off the edge) and creeping (GotoOptions.creepDrops, Track RF40):
// per try the body's speed off the edge, where it first touched down (x past the edge), the fall, any rise before it,
// the goto's end and ticks, and which cells the server trampled. RF40_CONDS: the conditions as under:pace:moist
// (default `air:walk:7,air:creep:7,dirt:walk:7,dirt:creep:7`; moist the farmland's moisturized_amount, 0 dry).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BlockInfo, Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, type HomeBot } from './home-truth.ts';

const PROBE = process.env.RF40_PROBE === '1';
const TRIES = Number(process.env.RF40_TRIES ?? 16);
/** the grass top of the flat ground (clearAreaHome). */
const G = FEET_Y - 1;

type Under = 'air' | 'dirt';
type Start = 'rest' | 'walk';
type Pace = 'walk' | 'creep';
const CONDS: [Under, Pace, number][] = (process.env.RF40_CONDS ?? 'air:walk:7,air:creep:7,dirt:walk:7,dirt:creep:7').split(',').map((c) => {
  const [u, p, m] = c.split(':');
  return [u as Under, p as Pace, Number(m ?? 7)];
});

interface Soil {
  soil: (string | null)[];
  crop?: (string | null)[];
}

interface StepTry {
  under: Under;
  moist: number;
  start: Start;
  pace: Pace;
  /** the goto's ticks. */
  ticks: number;
  /** the goto onto the landing: ok, or its reason. */
  end: string;
  /** horizontal speed on the first airborne tick. */
  speed: number;
  /** the body's centre past the take-off's edge where it first touched down (0.3 = the box clear of it; > 1 the next cell). */
  past: number;
  fall: number;
  rise: number;
  /** jump pressed on any tick of the move. */
  jumped: boolean;
  /** lower lane cells (from the edge) not farmland after the move. */
  trampled: number[];
  /** the body's centre past the take-off's edge where the take-off walk left it. */
  startOff: number;
}

describe.skipIf(!E2E || !PROBE)('@bds Track RF40 probe: the step down a terrace onto farmland, by what is under the landing', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const tries: StepTry[] = [];
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  /** lane origins: 3 columns (12 apart) x 24 rows (3 apart). */
  const lanes: { x: number; z: number }[] = [];
  for (let row = 0; row < 24; row++) for (let col = 0; col < 3; col++) lanes.push({ x: c.x - 18 + 12 * col, z: c.z - 36 + 3 * row });

  beforeAll(async () => {
    await prepareServer();
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const b = await startHomeBot('Rf40Step');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: c.x + 0.5, y: FEET_Y, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 40, 6);
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    const lines: string[] = [];
    for (const [under, pace, moist] of CONDS) {
      const ts = tries.filter((t) => t.under === under && t.pace === pace && t.moist === moist);
      if (!ts.length) continue;
      lines.push(
        `landing on ${under}, ${pace}, moist ${moist}: trampled ${ts.filter((t) => t.trampled.length).length}/${ts.length} (next cell ${ts.filter((t) => t.trampled.some((k) => k > 0)).length}); ` +
          `goto ${ts.map((t) => `${t.end}/${t.ticks}`).join(' ')}; speed off ${ts.map((t) => t.speed.toFixed(3)).join(' ')}; touched down past the edge ${ts.map((t) => t.past.toFixed(2)).join(' ')}; ` +
          `fall ${ts.map((t) => t.fall.toFixed(3)).join(' ')}; rise ${ts.map((t) => t.rise.toFixed(3)).join(' ')}; jumped ${ts.filter((t) => t.jumped).length}; start off ${ts.map((t) => t.startOff.toFixed(2)).join(' ')}; trampled cells ${ts.map((t) => (t.trampled.length ? t.trampled.join('+') : '-')).join(' ')}`,
      );
    }
    process.stdout.write(`[rf40-step probe] BDS ${E2E_VERSION}, area cell ${area.cell}\n  ${[...lines, ...notes].join('\n  ')}\n`);
    if (bot) {
      await clearAreaHome(bot.truth, c, 40, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
  }, 120_000);

  /**
   * a lane at `l` going -x as on the Realm: the upper terrace x+3..x+8 (farmland, young carrots, air under it down to
   * the grass), the lower x..x+2 (farmland, young carrots) one lower, with air under it (`air`) or on the dirt (`dirt`).
   * The take-off is x+3, the landing x+2.
   */
  async function lane(b: HomeBot, l: { x: number; z: number }, under: Under, moist: number): Promise<{ upper: number; lower: number }> {
    const lower = under === 'air' ? G + 2 : G + 1;
    const upper = lower + 1;
    await truthLoaded(b.truth, 'fill', [l.x, G, l.z, l.x + 8, upper + 1, l.z, 'air']);
    await truthLoaded(b.truth, 'fill', [l.x, G - 1, l.z, l.x + 8, G, l.z, 'dirt']);
    await truthLoaded(b.truth, 'field', [l.x + 3, upper, l.z, 6, 1, 'carrots', 1, moist]);
    await truthLoaded(b.truth, 'field', [l.x, lower, l.z, 3, 1, 'carrots', 1, moist]);
    return { upper, lower };
  }

  async function step(b: HomeBot, l: { x: number; z: number }, under: Under, start: Start, pace: Pace, moist: number): Promise<StepTry> {
    const mob = b.built.mobility!;
    const { upper, lower } = await lane(b, l, under, moist);
    const off = { x: l.x + 3, y: upper, z: l.z };
    const land = { x: l.x + 2, y: lower, z: l.z };
    const edge = l.x + 3; // the take-off cell's west face
    await teleport(b, { x: (start === 'rest' ? off.x : l.x + 8) + 0.5, y: upper + 0.9375, z: l.z + 0.5 });
    const t0 = await mob.skills.goto({ type: 'block', p: off }, { timeoutTicks: 400, avoidFarmlandDrops: true, digWay: false });
    if (!t0.ok) notes.push(`take-off walk at ${l.x} ${l.z}: ${t0.reason}`);
    const startOff = edge - mob.loop.state.pos.x;
    const trampledNow: Vec3[] = [];
    const offUpd = mob.world.onBlockUpdate((p: Vec3, before: BlockInfo | undefined, after: BlockInfo) => {
      if (before?.name === 'farmland' && after.name !== 'farmland') trampledNow.push({ ...p });
    });
    const y0 = mob.loop.state.pos.y;
    let left = false;
    let speed = 0;
    let past = Number.NaN;
    let top = y0;
    let bottom = y0;
    let jumped = false;
    let last = mob.loop.state.pos;
    const offStep = mob.loop.onBeforeStep((_t, s) => {
      const v = Math.hypot(s.pos.x - last.x, s.pos.z - last.z);
      last = s.pos;
      if (mob.loop.command.jump) jumped = true;
      if (!s.onGround && !left) {
        left = true;
        speed = v;
      }
      if (!left) top = Math.max(top, s.pos.y);
      else if (!s.onGround) top = Math.max(top, s.pos.y);
      if (left && s.onGround && Number.isNaN(past)) {
        past = edge - s.pos.x;
        bottom = s.pos.y;
      }
    });
    const tg = Number(mob.loop.state.tick);
    const g = await mob.skills.goto({ type: 'block', p: land }, { timeoutTicks: 200, digWay: false, maxWay: 4, ...(pace === 'creep' ? { creepDrops: true } : {}) });
    const ticks = Number(mob.loop.state.tick) - tg;
    await mob.loop.waitTicks(10);
    offStep();
    offUpd();
    const s = await truthLoaded<Soil>(b.truth, 'crops', [l.x, lower, l.z, 3, 1]);
    // cells from the edge: 0 the planned landing (x+2), 1 the next (x+1), 2 (x)
    const trampled = s.soil.map((n, i) => (String(n).replace('minecraft:', '') !== 'farmland' ? 2 - i : -1)).filter((k) => k >= 0).sort();
    const t: StepTry = { under, moist, start, pace, ticks, end: g.ok ? 'ok' : (g.reason ?? '?'), speed, past, fall: top - bottom, rise: top - y0, jumped, trampled, startOff };
    if (trampledNow.length && !trampled.length) notes.push(`model trample not on the truth: ${trampledNow.map((p) => `${p.x - l.x} ${p.y} ${p.z - l.z}`).join(', ')}`);
    tries.push(t);
    return t;
  }

  it('the step down onto farmland with air or dirt under the landing, at walking pace and creeping', async () => {
    const b = bot!;
    let k = 0;
    const conds = CONDS;
    expect(TRIES * conds.length).toBeLessThanOrEqual(lanes.length);
    for (let i = 0; i < TRIES; i++) for (const [u, p, m] of conds) await step(b, lanes[k++]!, u, 'rest', p, m);
    expect(tries.length).toBe(TRIES * conds.length);
  }, 1_800_000);
});
