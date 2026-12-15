// e2e (tag @bds), Track SC1 (docs/operator.md "Scanning an area"): `!scan` on bds-explore (seed 7, natural terrain).
// SCAN_CASE picks the cases (comma separated; default all):
//   probe   the game's side of a teleport scan: the bot's own /gamemode spectator, a /tp far out, the chunks that come,
//           the corrections and the drift, /effect slow_falling and its removal, the way back
//   tp      `!scan 256 <x+1200> <z> tp` (a fresh area none of which the bot saw): the chunks before and after, the time, the
//           bot back where it started, in survival, unhurt, the save gone
//   gaps    `!scan 384 <the same point>` after it: only the ring the first scan left is planned and visited
//   walk    `!scan <a box 176 to 304 blocks east> walk`: the walk sees it
// Env as explore-truth.ts; the bot is op'd by the server's default permission (operator).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { testControlOf } from '../../src/chat/commands-test.ts';
import { scanControlOf } from '../../src/chat/commands-scan.ts';
import { areaChunks, type ScanArea } from '../../src/skills/scan/plan.ts';
import { E2E, exploreCmd, hdist, landFeet, prepareServer, privateArea, sleep, standNear, startExploreBot, until, type ExploreBot } from './explore-truth.ts';

const CASES = (process.env.SCAN_CASE ?? 'tp,gaps,walk').split(',');
const on = (c: string): boolean => CASES.includes(c);

describe.skipIf(!E2E)('@bds scan: !scan fills the map (Track SC1)', () => {
  const notes: string[] = [];
  let bot: ExploreBot | undefined;
  let spawn: Vec3 | undefined;

  beforeAll(async () => {
    await prepareServer();
    bot = await startExploreBot('Scan');
    for (let i = 0; i < 10 && !spawn; i++) {
      const a = privateArea();
      const s = await standNear(bot, a.x, a.z);
      const around = s ? [[32, 0], [-32, 0], [0, 32], [0, -32]].filter(([dx, dz]) => landFeet(bot!, s.x + dx!, s.z + dz!) !== undefined).length : 0;
      if (s && s.y >= 64 && around === 4) spawn = s;
      else notes.push(`area ${a.x},${a.z}: ${s ? `y ${s.y}, land ${around}/4 around` : 'no land'}`);
    }
    if (!spawn) throw new Error('no dry land in 10 areas');
    await exploreCmd('gamerule', 'falldamage', 'true');
  }, 300_000);

  afterAll(async () => {
    if (bot) {
      await exploreCmd('gamemode', 'survival', bot.name).catch(() => undefined);
      await bot.stop();
    }
    await exploreCmd('gamerule', 'falldamage', 'false').catch(() => undefined);
    console.log(`[scan e2e]\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it.runIf(on('probe'))('probe: spectator, a far /tp, the chunks, the drift, slow falling, the way back', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const c = testControlOf(b.task)!;
    const world = mob.world;
    const start = b.task.position()!;
    const hp0 = world.self.health;
    const run = async (cmd: string): Promise<string> => {
      const r = await c.runner.run(cmd, { pace: true });
      return `${cmd}: ${r.ok ? 'ok' : 'refused'} ${r.messageId ?? r.error ?? ''} [${r.params.join(', ')}] ${r.ms} ms`;
    };
    notes.push(`start ${start.x.toFixed(1)} ${start.y.toFixed(1)} ${start.z.toFixed(1)}, mode ${world.self.gameMode}, health ${hp0}, publisher radius ${(world.chunks as unknown as { publisherRadiusChunks?: number }).publisherRadiusChunks}, loaded ${world.chunks.loadedCount}`);
    notes.push(await run('/gamemode spectator @s'));
    await until(() => (world.self.gameMode.includes('spectator') || world.self.gameMode === '6' ? true : undefined), 5000, 'spectator', 50).catch(() => undefined);
    notes.push(`mode now ${world.self.gameMode}`);
    const corr0 = mob.loop.state.corrections;
    // a far /tp: 600 blocks east, y 200
    const to = { x: Math.floor(start.x) + 600 + 0.5, y: 200, z: Math.floor(start.z) + 0.5 };
    const t0 = Date.now();
    notes.push(await run(`/tp @s ${to.x} ${to.y} ${to.z}`));
    await until(() => (hdist(b.task.position()!, to) < 1 ? true : undefined), 10_000, 'the tp', 50);
    const tTp = Date.now() - t0;
    const cx = Math.floor(to.x) >> 4;
    const cz = Math.floor(to.z) >> 4;
    const disc = (r: number): number => {
      let n = 0;
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) if (dx * dx + dz * dz <= r * r && b.cache.known(cx + dx, cz + dz)) n++;
      return n;
    };
    const marks: string[] = [];
    for (const ms of [500, 1000, 2000, 3000, 5000, 8000, 12000]) {
      while (Date.now() - t0 < ms) await sleep(50);
      marks.push(`${ms} ms: r4 ${disc(4)}, r8 ${disc(8)}, r10 ${disc(10)}, loaded ${world.chunks.loadedCount}, y ${b.task.position()!.y.toFixed(2)}`);
    }
    notes.push(`tp took ${tTp} ms; ${marks.join(' | ')}`);
    const p1 = b.task.position()!;
    notes.push(`after 12 s: pos ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} ${p1.z.toFixed(2)}, corrections ${mob.loop.state.corrections - corr0}, onGround ${mob.loop.state.onGround}, publisher ${(world.chunks as unknown as { publisherRadiusChunks?: number }).publisherRadiusChunks}`);
    // into the ground at the stop: a spectator goes through
    notes.push(await run(`/tp @s ${to.x} 20 ${to.z}`));
    await sleep(3000);
    const p2 = b.task.position()!;
    notes.push(`in the ground: pos ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} ${p2.z.toFixed(2)}, health ${world.self.health}, corrections ${mob.loop.state.corrections - corr0}`);
    // slow falling and its removal
    notes.push(await run('/effect @s slow_falling 60 0 true'));
    await sleep(500);
    notes.push(await run('/effect @s slow_falling 0'));
    await sleep(500);
    notes.push(await run('/effect @s clear slow_falling'));
    // the way back
    notes.push(await run(`/tp @s ${start.x.toFixed(3)} ${start.y.toFixed(3)} ${start.z.toFixed(3)}`));
    await until(() => (hdist(b.task.position()!, start) < 1 ? true : undefined), 10_000, 'the tp back', 50);
    await world.waitForChunks(2, { center: start, timeoutMs: 20_000 }).catch(() => undefined);
    notes.push(await run('/gamemode survival @s'));
    await until(() => (world.self.gameMode === 'survival' || world.self.gameMode === '0' ? true : undefined), 5000, 'survival', 50).catch(() => undefined);
    await sleep(3000);
    const p3 = b.task.position()!;
    notes.push(`back: pos ${p3.x.toFixed(2)} ${p3.y.toFixed(2)} ${p3.z.toFixed(2)} (start ${start.y.toFixed(2)}), mode ${world.self.gameMode}, health ${world.self.health}, onGround ${mob.loop.state.onGround}, corrections ${mob.loop.state.corrections - corr0}`);
    notes.push(`loop log: ${b.logs.filter((l) => /teleport|correction|gamemode|game mode/i.test(l)).slice(-20).join(' / ')}`);
    expect(world.self.health).toBe(hp0);
  }, 300_000);

  /** The chunks of an area the bot's cache holds. */
  const seenOf = (b: ExploreBot, a: ScanArea): { seen: number; all: number } => {
    const all = areaChunks(a);
    return { seen: all.filter((c) => b.cache.known(c.cx, c.cz)).length, all: all.length };
  };
  let tpCentre: { x: number; z: number } | undefined;

  it.runIf(on('tp'))('tp: a fresh area by teleport, back where it started, in survival, unhurt', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const world = mob.world;
    const start = b.task.position()!;
    const hp0 = world.self.health;
    const corr0 = mob.loop.state.corrections;
    tpCentre = { x: Math.floor(start.x) + 1200, z: Math.floor(start.z) };
    const area: ScanArea = { kind: 'disc', x: tpCentre.x + 0.5, z: tpCentre.z + 0.5, r: 256 };
    const before = seenOf(b, area);
    const from = b.said.length;
    const t0 = Date.now();
    let lowest = hp0;
    const modes = new Set<string>();
    const watch = setInterval(() => {
      lowest = Math.min(lowest, world.self.health);
      modes.add(world.self.gameMode);
    }, 50);
    await b.command(`!scan 256 ${tpCentre.x} ${tpCentre.z} tp`);
    const first = await b.reply((l) => l.startsWith('scanning ') || l.startsWith('scan'), from, 20_000);
    const end = await b.reply((l) => /^scan(:| stopped| failed)/.test(l) && !l.startsWith('scanning'), from, 600_000);
    clearInterval(watch);
    const ms = Date.now() - t0;
    await sleep(2000);
    const after = seenOf(b, area);
    const p = b.task.position()!;
    const ctl = scanControlOf(b.task)!;
    notes.push(`tp: ${first} | ${end}`);
    notes.push(`tp: ${(ms / 1000).toFixed(1)} s; area ${after.all} chunks: ${before.seen} seen before, ${after.seen} after; back at ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)} (start ${start.x.toFixed(2)} ${start.y.toFixed(2)} ${start.z.toFixed(2)}); mode ${world.self.gameMode} (seen: ${[...modes].join(', ')}); health ${hp0} -> ${world.self.health} (lowest ${lowest}); corrections ${mob.loop.state.corrections - corr0}; save ${ctl.store.read() ? 'left' : 'gone'}`);
    notes.push(`tp log: ${b.logs.filter((l) => l.includes(' scan: ')).slice(-12).join(' / ')}`);
    expect(first).toMatch(/^scanning r=256 round .* by teleport: /);
    expect(end).toMatch(/^scan: done/);
    expect(after.seen).toBe(after.all);
    expect(before.seen).toBe(0);
    expect(Math.hypot(p.x - start.x, p.z - start.z)).toBeLessThan(0.5);
    expect(Math.abs(p.y - start.y)).toBeLessThan(0.6);
    expect(world.self.gameMode).toBe('survival');
    expect(lowest).toBe(hp0);
    expect(ctl.store.read()).toBeUndefined();
    expect(b.processes.userProcesses()).toHaveLength(0);
  }, 700_000);

  it.runIf(on('gaps'))('gaps: a larger disc round the same point visits only the ring left', async () => {
    const b = bot!;
    const world = b.built.mobility!.world;
    const c = tpCentre ?? { x: Math.floor(b.task.position()!.x) + 1200, z: Math.floor(b.task.position()!.z) };
    const area: ScanArea = { kind: 'disc', x: c.x + 0.5, z: c.z + 0.5, r: 384 };
    const before = seenOf(b, area);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!scan 384 ${c.x} ${c.z}`);
    const first = await b.reply((l) => l.startsWith('scanning ') || l.startsWith('scan'), from, 20_000);
    const end = await b.reply((l) => /^scan(:| stopped| failed)/.test(l) && !l.startsWith('scanning'), from, 600_000);
    const ms = Date.now() - t0;
    await sleep(1000);
    const after = seenOf(b, area);
    const tps = b.logs.slice(logFrom).filter((l) => / scan: \/tp @s .* 200 /.test(l)).map((l) => /\/tp @s (-?[\d.]+) 200 (-?[\d.]+)/.exec(l)!).map((m) => Math.hypot(Number(m[1]) - c.x, Number(m[2]) - c.z));
    notes.push(`gaps: ${first} | ${end}`);
    notes.push(`gaps: ${(ms / 1000).toFixed(1)} s; area ${after.all} chunks: ${before.seen} seen before, ${after.seen} after; ${tps.length} stops at ${tps.map((d) => d.toFixed(0)).join(', ')} blocks from the middle; mode ${world.self.gameMode}`);
    expect(first).toMatch(/by teleport: /);
    expect(end).toMatch(/^scan: done/);
    expect(after.seen).toBe(after.all);
    // a full plan of r=384 has stops at its middle; the gaps are the ring past what r=256 showed (its stops' discs)
    expect(tps.length).toBeGreaterThan(0);
    expect(Math.min(...tps)).toBeGreaterThan(200);
  }, 700_000);

  it.runIf(on('walk'))('walk: a box east of the bot by walking', async () => {
    const b = bot!;
    const world = b.built.mobility!.world;
    const start = b.task.position()!;
    const x = Math.floor(start.x);
    const z = Math.floor(start.z);
    const area: ScanArea = { kind: 'box', x1: x + 176, z1: z - 40, x2: x + 304, z2: z + 40 };
    const before = seenOf(b, area);
    const from = b.said.length;
    const t0 = Date.now();
    const hp0 = world.self.health;
    await b.command(`!scan ${area.x1} ${area.z1} ${area.x2} ${area.z2} walk`);
    const first = await b.reply((l) => l.startsWith('scanning ') || l.startsWith('scan'), from, 20_000);
    const end = await b.reply((l) => /^scan(:| stopped| failed)/.test(l) && !l.startsWith('scanning'), from, 600_000);
    const ms = Date.now() - t0;
    const after = seenOf(b, area);
    const p = b.task.position()!;
    notes.push(`walk: ${first} | ${end}`);
    notes.push(`walk: ${(ms / 1000).toFixed(1)} s; area ${after.all} chunks: ${before.seen} seen before, ${after.seen} after; ended at ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}, ${Math.hypot(p.x - start.x, p.z - start.z).toFixed(0)} blocks from the start; health ${hp0} -> ${world.self.health}`);
    notes.push(`walk log: ${b.logs.filter((l) => l.includes(' scan: ')).slice(-8).join(' / ')}`);
    expect(first).toMatch(/by walking: /);
    expect(end).toMatch(/^scan: (done|partly done)/);
    expect(after.seen).toBeGreaterThan(before.seen);
  }, 700_000);
});
