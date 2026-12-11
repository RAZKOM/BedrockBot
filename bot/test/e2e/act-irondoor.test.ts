// e2e (tag @bds) for walks through iron doors with their own openers (Track DR1, docs/dev/pathfinding.md "Iron
// doors") on bds-act: a stone room whose only way in is an iron door in its south wall.
//   - a stone button, a wooden button beside the door outside: pressed, walked through at once; the time from the
//     door opening (as the bot sees it) to the body clear of the door's cells against the pulse
//   - a lever outside: flipped on, walked through, flipped back from inside (the door shut again)
//   - pressure plates in front of the door on both sides: in over the outer one, out over the inner one, no click
//   - a button only inside: a wall from outside (unreachable), no click
// Every result is checked with truth:block / truth:pos; corrections are counted.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { ActArea, E2E, FEET_Y, bit, clearArea, connectActBot, prepareServer, stats, truthLoaded, waitBlock, type ActBot, type TruthPos } from './act-truth.ts';

/** DR1_TRACE=1: the body and the keys per tick from the door opening to the body clear of it. */
const TRACE = process.env.DR1_TRACE === '1';

describe.skipIf(!E2E)('@bds act: walks through iron doors with their button, lever or plate (DR1)', () => {
  let bot: ActBot;
  const area = new ActArea();
  const { x0, z0 } = area;
  const notes: string[] = [];
  const margins: number[] = [];

  const door: Vec3 = { x: x0, y: FEET_Y, z: z0 };
  const outside: Vec3 = { x: x0 + 0.5, y: FEET_Y, z: z0 + 4.5 };
  const inside: Vec3 = { x: x0, y: FEET_Y, z: z0 - 4 };
  const buttonOut: Vec3 = { x: x0 + 1, y: FEET_Y + 1, z: z0 + 1 };
  const buttonIn: Vec3 = { x: x0 + 1, y: FEET_Y + 1, z: z0 - 1 };
  const leverOut: Vec3 = { x: x0 - 1, y: FEET_Y, z: z0 + 1 };
  const plateOut: Vec3 = { x: x0, y: FEET_Y, z: z0 + 1 };
  const plateIn: Vec3 = { x: x0, y: FEET_Y, z: z0 - 1 };
  const openers = [buttonOut, buttonIn, leverOut, plateOut, plateIn];

  beforeAll(async () => {
    await prepareServer();
    bot = await connectActBot('Iron');
    bot.skills.nav.ironDoors = () => true;
    await bot.teleport(outside);
    await clearArea(bot.truth, x0, z0, 12);
    // a closed stone room (walls 3 high) x0-4..x0+4, z0-7..z0 with the iron door in its south wall
    await truthLoaded(bot.truth, 'fill', [x0 - 4, FEET_Y, z0 - 7, x0 + 4, FEET_Y + 2, z0, 'stone']);
    await truthLoaded(bot.truth, 'fill', [x0 - 3, FEET_Y, z0 - 6, x0 + 3, FEET_Y + 2, z0 - 1, 'air']);
    await bot.loop.waitTicks(10);
  }, 120_000);

  afterAll(async () => {
    process.stdout.write(`[act-irondoor e2e] BDS ${E2E_VERSION}, area cell ${area.cell} (${x0}, ${z0})\n  margins (ticks from the body clear of the door to the door shut): ${stats(margins)}\n  ${notes.join('\n  ')}\n`);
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

  /** the body's box (0.6 wide) overlaps the door's column. */
  const inDoor = (p: Vec3) => Math.abs(p.x - (door.x + 0.5)) < 0.8 && Math.abs(p.z - (door.z + 0.5)) < 0.8;

  /** a goto with a per-tick watch of the door (as the bot sees it) and the body. */
  async function walk(goal: Vec3) {
    const c0 = bot.corrections.length;
    const k0 = bot.clicks();
    const res = bot.skills.goto({ type: 'block', p: goal }, { timeoutTicks: 1200 });
    let t = 0;
    let opened = -1;
    let entered = -1;
    let clear = -1;
    let shut = -1;
    let shutOnBody = 0;
    const trace: string[] = [];
    let done = false;
    void res.then(() => (done = true));
    while (!done && t < 1400) {
      await bot.loop.waitTicks(1);
      t++;
      const open = bot.skills.isOpen(door) === true;
      const pos = bot.loop.state.pos;
      if (TRACE && opened >= 0 && clear < 0) {
        const c = bot.loop.command;
        trace.push(`${t}:z${(pos.z - z0).toFixed(2)} f${c.forward} s${c.sprint ? 1 : 0} y${c.yaw.toFixed(0)} v${Math.hypot(bot.loop.state.vel.x, bot.loop.state.vel.z).toFixed(3)}`);
      }
      if (open && opened < 0) opened = t;
      // clear: the body went into the door's column and out of it again
      if (opened >= 0 && entered < 0 && inDoor(pos)) entered = t;
      if (entered >= 0 && clear < 0 && !inDoor(pos)) clear = t;
      if (opened >= 0 && !open && shut < 0) shut = t;
      if (opened >= 0 && !open && inDoor(pos)) shutOnBody++;
    }
    const r = await res;
    // the door shuts after the walk for a pulse: watch on for it
    for (let i = 0; i < 60 && opened >= 0 && shut < 0; i++) {
      await bot.loop.waitTicks(1);
      t++;
      if (bot.skills.isOpen(door) !== true) shut = t;
    }
    const tp = await bot.truth.ok<TruthPos>('pos', [bot.name]);
    if (TRACE) notes.push(`trace: ${trace.join(' ')}`);
    return { r, opened, entered, clear, shut, shutOnBody, corrections: bot.corrections.length - c0, clicks: bot.clicks() - k0, pos: tp.location, rep: bot.skills.status().lastGoto };
  }

  for (const [name, pulse] of [
    ['stone_button', 20],
    ['wooden_button', 30],
  ] as const) {
    it(`a ${name} outside: pressed, through at once, clear of the door before it shuts (pulse ${pulse} ticks)`, async () => {
      await bot.teleport(outside);
      await setup([[buttonOut, name, 'facing_direction=3']]);
      const w = await walk(inside);
      expect(w.r, JSON.stringify(w)).toEqual({ ok: true });
      expect(w.pos.z).toBeLessThan(z0 - 1);
      expect(w.opened).toBeGreaterThan(0);
      expect(w.clear).toBeGreaterThan(w.opened);
      expect(w.shut, 'the pulse ended').toBeGreaterThan(w.clear);
      expect(w.shutOnBody).toBe(0);
      expect(bit((await bot.block(door)).states.open_bit)).toBe(false);
      margins.push(w.shut - w.clear);
      notes.push(`${name}: opened at ${w.opened}, in the doorway at ${w.entered}, clear at ${w.clear}, shut at ${w.shut} (open ${w.shut - w.opened} of ${pulse}, margin ${w.shut - w.clear}); ${w.clicks} click(s), ${w.corrections} correction(s), goto ${w.rep?.ticks} ticks`);
      expect(w.corrections).toBe(0);
    }, 90_000);
  }

  it('a lever outside: flipped on, walked through, flipped back from inside', async () => {
    await bot.teleport(outside);
    await setup([[leverOut, 'lever', 'lever_direction=south']]);
    const w = await walk(inside);
    expect(w.r, JSON.stringify(w)).toEqual({ ok: true });
    expect(w.pos.z).toBeLessThan(z0 - 1);
    expect(bit((await bot.block(leverOut)).states.open_bit), 'the lever back off').toBe(false);
    expect(bit((await bot.block(door)).states.open_bit)).toBe(false);
    expect(w.rep?.actions).toMatchObject({ use: 1, close: 1, failed: 0 });
    notes.push(`lever: opened at ${w.opened}, in the doorway at ${w.entered}, clear at ${w.clear}, shut (flipped back) at ${w.shut}; ${w.clicks} click(s), ${w.corrections} correction(s), goto ${w.rep?.ticks} ticks`);
    expect(w.corrections).toBe(0);
  }, 90_000);

  it('pressure plates: in over the outer one, out over the inner one, no click', async () => {
    await bot.teleport(outside);
    await setup([
      [plateOut, 'stone_pressure_plate'],
      [plateIn, 'stone_pressure_plate'],
    ]);
    const inn = await walk(inside);
    expect(inn.r, JSON.stringify(inn)).toEqual({ ok: true });
    expect(inn.pos.z).toBeLessThan(z0 - 1);
    expect(inn.clicks).toBe(0);
    expect(inn.shutOnBody).toBe(0);
    for (let i = 0; i < 60 && bot.skills.isOpen(door); i++) await bot.loop.waitTicks(1);
    const out = await walk({ x: x0, y: FEET_Y, z: z0 + 4 });
    expect(out.r, JSON.stringify(out)).toEqual({ ok: true });
    expect(out.pos.z).toBeGreaterThan(z0 + 3);
    expect(out.clicks).toBe(0);
    expect(out.shutOnBody).toBe(0);
    notes.push(`plates: in opened at ${inn.opened}, clear at ${inn.clear}, shut at ${inn.shut}; out opened at ${out.opened}, clear at ${out.clear}, shut at ${out.shut}; corrections ${inn.corrections} + ${out.corrections}`);
  }, 120_000);

  it('a button only inside: a wall from outside, unreachable, no click', async () => {
    await bot.teleport(outside);
    await setup([[buttonIn, 'stone_button', 'facing_direction=2']]);
    const w = await walk(inside);
    expect(w.r).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(w.clicks).toBe(0);
    expect(w.opened).toBe(-1);
    notes.push(`button inside only: ${w.r.ok ? 'ok' : w.r.reason}, ${w.clicks} clicks`);
  }, 90_000);

  it('an iron trapdoor over a ladder with its lever beside it: down from the roof and up again, the lever flipped back each time', async () => {
    // a closed room (x xh-3..xh+3, z zh-3..zh+3, y -60..-55) under a stone roof at -54; a ladder on its north wall up
    // to the roof's hole at (xh, -54, zh-3), the iron trapdoor on it in the roof's walking layer, the lever beside it
    const xh = x0 + 18;
    const zh = z0 - 14;
    const hatch = { x: xh, y: FEET_Y + 7, z: zh - 3 };
    const lever = { x: xh + 1, y: FEET_Y + 7, z: zh - 3 };
    const roof = { x: xh + 2, y: FEET_Y + 7, z: zh + 2 };
    const room = { x: xh + 2, y: FEET_Y, z: zh + 2 };
    await clearArea(bot.truth, xh, zh, 6, 10);
    await truthLoaded(bot.truth, 'fill', [xh - 4, FEET_Y, zh - 4, xh + 4, FEET_Y + 6, zh + 4, 'stone']);
    await truthLoaded(bot.truth, 'fill', [xh - 3, FEET_Y, zh - 3, xh + 3, FEET_Y + 5, zh + 3, 'air']);
    for (let y = FEET_Y; y <= FEET_Y + 6; y++) await truthLoaded(bot.truth, 'setblock', [xh, y, zh - 3, 'ladder', 'facing_direction=3']);
    await truthLoaded(bot.truth, 'setblock', [hatch.x, hatch.y, hatch.z, 'iron_trapdoor', 'direction=3']);
    await truthLoaded(bot.truth, 'setblock', [lever.x, lever.y, lever.z, 'lever', 'lever_direction=up_east_west']);
    expect(await waitBlock(bot, lever, 'lever')).toBeGreaterThanOrEqual(0);
    await bot.teleport({ x: roof.x + 0.5, y: roof.y, z: roof.z + 0.5 });
    const k0 = bot.clicks();
    const c0 = bot.corrections.length;
    const down = await bot.skills.goto({ type: 'block', p: room }, { timeoutTicks: 1200 });
    const downTicks = bot.skills.status().lastGoto?.ticks;
    expect(down, 'down through the hatch').toEqual({ ok: true });
    expect((await bot.truth.ok<TruthPos>('pos', [bot.name])).location.y).toBeLessThan(FEET_Y + 0.5);
    expect(bit((await bot.block(lever)).states.open_bit), 'the lever back off').toBe(false);
    expect(bit((await bot.block(hatch)).states.open_bit)).toBe(false);
    const up = await bot.skills.goto({ type: 'block', p: roof }, { timeoutTicks: 1200 });
    const upTicks = bot.skills.status().lastGoto?.ticks;
    expect(up, 'up through the hatch').toEqual({ ok: true });
    expect((await bot.truth.ok<TruthPos>('pos', [bot.name])).location.y).toBeGreaterThan(FEET_Y + 6.5);
    expect(bit((await bot.block(lever)).states.open_bit), 'the lever back off').toBe(false);
    expect(bit((await bot.block(hatch)).states.open_bit)).toBe(false);
    notes.push(`hatch: down ${downTicks} ticks, up ${upTicks} ticks, ${bot.clicks() - k0} clicks, ${bot.corrections.length - c0} correction(s)`);
  }, 120_000);
});

