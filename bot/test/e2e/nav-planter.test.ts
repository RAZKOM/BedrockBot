// e2e (tag @bds), Track RF35, docs/dev/pathfinding.md "Trapdoors": a walk past a planter on bds-move. On a Realm the
// mend chore's walk to the portal got 4 move corrections at the same place (local 0.76 behind the server, mid-jump) on a
// path that runs through a row of dark oak trapdoors at the feet's level round a raised bed (the trapdoors' states are
// not in the map cache: each kind is laid here). The layout, from the Realm's map (floor at feet - 1):
//   x 0..4, z 0..10: grass; a path at x 3 from z 1 to z 3, then x 3 runs on south past the bed to z 10
//   the bed: grass blocks at the feet's level at x 4, z 4..6; trapdoors at x 3, z 4..6 (beside the bed, in the path's
//   column) and at x 4, z 3 and z 7 (its ends); a wall of stone bricks at x 5, z 0..8
// The bot walks from x 4 z 2 (the door's outside) to x 3 z 10, twice per kind (from the centre and 0.02 off it, as on
// the Realm), and the walk's corrections are counted. Kinds: planter (open, the panels against the bed), outward (open,
// the panels away from it), closed bottom, closed top. NAV_TRACE=1 prints the body's ticks of a walk with corrections.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E, MOVE_CONTAINER, buildLayout, connectBot, describeCorrections, disconnectBot, fmt, teleport, truthDiff, type MoveBot } from './move-truth.ts';
import { privateOrigin, type Fill, type Layout } from './nav-worlds.ts';
import { consoleCommand } from './skills-truth.ts';

const TRACE = process.env.NAV_TRACE === '1';
const f = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, block: string): Fill => ({ from: { x: x1, y: y1, z: z1 }, to: { x: x2, y: y2, z: z2 }, block });

describe.skipIf(!E2E)('@bds nav: a walk past a planter of trapdoors (bds-move, Track RF35)', () => {
  let bot: MoveBot;
  const summary: string[] = [];
  const o = privateOrigin();
  const flat = (x1: number, z1: number, x2: number, z2: number): Fill[] => [f(x1, -64, z1, x2, -64, z2, 'bedrock'), f(x1, -63, z1, x2, -62, z2, 'dirt'), f(x1, -61, z1, x2, -61, z2, 'grass_block'), f(x1, -60, z1, x2, -50, z2, 'air')];
  const at = (x: number, y: number, z: number): Vec3 => ({ x: o.x + x, y, z: o.z + z });
  const fills: Fill[] = [
    ...flat(o.x - 4, o.z - 4, o.x + 10, o.z + 14),
    f(o.x + 3, -61, o.z + 1, o.x + 3, -61, o.z + 3, 'grass_path'),
    f(o.x + 4, -61, o.z + 1, o.x + 4, -61, o.z + 2, 'grass_path'),
    f(o.x + 4, -60, o.z + 4, o.x + 4, -60, o.z + 6, 'grass_block'),
    f(o.x + 5, -60, o.z, o.x + 5, -59, o.z + 8, 'stone_bricks'),
  ];
  const layout: Layout = { name: 'planter', anchor: { x: o.x + 1.5, y: -60, z: o.z + 12.5 }, fills };
  /** the trapdoors: [cell, its panel against the bed (direction 0..3: x 0 / x 1 / z 0 / z 1), away from it]. */
  const doors: [Vec3, number, number][] = [
    [at(3, -60, 4), 1, 0],
    [at(3, -60, 5), 1, 0],
    [at(3, -60, 6), 1, 0],
    [at(4, -60, 3), 3, 2],
    [at(4, -60, 7), 2, 3],
  ];

  async function lay(kind: 'planter' | 'outward' | 'bottom' | 'top'): Promise<void> {
    for (const [p, toBed, away] of doors) {
      const open = kind === 'planter' || kind === 'outward';
      const dir = kind === 'outward' ? away : toBed;
      await consoleCommand(MOVE_CONTAINER, 'setblock', String(p.x), String(p.y), String(p.z), 'dark_oak_trapdoor', `["direction"=${dir},"open_bit"=${open},"upside_down_bit"=${kind === 'top'}]`);
    }
    const last = doors.at(-1)![0];
    const t0 = performance.now();
    while (performance.now() - t0 < 5000) {
      const b = bot.world.blockAt(last);
      if (b?.name === 'dark_oak_trapdoor' && Number(b.states.upside_down_bit) === (kind === 'top' ? 1 : 0) && Number(b.states.open_bit) === (kind === 'planter' || kind === 'outward' ? 1 : 0)) return;
      await bot.loop.waitTicks(1);
    }
    throw new Error(`trapdoors (${kind}) not seen`);
  }

  beforeAll(async () => {
    bot = await connectBot('NavPlanter');
    await buildLayout(bot, layout);
    await bot.loop.waitTicks(10);
  }, 240_000);

  afterAll(async () => {
    console.log(`[nav-planter e2e] area ${o.x},${o.z}\n  ${summary.join('\n  ')}`);
    try {
      if (bot) {
        await teleport(bot, layout.anchor);
        for (const fl of flat(o.x - 4, o.z - 4, o.x + 10, o.z + 14)) await bot.truth.fill(fl.from, fl.to, fl.block);
      }
    } finally {
      await disconnectBot(bot);
    }
  }, 120_000);

  async function walk(label: string, from: Vec3, goal: Vec3) {
    await teleport(bot, from, 90);
    await bot.loop.waitTicks(5);
    const before = bot.corrections.length;
    const trace: string[] = [];
    const offTrace = bot.loop.onBeforeStep((tick, s) => {
      if (TRACE) queueMicrotask(() => trace.push(`tick ${tick} p ${fmt(s.pos)} v ${fmt(s.vel)} g ${s.onGround} ch ${s.collidedHorizontally} | ${JSON.stringify(bot.loop.command)}`));
    });
    const plan = bot.skills.nav.plan({ type: 'block', p: goal }, from);
    const res = await bot.skills.goto({ type: 'block', p: goal }, { timeoutTicks: 600 });
    await bot.loop.waitTicks(10);
    offTrace();
    const got = bot.corrections.slice(before);
    if (TRACE && got.length) console.log(`[nav-planter trace] ${label}\n${trace.join('\n')}`);
    const rep = bot.skills.status().lastGoto!;
    const td = await truthDiff(bot);
    const m = plan ? plan.path.map((n) => `${n.move}@${n.x - o.x},${n.z - o.z}`) : [];
    const line = `${label}: ${res.ok ? 'ok' : JSON.stringify(res)} in ${rep.ticks} ticks, plan ${plan?.status ?? 'none'} (${m.join(' ')}), ${got.length} correction(s), end ${fmt(td.local)}, truth diff ${td.diff.toFixed(4)}${describeCorrections(got)}`;
    summary.push(line);
    return { res, got, line };
  }

  for (const kind of ['planter', 'outward', 'bottom', 'top'] as const) {
    it(`${kind}: past the bed along its trapdoors, no move correction`, async () => {
      await lay(kind);
      const goal = at(3, -60, 10);
      const a = await walk(`${kind} from the centre`, { x: o.x + 4.5, y: -60, z: o.z + 2.5 }, goal);
      const b = await walk(`${kind} 0.02 off the centre`, { x: o.x + 4.52, y: -60, z: o.z + 2.48 }, goal);
      expect(a.res, a.line).toEqual({ ok: true });
      expect(b.res, b.line).toEqual({ ok: true });
      expect(a.got.length + b.got.length, `${a.line}\n${b.line}`).toBe(0);
    }, 180_000);
  }
});
