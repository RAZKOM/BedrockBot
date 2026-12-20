// e2e (tag @bds), Track RF53 (Realm check 49), docs/movement.md (doors), docs/home.md: on bds-home (flat, peaceful,
// truth pack), one afk-task bot in its own random area, home set where it stands, autoUnload off.
//   door   a room floored with oak planks 3 round home, stone walls 3 high round it and one closed spruce door in its south
//          wall; the bot carries 9 iron ingots and a crafting table, `closeDoors` on: `!craft iron_block 1` finds no
//          natural cell by the feet, walks out by the door to the grass past the wall for the table and closes the door
//          behind it (on 1b9f700f the crafter's walk passed no closeDoors: the door left open, as on the Realm)
//   path   the home point is the cell over a grass path (as `!home set 20222 95 -471` on the Realm, the feet 94.94): the
//          idle walk home (pve.returnHome) arrives on the path (on 1b9f700f: `no way ... (0 cells it could be reached
//          from)`, unreachable one block off); `!home go`'s walk the same
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds home: Realm check 49 (Track RF53)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const DOOR = at(0, 4);
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const fill = (a: Vec3, b: Vec3, block: string): Promise<unknown> => truthLoaded(bot!.truth, 'fill', [a.x, a.y, a.z, b.x, b.y, b.z, block]);
  const grass = (): Promise<unknown> => fill(at(-12, -12, -1), at(12, 12, -1), 'grass_block');
  const home = async (b: HomeBot): Promise<void> => {
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await b.built.mobility!.loop.waitTicks(10);
  };
  const inv = (b: HomeBot) => b.built.mobility!.world.inventory;
  const bit = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';
  const doorOpen = async (): Promise<boolean> => bit((await truthLoaded<{ states?: Record<string, unknown> }>(bot!.truth, 'block', [DOOR.x, DOOR.y, DOOR.z])).states?.open_bit);

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf53');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await home(b);
    await clearAreaHome(b.truth, c, 14, 5);
    await home(b);
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await homeCmd('time', 'set', 'noon');
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.cleanup().catch(() => undefined);
      await clearAreaHome(bot.truth, c, 14, 5).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf53-home e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  const run = async (b: HomeBot, cmd: string, end: (s: string) => boolean, ms = 180_000): Promise<string> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(cmd);
    const line = await b.reply(end, from, ms);
    await sleep(300);
    notes.push(`${cmd} -> ${b.said.slice(from).join(' | ')} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return line;
  };
  const kit = async (b: HomeBot, items: [string, number][]): Promise<void> => {
    await b.truth.ok('clear', [b.name]);
    for (const [name, n] of items) await b.truth.ok('give', [b.name, name, n]);
    await until(() => (items.every(([name, n]) => inv(b).count(name) === n) && inv(b).slots.slice(0, 36).filter(Boolean).length === items.length ? true : undefined), 10_000, 'the kit in the model');
  };

  it("door: the crafter's walk out of a walled room by its door, for a table cell on the grass, closes the door behind it", async () => {
    const b = bot!;
    await grass();
    await fill(at(-4, -4), at(4, 4, 2), 'stone');
    await fill(at(-3, -3), at(3, 3, 2), 'air');
    await fill(at(-3, -3, -1), at(3, 3, -1), 'oak_planks');
    await truthLoaded(b.truth, 'door', [DOOR.x, DOOR.y, DOOR.z, 'spruce_door', 'west']);
    expect(await doorOpen()).toBe(false);
    await home(b);
    b.settings.set('closeDoors', 'on');
    await kit(b, [['iron_ingot', 9], ['crafting_table', 1]]);
    // the door seen open in the model during the job (the walk went through it)
    let seenOpen = false;
    const watch = setInterval(() => {
      if (bit(b.built.mobility!.world.blockAt(DOOR)?.states.open_bit)) seenOpen = true;
    }, 50);
    const logFrom = b.logs.length;
    let end: string;
    try {
      end = await run(b, '!craft iron_block 1', (s) => /^crafted |^craft: (made no|stopped)/.test(s), 120_000);
    } finally {
      clearInterval(watch);
    }
    const why = b.logs.slice(logFrom).filter((l) => /natural ground|crafting table placed|picked up/.test(l));
    notes.push(`door log: ${why.join(' | ')}`);
    expect(end).toMatch(/^crafted 1 iron_block \(9 iron_ingot used\) in [\d.]+ s/);
    expect(why.some((l) => l.includes('no free cell next to the bot on natural ground: the table went'))).toBe(true);
    expect(seenOpen).toBe(true);
    await sleep(1000);
    const open = await doorOpen();
    notes.push(`door ${DOOR.x} ${DOOR.y} ${DOOR.z} after the craft: ${open ? 'OPEN' : 'closed'}; the bot at ${JSON.stringify(b.built.mobility!.loop.state.pos)}`);
    expect(open).toBe(false);
    expect(inv(b).count('crafting_table')).toBe(1);
    b.settings.set('closeDoors', 'off');
    await fill(at(-4, -4), at(4, 4, 2), 'air');
    await grass();
  }, 240_000);

  it("path: the walk home to a home point over a grass path arrives on the path; `!home go`'s walk too", async () => {
    const b = bot!;
    await grass();
    await homeCmd('setblock', String(c.x), String(F - 1), String(c.z), 'grass_path');
    // the cell over the path, as `!home set 20222 95 -471` on the Realm
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await teleport(b, { x: c.x + 12.5, y: F, z: c.z + 0.5 });
    await b.built.mobility!.loop.waitTicks(20);
    const t0 = Date.now();
    const logFrom = b.logs.length;
    const r = await b.task.pve!.returnHome('idle after craft', { timeoutTicks: 2400 });
    const p = b.built.mobility!.loop.state.pos;
    notes.push(`returnHome: ${JSON.stringify(r)} in ${((Date.now() - t0) / 1000).toFixed(1)} s, at ${p.x.toFixed(2)} ${p.y.toFixed(4)} ${p.z.toFixed(2)}; ${b.logs.slice(logFrom).filter((l) => /goal's cell|unreachable|no way/.test(l)).join(' | ')}`);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(Math.hypot(p.x - (c.x + 0.5), p.z - (c.z + 0.5))).toBeLessThan(0.8);
    expect(p.y).toBeCloseTo(F - 0.0625, 2);
    await teleport(b, { x: c.x - 10.5, y: F, z: c.z + 0.5 });
    await b.built.mobility!.loop.waitTicks(20);
    // `!home go`'s walk (tasks/registry.ts: pve.walk to the home's block goal, its own process); this harness's console
    // command gets no game reply, so the walk is asked for as the command asks for it
    const go = await b.task.pve!.walk({ type: 'block', p: { x: c.x, y: F, z: c.z } }, { timeoutTicks: 6000 }, 'walking home');
    const q = b.built.mobility!.loop.state.pos;
    notes.push(`home go walk: ${JSON.stringify(go)}, at ${q.x.toFixed(2)} ${q.y.toFixed(4)} ${q.z.toFixed(2)}`);
    expect(go.ok, JSON.stringify(go)).toBe(true);
    expect(Math.hypot(q.x - (c.x + 0.5), q.z - (c.z + 0.5))).toBeLessThan(0.8);
    await homeCmd('setblock', String(c.x), String(F - 1), String(c.z), 'grass_block');
    b.task.home!.set({ x: c.x, y: F, z: c.z });
  }, 240_000);
});
