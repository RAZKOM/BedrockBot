// e2e (tag @bds), Track RF64, docs/food.md "The pen gate": with a hostile near and the pen's animals at its gate, the bot
// inside the pen never opens the gate for the hostile, and no animal gets out. On bds-home (flat, truth pack). One
// afk-task bot (walking, the CLI's wiring, settings in memory, autoFood and autoUnload off) in its own random area; home
// at the area's centre; a 7 x 7 oak-fence pen 6 blocks east with its gate shut on the north side, and in it 3 sheep and 3
// chickens, each named so the test can move it. Before each case the animals are put in the two rows right behind the
// gate (truth:tp) and the bot in the pen's middle.
//   walk   a zombie boxed 6 off the gate (outside the pen; difficulty easy): `!goto` home from inside the pen. Before
//          (3b457a31, RF29's rule) the gate opened at once for the hostile (`opened at once (a zombie 6.3 off)`; on the
//          Realm a chicken and a sheep got out by such openings). Now the walk waits at the crowded gate (`no danger to
//          me, the gate stays shut`), then crosses another way or ends; none out, the gate shut.
//   guard  the guard on, a husk free outside the pen by the gate (it comes to the fence for the bot): the fight goes on
//          from inside, the gate never opened for the husk (only the bot's own danger opens a crowded gate), none out.
// Every open and close of the gate the bot saw goes into the notes.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts; default bds-home on 19196), HOME_VERBOSE=1,
// RF64_NOTES=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { classify } from '../../src/skills/terrain/classify.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const tag = Math.random().toString(36).slice(2, 6);
const OUT = process.env.RF64_NOTES;

interface Mob {
  typeId: string;
  baby: boolean;
  location: Vec3;
}

describe.skipIf(!E2E)('@bds home: no pen gate opens for a hostile with the animals at it (Track RF64)', () => {
  const area = privateArea();
  const c = area;
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const home = { x: c.x, y: F, z: c.z };
  /** the pen: 7 x 7 from here (interior +1..+5), its gate in the middle of the north side */
  const pen = { x: c.x + 6, y: F, z: c.z - 3 };
  const gate = { x: pen.x + 3, y: F, z: pen.z };
  const middle = { x: pen.x + 3, y: F, z: pen.z + 4 };
  const inside = (p: Vec3): boolean => p.x > pen.x + 0.5 && p.x < pen.x + 6.5 && p.z > pen.z + 0.5 && p.z < pen.z + 6.5;
  const named = new Map<string, string>();
  /** the gate's opens and closes as the bot saw them: [tick, open] */
  const seen: [bigint, boolean][] = [];

  async function summon(kind: string, at: Vec3): Promise<void> {
    const name = `${kind[0]!.toUpperCase()}${named.size}${tag}`;
    await homeCmd('summon', kind, String(at.x + 0.5), String(F), String(at.z + 0.5), '0', '0', 'minecraft:entity_born', name);
    await sleep(300);
    await homeCmd('event', 'entity', `@e[type=${kind},name=${name}]`, 'minecraft:ageable_grow_up');
    named.set(name, kind);
  }
  /** the named animals into the two rows right behind the gate */
  async function crowd(): Promise<void> {
    const spots: [number, number][] = [[0, 1], [-1, 1], [1, 1], [0, 2], [-1, 2], [1, 2]];
    let i = 0;
    for (const [name, kind] of named) {
      const [dx, dz] = spots[i++ % spots.length]!;
      await homeCmd('tp', `@e[type=${kind},name=${name}]`, String(gate.x + dx + 0.5), String(F), String(gate.z + dz + 0.5));
    }
  }
  async function herd(b: HomeBot): Promise<Mob[]> {
    return (await b.truth.ok<{ mobs: Mob[] }>('herd', [pen.x + 3.5, F, pen.z + 3.5, 40])).mobs;
  }
  /** the food animals outside the pen; each one is put back inside */
  async function outside(b: HomeBot): Promise<string[]> {
    const out = (await herd(b)).filter((m) => !inside(m.location));
    const words = out.map((m) => `${m.baby ? 'baby ' : ''}${m.typeId.replace('minecraft:', '')} at ${m.location.x.toFixed(1)} ${m.location.z.toFixed(1)}`);
    if (out.length) for (const [name, kind] of named) await homeCmd('tp', `@e[type=${kind},name=${name}]`, String(pen.x + 3.5), String(F), String(pen.z + 4.5)).catch(() => undefined);
    return words;
  }
  async function gateShut(b: HomeBot): Promise<boolean> {
    const r = await truthLoaded<{ states?: Record<string, unknown> }>(b.truth, 'block', [gate.x, gate.y, gate.z]).catch(() => undefined);
    return r?.states?.open_bit !== true;
  }
  async function give(b: HomeBot, item: string, n: number): Promise<void> {
    const inv = b.built.mobility!.world.inventory;
    const before = inv.count(item);
    await b.truth.ok('give', [b.name, item, n]);
    await until(() => (inv.count(item) >= before + n ? true : undefined), 10_000, `${n} ${item} in the model`);
  }
  function spells(from: number): number[] {
    const out: number[] = [];
    let open: bigint | undefined;
    for (const [t, o] of seen.slice(from)) {
      if (o && open === undefined) open = t;
      else if (!o && open !== undefined) {
        out.push(Number(t - open));
        open = undefined;
      }
    }
    if (open !== undefined) out.push(-1);
    return out;
  }
  const gateLines = (b: HomeBot, from: number): string[] => b.logs.slice(from).filter((l) => /( gate |pen:|guard:|collect: )/.test(l) && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
  /** an opening for a hostile (before: `opened at once (a zombie 6.3 off)`); one for the bot's own danger is the rule */
  const forHostile = (l: string): boolean => /opened at once \((?!health |a creeper .* fuse lit)/.test(l);

  beforeAll(async () => {
    await prepareServer();
    const settings = new RuntimeSettings();
    settings.applyStartup('autoFood', false); // the food chore would hunt the animals
    settings.applyStartup('autoUnload', false);
    const b = await startHomeBot('Pen64', {}, { settings });
    bot = b;
    await teleport(b, centre(home));
    await b.truth.clearAround(centre(home), 56);
    await clearAreaHome(b.truth, c, 24, 6);
    await truthLoaded(b.truth, 'pen', [pen.x, pen.y, pen.z, 7, 7]);
    for (const [dx, dz] of [[2, 3], [3, 3], [4, 3]] as const) await summon('sheep', { x: pen.x + dx, y: F, z: pen.z + dz });
    for (const [dx, dz] of [[2, 5], [3, 5], [4, 5]] as const) await summon('chicken', { x: pen.x + dx, y: F, z: pen.z + dz });
    await until(async () => ((await herd(b)).filter((m) => inside(m.location) && !m.baby).length >= 6 ? true : undefined), 15_000, 'six grown animals in the pen');
    b.task.home!.set(home);
    await b.truth.ok('clear', [b.name]);
    const w = b.built.mobility!.world;
    w.onBlockUpdate((p, _before, after) => {
      if (p.x === gate.x && p.y === gate.y && p.z === gate.z) seen.push([b.built.mobility!.loop.state.tick, classify(after).open]);
    });
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      bot.task.pve!.setGuard({ on: false });
      await homeCmd('kill', '@e[type=zombie]').catch(() => undefined);
      await homeCmd('kill', '@e[type=husk]').catch(() => undefined);
      await homeCmd('difficulty', 'peaceful').catch(() => undefined);
      for (const [name, kind] of named) await homeCmd('kill', `@e[type=${kind},name=${name}]`).catch(() => undefined);
      await bot.truth.clearAround(centre(home), 40).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf64 e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('walk: `!goto` home from inside the pen with a zombie boxed 6 off the gate: the walk waits at the crowded gate, never opens it for the zombie, none out', async () => {
    const b = bot!;
    const zx = gate.x - 6;
    const zz = gate.z - 2;
    const box = (block: string, y0 = F - 1, y1 = F + 2) => homeCmd('fill', String(zx - 1), String(y0), String(zz - 1), String(zx + 1), String(y1), String(zz + 1), block, ...(block === 'stone' ? ['hollow'] : []));
    try {
      await homeCmd('difficulty', 'easy');
      await box('stone');
      await homeCmd('summon', 'zombie', String(zx + 0.5), String(F), String(zz + 0.5));
      await until(() => ([...b.built.mobility!.world.entities.values()].some((e) => e.type.endsWith('zombie')) ? true : undefined), 10_000, 'the zombie seen');
      await teleport(b, centre(middle));
      await crowd();
      await sleep(300);
      const seen0 = seen.length;
      const logs0 = b.logs.length;
      const said0 = b.said.length;
      const t0 = Date.now();
      await b.command(`!goto ${home.x} ${home.y} ${home.z}`);
      await until(() => (b.processes.busy() ? true : undefined), 10_000, 'the walk begun').catch(() => undefined);
      await until(() => (b.processes.busy() ? undefined : true), 90_000, 'the walk over');
      const secs = (Date.now() - t0) / 1000;
      await sleep(2000);
      const lines = gateLines(b, logs0);
      const out = await outside(b);
      const me = b.built.mobility!.loop.state.pos;
      note(`walk: "${b.said.slice(said0).join(' / ')}" in ${secs.toFixed(1)} s, ended ${inside(me) ? 'in' : 'out of'} the pen; gate open (ticks) ${spells(seen0).join(', ') || 'never'}; out: ${out.join(', ') || 'none'}; ${lines.join(' | ')}`);
      expect(lines.filter(forHostile), 'no opening for the zombie').toEqual([]);
      expect(lines.some((l) => l.includes('waiting at the gate') && l.includes('no danger to me, the gate stays shut')), 'the wait at the crowded gate').toBe(true);
      expect(out).toEqual([]);
      expect(await gateShut(b), 'the gate shut').toBe(true);
    } finally {
      await homeCmd('kill', '@e[type=zombie]').catch(() => undefined);
      await box('air').catch(() => undefined);
      await box('grass_block', F - 1, F - 1).catch(() => undefined);
    }
  }, 240_000);

  it('guard: a husk comes to the fence by the gate; the guard fights it from inside, never opens the crowded gate for it, none out', async () => {
    const b = bot!;
    try {
      await homeCmd('difficulty', 'easy');
      await give(b, 'iron_sword', 1);
      await homeCmd('effect', b.name, 'resistance', '120', '4', 'true'); // the case is the gate, not the bot's health
      await teleport(b, centre({ x: gate.x, y: F, z: gate.z + 2 }));
      await crowd();
      b.task.pve!.setGuard({ on: true, radius: 16 });
      await sleep(300);
      const seen0 = seen.length;
      const logs0 = b.logs.length;
      const t0 = Date.now();
      await homeCmd('summon', 'husk', String(gate.x - 4 + 0.5), String(F), String(gate.z - 3 + 0.5));
      // until the husk is gone and the bot idle again (a fight, its pickup, the walk home), or 60 s
      await until(
        () => {
          const husk = [...b.built.mobility!.world.entities.values()].some((e) => e.type.endsWith('husk'));
          return !husk && !b.processes.busy() && Date.now() - t0 > 5000 ? true : undefined;
        },
        60_000,
        'the husk gone',
      ).catch(() => undefined);
      await sleep(3000);
      const lines = gateLines(b, logs0);
      const out = await outside(b);
      const me = b.built.mobility!.loop.state.pos;
      note(`guard: ${((Date.now() - t0) / 1000).toFixed(1)} s, ended ${inside(me) ? 'in' : 'out of'} the pen; gate open (ticks) ${spells(seen0).join(', ') || 'never'}; out: ${out.join(', ') || 'none'}; ${lines.join(' | ')}`);
      expect(lines.filter(forHostile), 'no opening for the husk').toEqual([]);
      expect(out).toEqual([]);
      expect(await gateShut(b), 'the gate shut').toBe(true);
    } finally {
      b.task.pve!.setGuard({ on: false });
      await homeCmd('kill', '@e[type=husk]').catch(() => undefined);
      await homeCmd('difficulty', 'peaceful').catch(() => undefined);
    }
  }, 240_000);
});
