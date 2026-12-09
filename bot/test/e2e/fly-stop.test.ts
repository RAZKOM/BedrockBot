// e2e (tag @bds), decision 0012 "a stop stops the whole trip" (Track FR6), docs/processes.md "Commands": a stop ends a
// trip that flies in every step, on bds-fly3 (flat, peaceful, the truth pack). One afk-task bot with the flight kit;
// truth-built structures in a private area:
//   between   a tunnel 6 under a raised surface with a stair up (fly-roof's), the takeoff-site search off: `!goto` 300
//             walks out in legs; `!stop` (the PvE stop, as the chat's) the moment a leg ended and no process runs: the
//             trip's line, no flight, no step after it
//   walking   the same: `!fly stop` while a leg's walk runs: `fly: stopped the trip to ...`, never `not flying`
//   air       `!fly` 400 over open ground, `!stop` in the air: it lands and the chestplate is back on
//   after     a goal at the end of a roofed corridor 14 long: `!stop` in the walk in after the landing: no step after it
//   rockets   2 rockets, `!fly` 600 from a place just arrived at: the refusal names its cause (never a solid on every
//             heading on a flat world)
//   food      food 6, bread given just after `!fly`: the bite is taken before the takeoff
// Env: FLY_BDS_HOST / FLY_BDS_PORT / FLY_BDS_CONTAINER (fly-truth.ts), FLY_AREA, FLY_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { E2E, FEET_Y, giveFlightKit, hdist, prepareServer, privateArea, sleep, startFlyBot, teleport, truthLoaded, until, type FlyBot } from './fly-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds fly: a stop stops the whole trip (Track FR6)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: FlyBot | undefined;
  const home: Vec3 = { x: area.x + 0.5, y: F, z: area.z + 0.5 };

  beforeAll(async () => {
    await prepareServer();
    bot = await startFlyBot('Stop');
    await teleport(bot, home);
  }, 120_000);

  afterAll(async () => {
    if (bot) await bot.stop();
    console.log(`[fly-stop e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 60_000);

  /** where the body is (the truth) and how far it moved in `ms` after the call, and whether a flight started meanwhile. */
  const stillFor = async (b: FlyBot, ms: number): Promise<{ moved: number; flew: boolean }> => {
    const n0 = b.logs.length;
    const p0 = (await b.truth.glide(b.name)).location;
    await sleep(ms);
    const g = await b.truth.glide(b.name);
    return { moved: Math.hypot(g.location.x - p0.x, g.location.y - p0.y, g.location.z - p0.z), flew: g.isGliding || b.logs.slice(n0).some((l) => l.includes('flight: to ')) };
  };
  const users = (b: FlyBot): string[] => b.processes.userProcesses().map((p) => p.name);

  // the tunnel 6 under a raised surface with a stair up (fly-roof.test.ts): the surface feet at F + 7
  const tunnel = async (b: FlyBot, tx: number, tz: number): Promise<Vec3> => {
    await teleport(b, { x: tx + 0.5, y: F, z: tz + 0.5 });
    await truthLoaded(b.truth, 'fill', [tx - 10, F, tz - 10, tx + 10, F + 6, tz + 10, 'stone']);
    await truthLoaded(b.truth, 'fill', [tx, F, tz - 2, tx, F + 1, tz + 2, 'air']);
    await truthLoaded(b.truth, 'fill', [tx, F + 2, tz + 2, tx, F + 2, tz + 2, 'air']);
    for (let k = 1; k <= 6; k++) await truthLoaded(b.truth, 'fill', [tx, F + k, tz + 2 + k, tx, Math.min(F + 6, F + k + 2), tz + 2 + k, 'air']);
    return { x: tx + 0.5, y: F, z: tz + 0.5 };
  };

  it('`!stop` between two steps of a walk out (a leg ended, no process runs): the trip`s line, no flight and no next leg', async () => {
    const b = bot!;
    const tx = area.x + 120;
    const tz = area.z;
    b.settings.set('flySiteSearch', 0); // (the walk out in legs, not one walk to a site)
    const inside = await tunnel(b, tx, tz);
    await teleport(b, inside);
    await giveFlightKit(b, { rockets: 64 });
    const n0 = b.logs.length;
    await b.command(`!goto ${tx} ${F} ${tz + 300}`);
    // the moment the first leg (up the stair) ended and the next step is being decided: no user process
    let walked = false;
    let line: string | undefined;
    const t0 = Date.now();
    while (Date.now() - t0 < 90_000 && line === undefined) {
      const u = users(b);
      if (u.includes('goto')) walked = true;
      if (u.includes('fly') || b.logs.slice(n0).some((l) => l.includes('flight: to '))) break;
      if (walked && u.length === 0) line = b.task.pve!.stopCommands();
      else await sleep(5);
    }
    const legs = b.logs.slice(n0).filter((l) => l.includes('fly: leg')).map((l) => l.replace(/^\S+ info /, ''));
    notes.push(`between: stop -> ${line ?? 'none (no gap seen)'}; legs: ${legs.join(' ; ')}`);
    expect(line).toMatch(/^the trip to .+ \(walking out to open sky to take off\)$/);
    const s = await stillFor(b, 8000);
    notes.push(`between: moved ${s.moved.toFixed(2)} in 8 s after the stop, flew ${s.flew}; legs after it: ${b.logs.slice(n0).filter((l) => l.includes('fly: leg')).length - legs.length}`);
    expect(s.flew).toBe(false);
    expect(s.moved).toBeLessThan(1.5);
    expect(b.logs.slice(n0).filter((l) => l.includes('fly: leg')).length).toBe(legs.length);
  }, 240_000);

  it('`!fly stop` while a leg of the walk out runs: it says the trip it stopped (base: `fly: not flying`), the walk ends', async () => {
    const b = bot!;
    const tx = area.x + 120;
    const tz = area.z;
    const inside: Vec3 = { x: tx + 0.5, y: F, z: tz + 0.5 };
    await teleport(b, inside);
    await b.command(`!goto ${tx} ${F} ${tz + 300}`);
    await until(() => (users(b).includes('goto') && hdist(b.task.position()!, inside) > 1 ? true : undefined), 30_000, 'a leg of the walk out under way', 20);
    const from = b.said.length;
    await b.command('!fly stop');
    const reply = await b.reply((l) => l.startsWith('fly: '), from, 10_000);
    notes.push(`walking: !fly stop -> ${reply}`);
    expect(reply).toMatch(/^fly: stopped the trip to .+ \(walking out to open sky to take off\)$/);
    const s = await stillFor(b, 6000);
    notes.push(`walking: moved ${s.moved.toFixed(2)} in 6 s, flew ${s.flew}; said after: ${b.said.slice(from).join(' | ')}`);
    expect(s.flew).toBe(false);
    expect(s.moved).toBeLessThan(1.5);
    expect(b.said.slice(from).some((l) => /job goto failed|goto: failed/.test(l))).toBe(false);
    b.settings.set('flySiteSearch', 48);
    await teleport(b, { x: tx + 0.5, y: F + 7, z: tz + 0.5 });
    await truthLoaded(b.truth, 'fill', [tx - 10, F, tz - 10, tx + 10, F + 6, tz + 10, 'air']);
  }, 180_000);

  it('`!stop` in the air: it lands, then the chestplate is back on (base: the elytra stayed on)', async () => {
    const b = bot!;
    const start: Vec3 = { x: area.x + 260.5, y: F, z: area.z + 0.5 };
    await teleport(b, start);
    await giveFlightKit(b, { rockets: 64 });
    await b.command(`!fly ${Math.floor(start.x)} ${F} ${Math.floor(start.z) + 400}`);
    await until(async () => {
      const g = await b.truth.glide(b.name);
      return g.isGliding && g.location.y > F + 15 ? true : undefined;
    }, 60_000, 'in the air', 100);
    const from = b.said.length;
    await b.command('!stop');
    const stopped = await b.reply((l) => l.startsWith('stopped'), from, 10_000);
    const down = await until(async () => {
      const g = await b.truth.glide(b.name);
      return !g.isGliding && g.isOnGround ? g : undefined;
    }, 90_000, 'down after the stop', 200);
    const chest = await until(async () => {
      const c = await b.truth.chestSlot(b.name);
      return c?.typeId.endsWith('chestplate') ? c : undefined;
    }, 20_000, 'the chestplate back on', 250).catch(async () => b.truth.chestSlot(b.name));
    notes.push(`air: ${stopped}; down at ${down.location.x.toFixed(1)} ${down.location.y.toFixed(1)} ${down.location.z.toFixed(1)}; chest ${chest?.typeId ?? 'empty'}; logs: ${b.logs.filter((l) => l.includes('fly: stopped')).map((l) => l.replace(/^\S+ info /, '')).join(' ; ')}`);
    expect(chest?.typeId).toMatch(/chestplate$/);
    const s = await stillFor(b, 5000);
    expect(s.flew).toBe(false);
  }, 240_000);

  it('`!stop` in the walk in after the landing: the walk ends, nothing after it', async () => {
    const b = bot!;
    const cx = area.x + 400;
    const cz = area.z + 300;
    // a corridor 3 wide, 3 high (inside), 14 long along +z, open at its -z end (towards the start); the goal at its far end
    await teleport(b, { x: cx + 0.5, y: F, z: cz - 6.5 });
    await truthLoaded(b.truth, 'fill', [cx - 2, F, cz, cx + 2, F + 3, cz + 15, 'stone']);
    await truthLoaded(b.truth, 'fill', [cx - 1, F, cz, cx + 1, F + 2, cz + 14, 'air']);
    const start: Vec3 = { x: cx + 0.5, y: F, z: cz - 250 + 0.5 };
    await teleport(b, start);
    await giveFlightKit(b, { rockets: 64 });
    const n0 = b.logs.length;
    await b.command(`!fly ${cx} ${F} ${cz + 13}`);
    // the landing, then the walk in (a goto under the trip)
    await until(async () => {
      const g = await b.truth.glide(b.name);
      return b.logs.slice(n0).some((l) => l.includes('flight: landed') || l.includes('flight: ended')) && !g.isGliding && users(b).includes('goto') ? true : undefined;
    }, 120_000, 'the walk in after the landing', 20);
    const line = b.task.pve!.stopCommands();
    const s = await stillFor(b, 6000);
    const g = await b.truth.glide(b.name);
    notes.push(`after: stop -> ${line}; moved ${s.moved.toFixed(2)} in 6 s, flew ${s.flew}; at ${g.location.x.toFixed(1)} ${g.location.y.toFixed(1)} ${g.location.z.toFixed(1)}, ${hdist(g.location, { x: cx + 0.5, z: cz + 13.5 }).toFixed(1)} from the goal`);
    expect(s.flew).toBe(false);
    expect(s.moved).toBeLessThan(1.5);
    await truthLoaded(b.truth, 'fill', [cx - 2, F, cz, cx + 2, F + 3, cz + 15, 'air']).catch(() => undefined);
  }, 240_000);

  it('2 rockets from a place just arrived at: a flight or a refusal that names its cause, never `a solid on every heading`', async () => {
    const b = bot!;
    const far: Vec3 = { x: area.x + 3000.5, y: F, z: area.z + 3000.5 };
    await teleport(b, far);
    await giveFlightKit(b, { rockets: 2 });
    const from = b.said.length;
    await b.command(`!fly ${Math.floor(far.x)} ${F} ${Math.floor(far.z) + 600}`);
    const first = await b.reply((l) => l.startsWith('fly: ') || l.startsWith('flying'), from, 30_000);
    const climb = b.logs.filter((l) => l.includes('the simulated climb')).slice(-2).map((l) => l.replace(/^\S+ info /, '').slice(0, 300));
    notes.push(`rockets: ${first}; ${climb.join(' ; ')}`);
    expect(first).not.toMatch(/meets a solid on every heading/);
    await b.command('!stop');
    await sleep(3000);
  }, 180_000);

  it('food 6, bread given just after `!fly`: the bite before the takeoff (base: the takeoff 120 ms after the bread, 25 s in the air at food 6)', async () => {
    const b = bot!;
    const start: Vec3 = { x: area.x + 600.5, y: F, z: area.z + 0.5 };
    await teleport(b, start);
    await giveFlightKit(b, { rockets: 64 });
    await b.truth.ok('setfood', [b.name, 6, 0, 0]);
    await sleep(500);
    const n0 = b.logs.length;
    await b.command(`!fly ${Math.floor(start.x)} ${F} ${Math.floor(start.z) + 300}`);
    await b.truth.setslot(b.name, 2, 'bread', 8);
    await until(() => (b.logs.slice(n0).some((l) => l.includes('flight: to ')) ? true : undefined), 60_000, 'the takeoff', 50);
    const lines = b.logs.slice(n0);
    const ate = lines.findIndex((l) => l.includes('eat: bread'));
    const off = lines.findIndex((l) => l.includes('flight: to '));
    notes.push(`food: eat line ${ate}, takeoff line ${off}: ${lines.filter((l) => l.includes('eat: ') || l.includes('flight: to ')).map((l) => l.replace(/^\S+ info /, '').slice(0, 120)).join(' ; ')}`);
    expect(ate).toBeGreaterThanOrEqual(0);
    expect(ate).toBeLessThan(off);
    await b.command('!stop');
    await until(async () => {
      const g = await b.truth.glide(b.name);
      return !g.isGliding && g.isOnGround ? true : undefined;
    }, 90_000, 'down', 250);
  }, 240_000);
});
