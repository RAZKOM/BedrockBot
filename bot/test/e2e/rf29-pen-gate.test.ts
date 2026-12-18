// e2e (tag @bds), Track RF29, docs/food.md "The pen gate": no animal leaves a crowded pen while the bot uses its gate. On
// bds-home (flat, peaceful, truth pack). One afk-task bot (walking, the CLI's wiring, settings in memory, autoFood and
// autoUnload off) in its own random area; home at the area's centre; a 7 x 7 oak-fence pen 6 blocks east with its gate
// shut on the north side, and in it 3 sheep, 3 chickens and 2 cows, each named so the test can move it.
//   crowd    before every run the named animals are put in the two rows right behind the gate (truth:tp), as the
//            Realm pen had them: the gate stood open about 1 s each way and a sheep or a chicken slipped out in 3 of 4
//            runs (Realm check 29)
//   runs     10 runs of every command and chore that walks into a pen: `!shear` (a fresh woolly sheep each time),
//            `!eggs` (2 eggs in the pen's far row), `!milk` (an empty bucket), `!breed sheep 1` (wheat: the animals
//            follow it to the gate), `!get red_wool 1` (a red sheep), `!food 1 pen` (the hunt in a pen),
//            `!breed chicken 1` (seeds), `!milk`, `!eggs`, the `autoEggs` chore. After each: every food animal within
//            40 of the pen is inside it (truth:herd), the gate shut. One out fails the case (on 5e3a4ddf: 5 of 10
//            runs let one out: chickens, a lamb, a sheep, a cow; the gate open 21 to 22 ticks a pass, 165 in the hunt);
//            it is put back for the next run. The crowd keeps the gate shut in most runs (the rule: 3 of 10 opened it,
//            the rest worked over the fence or left the work with a line), so the case asks for 2 runs with the gate
//            opened, enough to see the pass itself.
//   hostile  a zombie boxed 6 off the gate (difficulty easy for the case): `!goto` into the pen and out through the
//            crowded gate opens it at once, no wait, and shuts it behind; none out
//   gateway  (RF29_MEASURE=1) the open gate with the bot standing in it and the animals crowded behind it, 30 s; then
//            the same with the bot away: how many walk out (whether a body in the gateway blocks them)
// Every open and close of the gate the bot saw (its block updates, in ticks) goes into the notes.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts; default bds-home on 19196), HOME_VERBOSE=1,
// RF29_NOTES=<file>, RF29_MEASURE=1, RF29_RUNS=<n> (default 10).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { classify } from '../../src/skills/terrain/classify.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const tag = Math.random().toString(36).slice(2, 6);
const OUT = process.env.RF29_NOTES;
const MEASURE = process.env.RF29_MEASURE === '1';
const RUNS = Number(process.env.RF29_RUNS ?? 10);

interface Mob {
  typeId: string;
  baby: boolean;
  location: Vec3;
}

describe.skipIf(!E2E)('@bds home: no animal leaves a crowded pen through its gate (Track RF29)', () => {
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
  /** inside the fence's centre lines (an animal pressed against the fence or the shut gate from inside stands a little in its cell) */
  const inside = (p: Vec3): boolean => p.x > pen.x + 0.5 && p.x < pen.x + 6.5 && p.z > pen.z + 0.5 && p.z < pen.z + 6.5;
  /** the animals the test moves: name -> kind */
  const named = new Map<string, string>();
  /** the gate's opens and closes as the bot saw them: [tick, open] */
  const seen: [bigint, boolean][] = [];

  async function summon(kind: string, at: Vec3, events: string[] = []): Promise<string> {
    const name = `${kind[0]!.toUpperCase()}${named.size}${tag}`;
    await homeCmd('summon', kind, String(at.x + 0.5), String(F), String(at.z + 0.5), '0', '0', 'minecraft:entity_born', name);
    await sleep(300);
    for (const e of ['minecraft:ageable_grow_up', ...events]) await homeCmd('event', 'entity', `@e[type=${kind},name=${name}]`, e);
    named.set(name, kind);
    return name;
  }
  /** the named animals into the two rows right behind the gate (the crowd the Realm pen had) */
  async function crowd(): Promise<void> {
    const spots: [number, number][] = [[0, 1], [-1, 1], [1, 1], [0, 2], [-1, 2], [1, 2], [-2, 1], [2, 1], [-2, 2], [2, 2]];
    let i = 0;
    for (const [name, kind] of named) {
      const [dx, dz] = spots[i++ % spots.length]!;
      await homeCmd('tp', `@e[type=${kind},name=${name}]`, String(gate.x + dx + 0.5), String(F), String(gate.z + dz + 0.5));
    }
  }
  async function herd(b: HomeBot): Promise<Mob[]> {
    const r = await b.truth.ok<{ mobs: Mob[] }>('herd', [pen.x + 3.5, F, pen.z + 3.5, 40]);
    return r.mobs;
  }
  /** the food animals outside the pen; each one is put back inside */
  async function outside(b: HomeBot): Promise<string[]> {
    const out = (await herd(b)).filter((m) => !inside(m.location));
    const words = out.map((m) => `${m.baby ? 'baby ' : ''}${m.typeId.replace('minecraft:', '')} at ${m.location.x.toFixed(1)} ${m.location.z.toFixed(1)}`);
    if (out.length) {
      // the named ones go back to the pen's middle (the next run crowds them again); an unnamed one (a lamb or a chick
      // bred here) by kind at the block it stands on
      for (const [name, kind] of named) await homeCmd('tp', `@e[type=${kind},name=${name}]`, String(pen.x + 3.5), String(F), String(pen.z + 4.5)).catch(() => undefined);
      for (const m of out) {
        const k = m.typeId.replace('minecraft:', '');
        await homeCmd('tp', `@e[type=${k},x=${Math.floor(m.location.x)},y=${Math.floor(m.location.y)},z=${Math.floor(m.location.z)},dx=0,dy=1,dz=0]`, String(pen.x + 3.5), String(F), String(pen.z + 4.5)).catch(() => undefined);
      }
    }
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
  /** the gate's open spells (ticks) since index `from` of `seen` */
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
    if (open !== undefined) out.push(-1); // still open
    return out;
  }

  interface Run {
    what: string;
    setup?(b: HomeBot): Promise<void>;
    /** sends the command and waits for its end; the end line */
    go(b: HomeBot): Promise<string>;
  }
  const command = (cmd: string, start: (s: string) => boolean, end: (s: string) => boolean, ms = 150_000) => async (b: HomeBot): Promise<string> => {
    const from = b.said.length;
    await b.command(cmd);
    const s = await b.reply(start, from, 20_000);
    if (end(s)) return s;
    return b.reply((x) => x !== s && end(x), from, ms);
  };
  const shear: Run = { what: '!shear', setup: async () => void (await summon('sheep', { x: pen.x + 3, y: F, z: pen.z + 4 })), go: command('!shear', (s) => s.startsWith('shearing ') || s.startsWith('shear: '), (s) => s.startsWith('shear: ')) };
  const eggs: Run = {
    what: '!eggs',
    setup: async (b) => {
      for (const dx of [1, 5]) await b.truth.ok('spawnitem', [pen.x + dx + 0.5, F + 0.2, pen.z + 5 + 0.5, 'egg', 1]);
      await sleep(1000);
    },
    go: command('!eggs', (s) => s.startsWith('picking up eggs') || s.startsWith('eggs: '), (s) => s.startsWith('eggs: ')),
  };
  const milk: Run = { what: '!milk', setup: (b) => give(b, 'bucket', 1), go: command('!milk', (s) => s.startsWith('milk: '), (s) => /^milk: \d+ milk bucket|^milk: (no|stopped|nothing)/.test(s)) };
  const breed = (kind: string, food: string): Run => ({
    what: `!breed ${kind} 1`,
    setup: (b) => give(b, food, 2),
    go: command(`!breed ${kind} 1`, (s) => s.startsWith('breeding') || s.startsWith('breed:'), (s) => s.startsWith('breed:')),
  });
  const getWool: Run = {
    what: '!get red_wool 1',
    setup: async () => void (await summon('sheep', { x: pen.x + 2, y: F, z: pen.z + 4 }, ['wololo'])),
    go: command('!get red_wool 1', (s) => /^get red_wool: (done|stopped|failed)/.test(s) || s.startsWith('getting red_wool'), (s) => /^get red_wool: (done|stopped|failed)/.test(s)),
  };
  const hunt: Run = { what: '!food 1 pen', go: command('!food 1 pen', (s) => s.startsWith('gathering '), (s) => s.startsWith('food: ')) };
  const chore: Run = {
    what: 'autoEggs chore',
    setup: async (b) => {
      for (const dx of [2, 4]) await b.truth.ok('spawnitem', [pen.x + dx + 0.5, F + 0.2, pen.z + 5 + 0.5, 'egg', 1]);
      await sleep(1000);
    },
    go: async (b) => {
      const logs0 = b.logs.length;
      b.settings.set('autoEggs', true);
      try {
        const l = await until(() => b.logs.slice(logs0).find((x) => x.includes(' eggs chore: ')), 90_000, 'the eggs chore ran');
        return l.replace(/.* eggs chore: /, 'eggs chore: ');
      } finally {
        b.settings.set('autoEggs', false);
      }
    },
  };
  const plan: Run[] = [shear, eggs, milk, breed('sheep', 'wheat'), getWool, hunt, breed('chicken', 'wheat_seeds'), milk, eggs, chore];

  beforeAll(async () => {
    await prepareServer();
    const settings = new RuntimeSettings();
    settings.applyStartup('autoFood', false); // the food chore would hunt the animals
    settings.applyStartup('autoUnload', false);
    const b = await startHomeBot('Gate', {}, { settings });
    bot = b;
    await teleport(b, centre(home));
    await b.truth.clearAround(centre(home), 56); // the herd's 40 round the pen: no animal of an earlier test in this area
    await clearAreaHome(b.truth, c, 24, 6);
    await truthLoaded(b.truth, 'pen', [pen.x, pen.y, pen.z, 7, 7]);
    for (const [dx, dz] of [[2, 3], [3, 3], [4, 3]] as const) await summon('sheep', { x: pen.x + dx, y: F, z: pen.z + dz });
    for (const [dx, dz] of [[2, 5], [3, 5], [4, 5]] as const) await summon('chicken', { x: pen.x + dx, y: F, z: pen.z + dz });
    for (const [dx, dz] of [[2, 4], [4, 4]] as const) await summon('cow', { x: pen.x + dx, y: F, z: pen.z + dz });
    await until(async () => ((await herd(b)).filter((m) => inside(m.location) && !m.baby).length >= 8 ? true : undefined), 15_000, 'eight grown animals in the pen');
    b.task.home!.set(home);
    await b.truth.ok('clear', [b.name]);
    await give(b, 'shears', 1);
    const w = b.built.mobility!.world;
    w.onBlockUpdate((p, _before, after) => {
      if (p.x === gate.x && p.y === gate.y && p.z === gate.z) seen.push([b.built.mobility!.loop.state.tick, classify(after).open]);
    });
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      bot.settings.set('autoEggs', false);
      for (const [name, kind] of named) await homeCmd('kill', `@e[type=${kind},name=${name}]`).catch(() => undefined);
      await bot.truth.clearAround(centre(home), 40).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf29 e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it(`${RUNS} runs of the pen chores with the animals crowded behind the gate: none gets out`, async () => {
    const b = bot!;
    const escapes: string[] = [];
    let entered = 0;
    for (let i = 0; i < RUNS; i++) {
      const run = plan[i % plan.length]!;
      await teleport(b, centre(home));
      await run.setup?.(b);
      await crowd();
      await sleep(300);
      const seen0 = seen.length;
      const logs0 = b.logs.length;
      const t0 = Date.now();
      let end: string;
      try {
        end = await run.go(b);
      } catch (e) {
        end = `(no end: ${(e as Error).message.slice(0, 160)})`;
      }
      await until(() => (b.processes.busy() ? undefined : true), 60_000, 'the bot idle').catch(() => undefined);
      await sleep(2000); // an animal that slipped out walks clear of the fence
      const out = await outside(b);
      const open = spells(seen0);
      if (open.length) entered++;
      const gateLines = b.logs.slice(logs0).filter((l) => l.includes(' gate ') && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
      note(`run ${i + 1} ${run.what}: "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; gate open (ticks) ${open.join(', ') || 'never'}; out: ${out.join(', ') || 'none'}${gateLines.length ? `; ${gateLines.join(' | ')}` : ''}`);
      if (out.length) escapes.push(`run ${i + 1} ${run.what}: ${out.join(', ')}`);
      expect(await gateShut(b), `the gate shut after run ${i + 1}`).toBe(true);
    }
    note(`escapes: ${escapes.length ? escapes.join('; ') : 'none'}; the gate opened in ${entered} of ${RUNS} runs`);
    expect(escapes).toEqual([]);
    expect(entered, 'the bot still goes into the pen').toBeGreaterThanOrEqual(Math.min(2, RUNS));
  }, 1_800_000);

  it('a hostile near: a walk through the crowded gate opens it at once (no 5 s wait), shuts it behind, none out', async () => {
    const b = bot!;
    // a zombie in a closed stone box 6 west of the gate, outside the pen (a mob needs a difficulty above peaceful)
    const zx = gate.x - 6;
    const zz = gate.z - 2;
    const box = (block: string, y0 = F - 1, y1 = F + 2) => homeCmd('fill', String(zx - 1), String(y0), String(zz - 1), String(zx + 1), String(y1), String(zz + 1), block, ...(block === 'stone' ? ['hollow'] : []));
    try {
      await teleport(b, centre(home));
      await homeCmd('difficulty', 'easy');
      await box('stone');
      await homeCmd('summon', 'zombie', String(zx + 0.5), String(F), String(zz + 0.5));
      await until(() => ([...b.built.mobility!.world.entities.values()].some((e) => e.type.endsWith('zombie')) ? true : undefined), 10_000, 'the zombie seen');
      for (const [to, what] of [[{ x: pen.x + 3, y: F, z: pen.z + 4 }, 'in'], [home, 'out']] as const) {
        await crowd();
        await sleep(300);
        const seen0 = seen.length;
        const logs0 = b.logs.length;
        const t0 = Date.now();
        const said0 = b.said.length;
        await b.command(`!goto ${to.x} ${to.y} ${to.z}`);
        await until(() => (b.processes.busy() ? true : undefined), 10_000, 'the walk begun').catch(() => undefined);
        await until(() => (b.processes.busy() ? undefined : true), 60_000, 'the walk over');
        const replies = b.said.slice(said0).join(' / ');
        const secs = (Date.now() - t0) / 1000;
        await sleep(2000);
        const lines = b.logs.slice(logs0).filter((l) => l.includes(' gate ') && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
        const me = b.built.mobility!.loop.state.pos;
        const out = await outside(b);
        note(`hostile near, walk ${what}: "${replies}" in ${secs.toFixed(1)} s; gate open (ticks) ${spells(seen0).join(', ') || 'never'}; out: ${out.join(', ') || 'none'}; ${lines.join(' | ')}`);
        expect(lines.some((l) => l.includes('waiting at the gate')), `no wait at the gate (walk ${what})`).toBe(false);
        expect(spells(seen0).length, `the gate opened (walk ${what})`).toBeGreaterThan(0);
        expect(inside(me), `the bot ${what} the pen`).toBe(what === 'in');
        expect(await gateShut(b), `the gate shut (walk ${what})`).toBe(true);
        expect(out).toEqual([]);
      }
    } finally {
      await homeCmd('kill', '@e[type=zombie]').catch(() => undefined);
      await homeCmd('difficulty', 'peaceful').catch(() => undefined);
      await box('air').catch(() => undefined);
      await box('grass_block', F - 1, F - 1).catch(() => undefined);
    }
  }, 240_000);

  it.skipIf(!MEASURE)('the open gateway with the bot in it and with no body in it: how many animals walk out in 30 s', async () => {
    const b = bot!;
    const openGate = (open: boolean) => homeCmd('setblock', String(gate.x), String(F), String(gate.z), 'fence_gate', `["minecraft:cardinal_direction"="north","open_bit"=${open},"in_wall_bit"=false]`);
    for (const body of [true, false]) {
      await teleport(b, body ? centre(gate) : centre(home));
      await crowd();
      await openGate(true);
      await sleep(30_000);
      await openGate(false);
      await sleep(500);
      const out = await outside(b);
      note(`gateway ${body ? 'with the bot in it' : 'with no body'}: ${out.length} out in 30 s (${out.join(', ') || 'none'})`);
    }
    await teleport(b, centre(home));
  }, 240_000);
});
