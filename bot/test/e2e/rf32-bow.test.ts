// e2e (tag @bds), Track RF32 (docs/dev/pve.md "A fight never digs"): Realm check 32 saw the bow's walk to a place with
// a line to a skeleton go `shut in ... digging out, up to 128 natural blocks`: 11 stone tunnelled through caves and a
// hole cut in the grass, the bot off the job's site. On bds-pve (flat, midnight, no natural spawns), the whole bot
// (guard on, `mobBow` on, `digWay` on as by default):
//   pit   the bot on the floor of an open pit 3 x 3, 3 deep, in a block of stone 21 x 21; a skeleton held on the block's
//         top 9 off (slowness), no line from the pit's floor; the rim is a place with a line the bow may pick (it
//         looks 3 up and down), and no walk reaches it without digging. For 40 s: every stone cell of the block read from the bot's
//         world model before and after, the bot's walk lines that dig (`no way without digging`, `shut in`), and where
//         the bot ends. A fight never digs: no cell of the block may go and the bot stays in the pit. It reads only what
//         the base source has too, so it measures the code before and after the same way.
// Env: PVE_BDS_HOST / PVE_BDS_PORT / PVE_BDS_CONTAINER (pve-truth.ts), PVE_VERBOSE=1, RF32_BOW_OUT (a file the line is
// appended to).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { centre, cleanSpot, E2E, FEET_Y, fill, prepareServer, privateArea, sleep, startPveBot, teleport, until, type PveBot } from './pve-truth.ts';

const OUT = process.env.RF32_BOW_OUT;

describe.skipIf(!E2E)('@bds RF32: a fight never digs (the bow from a pit)', () => {
  let bot: PveBot | undefined;
  const lines: string[] = [];
  const area = privateArea();

  beforeAll(async () => {
    await prepareServer();
    bot = await startPveBot('RF32B', {}, { lines });
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.cleanup().catch(() => undefined);
      await bot.stop();
    }
  }, 60_000);

  it('pit: a skeleton on the rim 9 off, no line from the floor: no block dug, the bot stays in the pit', async () => {
    const b = bot!;
    const c = centre({ x: area.x, y: FEET_Y, z: area.z });
    await teleport(b, c);
    await cleanSpot(b, c, { r: 14, up: 10, entities: 40 });
    const sx = Math.floor(c.x);
    const sz = Math.floor(c.z);
    const lo = { x: sx - 10, y: FEET_Y, z: sz - 10 };
    const hi = { x: sx + 10, y: FEET_Y + 2, z: sz + 10 };
    await fill(b, lo, hi, 'stone');
    await fill(b, { x: sx - 1, y: FEET_Y, z: sz - 1 }, { x: sx + 1, y: FEET_Y + 2, z: sz + 1 }, 'air');
    await teleport(b, c);
    await b.truth.ok('clear', [b.name]);
    for (const [it, n] of [['iron_sword', 1], ['bow', 1], ['arrow', 64], ['cobblestone', 32]] as const) await b.truth.ok('give', [b.name, it, n]);
    const inv = b.built.mobility!.world.inventory;
    await until(() => (['bow', 'arrow'].every((n) => inv.slots.some((s) => s?.name === n)) ? true : undefined), 8_000, 'the kit');
    await b.truth.effect(b.name, 'resistance', 120, 4).catch(() => undefined);
    await b.truth.setHealth(b.name, 20);
    await sleep(1500);
    const world = b.built.mobility!.world;
    const stoneCells = (): Vec3[] => {
      const out: Vec3[] = [];
      for (let x = lo.x; x <= hi.x; x++)
        for (let y = lo.y; y <= hi.y; y++)
          for (let z = lo.z; z <= hi.z; z++) {
            if (Math.abs(x - sx) <= 1 && Math.abs(z - sz) <= 1) continue; // the pit
            if (world.blockAt({ x, y, z })?.name !== 'stone') out.push({ x, y, z });
          }
      return out;
    };
    const before = stoneCells().length;
    b.pve.settings.set('mobBow' as never, 'true');
    b.pve.setGuard({ on: true, radius: 16 });
    lines.splice(0);
    const s = await b.truth.summon('skeleton', { x: sx + 0.5, y: FEET_Y + 3, z: sz + 9.5 });
    await b.truth.effect(s.entityId, 'slowness', 60, 255);
    await sleep(40_000);
    const after = stoneCells();
    const feet = b.built.mobility!.loop.state.pos;
    const digs = lines.filter((l) => /no way without digging|shut in|digging out/.test(l));
    const bow = lines.filter((l) => l.includes('bow:')).slice(0, 4);
    const line = `rf32 bow pit: stone cells gone ${after.length - before}${after.length > before ? ` (${after.slice(0, 4).map((p) => `${p.x} ${p.y} ${p.z}`).join(', ')})` : ''} | walks that dig ${digs.length}${digs.length ? ` (${digs[0]!.slice(0, 160)})` : ''} | feet ${feet.x.toFixed(1)} ${feet.y.toFixed(1)} ${feet.z.toFixed(1)} (${Math.abs(feet.x - c.x) <= 1.5 && Math.abs(feet.z - c.z) <= 1.5 && feet.y < FEET_Y + 1 ? 'in the pit' : 'out of the pit'}) | bow lines: ${bow.join(' || ').slice(0, 400)}`;
    console.log(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
    await b.truth.cleanup().catch(() => undefined);
    b.pve.settings.set('mobBow' as never, 'false');
    expect(after.length - before).toBe(0);
    expect(digs).toEqual([]);
    expect(feet.y).toBeLessThan(FEET_Y + 1);
  }, 180_000);
});
