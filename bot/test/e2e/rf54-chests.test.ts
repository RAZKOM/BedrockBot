// e2e (tag @bds), Track RF54 (Realm check 50), docs/home.md "Walking distance to the chests": on bds-home (flat, peaceful, truth pack),
// one afk-task bot in its own random area, home set where it stands, autoUnload off.
//   wall   a storage wall two chests deep 3 north of home, 5 columns and 2 levels, stone round its back and ends: in 4
//          columns each front chest is a double chest with the one behind it (both set facing east: Bedrock pairs
//          those along z); the fifth column's back chest faces north (no pair, a single shut in behind its front chest,
//          which faces east and is a single too); `!chests scan`: the back halves are no containers of their own (on
//          523e3472 the front doubles had two chest neighbours and no partner was recorded: every back half was found,
//          probed and said `unreachable`, as about 70 of the 92 on the Realm)
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, RF54_NOTES=<file> (the notes appended).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, type HomeBot } from './home-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds home: Realm check 50 (Track RF54)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const fronts: Vec3[] = [];
  const backs: Vec3[] = [];

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf54');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 12, 5);
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    // the stone round the wall's back and ends, 3 high
    await truthLoaded(b.truth, 'fill', [c.x - 3, F, c.z - 5, c.x + 3, F + 2, c.z - 5, 'stone']);
    await truthLoaded(b.truth, 'fill', [c.x - 3, F, c.z - 5, c.x - 3, F + 2, c.z - 3, 'stone']);
    await truthLoaded(b.truth, 'fill', [c.x + 3, F, c.z - 5, c.x + 3, F + 2, c.z - 3, 'stone']);
    for (const dy of [0, 1])
      for (let dx = -2; dx <= 2; dx++) {
        const front = at(dx, -3, dy);
        const back = at(dx, -4, dy);
        // (the console's setblock: a chest set beside one of the same facing pairs with it, as a player's placing)
        await homeCmd('setblock', String(back.x), String(back.y), String(back.z), 'chest', `["minecraft:cardinal_direction"="${dx === 2 ? 'north' : 'east'}"]`);
        await homeCmd('setblock', String(front.x), String(front.y), String(front.z), 'chest', '["minecraft:cardinal_direction"="east"]');
        fronts.push(front);
        backs.push(back);
      }
    await b.truth.chestPut(at(0, -3), 'cobblestone', 10);
    await b.built.mobility!.loop.waitTicks(20);
    b.task.home!.set({ x: c.x, y: F, z: c.z });
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [c.x, F, c.z - 3, 'clear']).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 12, 5).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf54-chests e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
    if (process.env.RF54_NOTES) appendFileSync(process.env.RF54_NOTES, `[rf54-chests e2e] ${new Date().toISOString()}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  it('wall: a double chest paired front to back is one container; only the single shut in behind is unreachable', async () => {
    const b = bot!;
    const world = b.built.mobility!.world;
    const sizes = await Promise.all(fronts.map(async (p) => (await b.truth.box(p)).size));
    notes.push(`truth sizes (front, level 0 then 1, x -2..2): ${sizes.join(' ')}`);
    const be = world.blockEntityAt(at(0, -3));
    notes.push(`block entity at the middle front chest: ${JSON.stringify(be)}`);
    expect(sizes).toEqual([54, 54, 54, 54, 27, 54, 54, 54, 54, 27]);
    expect([Number(be?.pairx), Number(be?.pairz)]).toEqual([c.x, c.z - 4]);
    const from = b.said.length;
    await b.command('!chests scan');
    const end = await b.reply((s) => /^chests: \d+ within /.test(s), from, 180_000);
    notes.push(`scan: ${end}`);
    notes.push(`said: ${b.said.slice(from).join(' | ')}`);
    // 8 doubles, 2 front singles, 2 back singles = 12 containers; the 2 back singles have no way to them
    expect(end).toMatch(/^chests: 12 within \d+ blocks, 10 reachable within \d+ path blocks, read 10, 2 unreachable/);
    const mem = b.home.memory();
    const mid = mem.get(at(0, -3));
    notes.push(`middle record: size ${mid?.size} contents ${JSON.stringify(mid?.contents)} partner ${JSON.stringify(mid?.partner)}`);
    expect(mid).toMatchObject({ size: 54, contents: { cobblestone: 10 }, partner: at(0, -4) });
    for (const [i, p] of backs.entries()) {
      if (i % 5 === 4) expect(mem.get(p)?.unreachable, `${p.x} ${p.y} ${p.z}`).toBeTruthy();
      else expect(mem.get(p), `${p.x} ${p.y} ${p.z}`).toBeUndefined();
    }
  }, 240_000);
});
