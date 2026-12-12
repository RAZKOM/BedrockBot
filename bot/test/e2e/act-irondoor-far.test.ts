// e2e (tag @bds) for Track DR2 (docs/dev/pathfinding.md "Iron doors", "A near walk has a bound") on bds-act: a roofed
// stone brick room whose only way in is an iron door in its north wall, its closed panel on the outside face.
//   - pressure plates in front of the door on both sides, and an avoidance source under the floor (on the Realm the
//     hostiles in a cave under the platform): in and out, every plan finds its way (no plan `none`), no click; once more
//     started on the outer plate itself
//   - a button only inside: the `!goto` from outside ends within a few seconds with the door's words, no click; the
//     same from inside with the button outside
// Every result is checked with truth:block / truth:pos.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { costFunction } from '../../src/skills/nav/avoidance.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { ActArea, E2E, FEET_Y, clearArea, connectActBot, prepareServer, truthLoaded, waitBlock, type ActBot, type TruthPos } from './act-truth.ts';

/** the `!goto` command's options (chat/commands-nav.ts). */
const BANG_GOTO: GotoOptions = { timeoutTicks: 2400, explain: true, beside: true, besideDig: false };

describe.skipIf(!E2E)('@bds act: an iron door room with plates, and a door that opens only from the far side (DR2)', () => {
  let bot: ActBot;
  const area = new ActArea();
  const { x0, z0 } = area;
  const notes: string[] = [];

  const door: Vec3 = { x: x0, y: FEET_Y, z: z0 };
  const outside: Vec3 = { x: x0 + 0.5, y: FEET_Y, z: z0 - 4.5 };
  const inside: Vec3 = { x: x0, y: FEET_Y, z: z0 + 3 };
  const plateOut: Vec3 = { x: x0, y: FEET_Y, z: z0 - 1 };
  const plateIn: Vec3 = { x: x0, y: FEET_Y, z: z0 + 1 };
  const buttonIn: Vec3 = { x: x0 + 1, y: FEET_Y + 1, z: z0 + 1 };
  const buttonOut: Vec3 = { x: x0 + 1, y: FEET_Y + 1, z: z0 - 1 };
  const openers = [plateOut, plateIn, buttonIn, buttonOut];

  beforeAll(async () => {
    await prepareServer();
    bot = await connectActBot('Far');
    bot.skills.nav.ironDoors = () => true;
    await bot.teleport(outside);
    await clearArea(bot.truth, x0, z0, 12);
    // the room: floor, walls and roof of stone bricks x0-4..x0+4, z0..z0+6, the inside 7 x 3 x 5
    await truthLoaded(bot.truth, 'fill', [x0 - 4, FEET_Y - 1, z0, x0 + 4, FEET_Y + 3, z0 + 6, 'stone_bricks']);
    await truthLoaded(bot.truth, 'fill', [x0 - 3, FEET_Y, z0 + 1, x0 + 3, FEET_Y + 2, z0 + 5, 'air']);
    await bot.loop.waitTicks(10);
  }, 120_000);

  afterAll(async () => {
    process.stdout.write(`[act-irondoor-far e2e] BDS ${E2E_VERSION}, area cell ${area.cell} (${x0}, ${z0})\n  ${notes.join('\n  ')}\n`);
    if (bot) bot.skills.nav.cellCost = undefined;
    await bot?.close();
  });

  /** the door shut, no opener; then the openers of this case. */
  async function setup(blocks: [Vec3, string, ...string[]][]): Promise<void> {
    for (const p of openers) await truthLoaded(bot.truth, 'setblock', [p.x, p.y, p.z, 'air']);
    await truthLoaded(bot.truth, 'door', [door.x, door.y, door.z, 'iron_door', 'west']);
    for (const [p, name, ...states] of blocks) await truthLoaded(bot.truth, 'setblock', [p.x, p.y, p.z, name, ...states]);
    expect(await waitBlock(bot, door, 'iron_door')).toBeGreaterThanOrEqual(0);
    for (const [p, name] of blocks) expect(await waitBlock(bot, p, name)).toBeGreaterThanOrEqual(0);
    await bot.loop.waitTicks(5);
  }

  async function walk(goal: Vec3, opts: GotoOptions = { timeoutTicks: 1200 }) {
    const k0 = bot.clicks();
    const t0 = performance.now();
    const r = await bot.skills.goto({ type: 'block', p: goal }, opts);
    const ms = performance.now() - t0;
    const rep = bot.skills.status().lastGoto;
    const tp = await bot.truth.ok<TruthPos>('pos', [bot.name]);
    const none = (rep?.plans ?? []).filter((p) => p.status === 'none').map((p) => `${p.reason} ${p.expanded}`);
    return { r, ms, clicks: bot.clicks() - k0, pos: tp.location, rep, none };
  }

  it('plates, a hostile under the floor: in and out at the first plan, then from the outer plate itself', async () => {
    // a source of the avoidance price 3 under the room's floor (the mobs' height window reaches it)
    bot.skills.nav.cellCost = () => costFunction([{ x: x0 + 0.5, y: FEET_Y - 3, z: z0 + 3.5, r: 4, zone: 5, flat: true }]);
    try {
      await bot.teleport(outside);
      await setup([
        [plateOut, 'stone_pressure_plate'],
        [plateIn, 'stone_pressure_plate'],
      ]);
      const inn = await walk(inside);
      expect(inn.r, JSON.stringify(inn)).toEqual({ ok: true });
      expect(inn.pos.z).toBeGreaterThan(z0 + 1);
      expect(inn.none, 'plans that found no way').toEqual([]);
      expect(inn.clicks).toBe(0);
      for (let i = 0; i < 60 && bot.skills.isOpen(door); i++) await bot.loop.waitTicks(1);
      const out = await walk({ x: x0, y: FEET_Y, z: z0 - 4 });
      expect(out.r, JSON.stringify(out)).toEqual({ ok: true });
      expect(out.pos.z).toBeLessThan(z0 - 2);
      expect(out.none, 'plans that found no way').toEqual([]);
      for (let i = 0; i < 60 && bot.skills.isOpen(door); i++) await bot.loop.waitTicks(1);
      // standing on the outer plate: pressed by the body, the door opening
      await bot.teleport({ x: plateOut.x + 0.5, y: FEET_Y, z: plateOut.z + 0.5 });
      const onPlate = await walk(inside);
      expect(onPlate.r, JSON.stringify(onPlate)).toEqual({ ok: true });
      expect(onPlate.none, 'plans that found no way').toEqual([]);
      notes.push(`plates: in ${inn.rep?.ticks} ticks (${inn.rep?.plans.length} plans), out ${out.rep?.ticks} ticks (${out.rep?.plans.length} plans), from the plate ${onPlate.rep?.ticks} ticks (${onPlate.rep?.plans.length} plans); ${inn.clicks + out.clicks + onPlate.clicks} clicks`);
    } finally {
      bot.skills.nav.cellCost = undefined;
    }
  }, 180_000);

  it('a button only inside: the `!goto` from outside says at once the door opens only from the other side', async () => {
    await bot.teleport(outside);
    await setup([[buttonIn, 'stone_button', 'facing_direction=3']]);
    const w = await walk(inside, BANG_GOTO);
    expect(w.r).toEqual({ ok: false, reason: 'unreachable', cause: 'door', note: `the iron door at ${door.x} ${door.y} ${door.z} opens only from the other side` });
    expect(w.ms).toBeLessThan(5000);
    expect(w.clicks).toBe(0);
    notes.push(`button inside only: ${w.r.ok ? 'ok' : (w.r as { note?: string }).note} in ${(w.ms / 1000).toFixed(2)} s, ${w.rep?.plans.length} plans, ${w.clicks} clicks`);
  }, 90_000);

  it('shut in: the button only outside, the `!goto` from inside says the same', async () => {
    await setup([[buttonOut, 'stone_button', 'facing_direction=2']]);
    await bot.teleport({ x: inside.x + 0.5, y: FEET_Y, z: inside.z + 0.5 });
    const w = await walk({ x: x0, y: FEET_Y, z: z0 - 4 }, BANG_GOTO);
    expect(w.r).toEqual({ ok: false, reason: 'unreachable', cause: 'door', note: `the iron door at ${door.x} ${door.y} ${door.z} opens only from the other side` });
    expect(w.ms).toBeLessThan(5000);
    notes.push(`shut in: in ${(w.ms / 1000).toFixed(2)} s, ${w.rep?.plans.length} plans`);
  }, 90_000);
});
