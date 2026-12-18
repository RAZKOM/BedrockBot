// e2e (tag @bds), Track RF33 (docs/dev/pve.md "The seal-in"): Realm check 33's shell fault on bds-nether. The bot walls
// itself in in the Nether (the flee's own seal, cobblestone), is hurt so the shell holds it, and is taken by a
// cross-dimension teleport to an overworld cell with a barrel on every side (feet and head). There the server heals it to
// full with nothing near: before, the shell's opening dug the side away from the threats where the body stood, whatever
// was there (RC33: the owner's barrel at home, 14 s after the teleport); now the shell is left behind at the teleport and
// nothing is dug.
// Env: NETHER_BDS_HOST / NETHER_BDS_PORT / NETHER_BDS_CONTAINER (nether-truth.ts), NETHER_VERBOSE=1, RF33_OUT (a file the
// notes are appended to).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import type { PveController } from '../../src/tasks/pve.ts';
import { dfill, dimTeleport, E2E, netherCmd, prepareServer, privateArea, sleep, startNetherBot, truthRetry, until, type NetherBot } from './nether-truth.ts';

interface TruthBlock {
  typeId: string;
}
interface FleeView {
  ep?: { phase?: string; shell?: { placed?: unknown[] } };
}

describe.skipIf(!E2E)('@bds RF33: a shell sealed in the Nether is left behind at a teleport home, nothing dug there', () => {
  const notes: string[] = [];
  let bot: NetherBot | undefined;
  let area: { x: number; z: number };
  const OY = 150;
  const NY = 100;

  const block = async (b: NetherBot, p: Vec3): Promise<string> => (await truthRetry<TruthBlock>(b, 'block', [p.x, p.y, p.z])).typeId.replace(/^minecraft:/, '');
  const sides = (c: Vec3): Vec3[] => [0, 1].flatMap((dy) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: c.x + dx!, y: c.y + dy, z: c.z + dz! })));

  beforeAll(async () => {
    await prepareServer();
    area = privateArea();
    bot = await startNetherBot('RF33S');
    const b = bot;
    // the overworld landing: a stone floor, air, and a barrel on each side of the landing cell (feet and head)
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: OY + 2, z: area.z + 0.5 }, 0).catch(() => undefined);
    await truthRetry(b, 'fill', [area.x - 8, OY - 1, area.z - 8, area.x + 8, OY - 1, area.z + 8, 'stone']);
    await truthRetry(b, 'fill', [area.x - 8, OY, area.z - 8, area.x + 8, OY + 6, area.z + 8, 'air']);
    const land = { x: area.x, y: OY, z: area.z };
    for (const p of sides(land)) await truthRetry(b, 'set', [p.x, p.y, p.z, 'barrel']);
    notes.push(`area ${area.x} ${area.z}`);
  }, 240_000);

  afterAll(async () => {
    console.log(`[rf33-shell] ${notes.join('\n[rf33-shell] ')}`);
    if (process.env.RF33_OUT) appendFileSync(process.env.RF33_OUT, `${new Date().toISOString()} [rf33-shell] ${notes.join('\n[rf33-shell] ')}\n`);
    if (bot) (bot.task.pve as unknown as PveController).settings.set('sealIn', false);
    await bot?.stop();
  }, 60_000);

  it('sealed in the Nether, teleported home beside 8 barrels, healed: the 8 barrels stay, the shell left behind', async () => {
    const b = bot!;
    const pve = b.task.pve as unknown as PveController;
    const flee = pve.fleeProcess as unknown as FleeView;
    // a room of netherrack in the Nether, the bot on its floor
    const n = { x: area.x, y: NY, z: area.z };
    await dimTeleport(b, 'nether', { x: n.x + 0.5, y: NY, z: n.z + 0.5 }, 0).catch(() => undefined);
    await dfill(b, 'nether', { x: n.x - 7, y: NY - 2, z: n.z - 7 }, { x: n.x + 7, y: NY + 8, z: n.z + 7 }, 'netherrack');
    await dfill(b, 'nether', { x: n.x - 6, y: NY, z: n.z - 6 }, { x: n.x + 6, y: NY + 6, z: n.z + 6 }, 'air');
    await dimTeleport(b, 'nether', { x: n.x + 0.5, y: NY, z: n.z + 0.5 }, 0);
    await netherCmd('clear', b.name);
    await netherCmd('give', b.name, 'cobblestone', '32');
    await netherCmd('give', b.name, 'bread', '8');
    await until(() => (b.built.mobility!.world.inventory.count('cobblestone') >= 32 ? true : undefined), 10_000, 'the cobblestone');
    pve.settings.set('sealIn', true);
    await sleep(1000);
    // the flee's own seal-in (as a critical moment starts it): the episode in the `seal` phase, the process seals
    const me = b.task.position()!;
    (flee as unknown as { ep: unknown }).ep = { why: 'low', from: 'minecraft:zombie', start: { ...me }, startAt: performance.now(), phase: 'seal', dest: undefined, safeSince: undefined, planAt: 0, goalKey: '', bites: 0, stallUntil: 0, cornered: false, planNearest: Infinity, panics: 0, caughtSince: undefined };
    await until(() => (flee.ep?.phase === 'sealed' ? true : undefined), 30_000, 'the shell sealed');
    const placed = flee.ep?.shell?.placed?.length ?? 0;
    notes.push(`sealed in the Nether: ${placed} placed; ${b.logs.filter((l) => l.includes('floor: seal')).slice(-2).join(' | ')}`);
    expect(placed).toBeGreaterThanOrEqual(8);
    // hurt, so the shell holds the body (healing under the carry-on mark)
    await netherCmd('damage', b.name, '12');
    await sleep(2500);
    expect(flee.ep?.phase).toBe('sealed');
    const from = b.logs.length;
    // the teleport home (the check's /execute in overworld run tp), then healed to full with nothing near
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: OY, z: area.z + 0.5 }, 0);
    await netherCmd('effect', b.name, 'instant_health', '1', '10', 'true');
    await sleep(15_000);
    const land = { x: area.x, y: OY, z: area.z };
    const after = await Promise.all(sides(land).map((p) => block(b, p)));
    const lines = b.logs.slice(from).filter((l) => /floor: |shell/.test(l));
    notes.push(`after the teleport home: ${after.join(', ')}; phase ${flee.ep?.phase ?? 'none'}; ${lines.slice(0, 6).join(' | ')}`);
    expect(after.filter((x) => x === 'barrel')).toHaveLength(8);
    expect(lines.some((l) => l.includes('the shell is left behind (in another dimension now)'))).toBe(true);
    expect(flee.ep).toBeUndefined();
  }, 240_000);
});
