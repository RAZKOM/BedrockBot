// e2e (tag @bds), Track RF30, docs/food.md "The pen gate": a penned animal never leaves its pen and is never killed by a
// job that did not ask to kill that pen's animals. On bds-home (flat, peaceful, truth pack). One afk-task bot (walking,
// the CLI's wiring, settings in memory, autoFood and autoUnload off) in its own random area; home at the area's centre;
// a 7 x 7 oak-fence pen 6 blocks east with its gate shut on the north side, and in it 4 sheep, 2 chickens and 2 cows,
// each named so the test can move it. One of the chickens is the resting one: on the Realm (check 30) a chicken sat
// against the inside of the gate by itself, the forced open let it out on every exit (3 of 3), and it blocked every
// pen job from outside.
//   resting  10 runs of the pen jobs, half started inside the pen (the exit) and half outside it (the entry, and the
//            exit after the work): `!shear`, `!eggs`, `!milk`, `!breed sheep 1`, `!goto` in and out, `!breed chicken
//            1`. Before each run the animals are spread in the pen and the resting chicken is held in the cell inside
//            the gate, pressed against it (truth:tp every 300 ms while the gate is shut, until the gate
//            is seen open or the bot holds a food chickens follow: a resting chicken still follows seeds). After each:
//            every food animal within 40 of the pen is inside it, the gate shut; one out fails the case. A run started
//            inside must end outside (the exit), and the bot must get into the pen in at least 2 of the runs started
//            outside (the entry: on e65d61f2 the gate stayed shut and it never got in).
//   get      `!get white_wool 1` with no shears, no iron and only penned sheep near: none killed, none out, and the
//            end line says the sheep near are penned (e65d61f2: `!kill sheep 1` killed a pen sheep over the fence)
//   hunt     `!food 1 pen` from just outside the fence by the animals crowded behind the gate, the resting chicken
//            held at it: at most one kill (e65d61f2 on the Realm: the drops of the first lay behind the crowd, and a
//            second sheep was killed)
//   measure  (RF30_MEASURE=1) the ways out of a pen with an animal at its gate, measured: a block standing inside by the
//            fence with the animals crowded round it for 30 s (do they climb out over it?); the lure (seeds in the
//            hand at the pen's far side: how long until the chicken has left the gate); the push (the bot walks
//            along the fence into the chicken: how far it moves)
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts; default bds-home on 19196), HOME_VERBOSE=1,
// RF30_NOTES=<file>, RF30_MEASURE=1, RF30_RUNS=<n> (default 10), RF30_ONLY=resting|get|hunt|measure.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { classify } from '../../src/skills/terrain/classify.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const tag = Math.random().toString(36).slice(2, 6);
const OUT = process.env.RF30_NOTES;
const MEASURE = process.env.RF30_MEASURE === '1';
const RUNS = Number(process.env.RF30_RUNS ?? 10);
const ONLY = process.env.RF30_ONLY;
const runs = (what: string): boolean => !ONLY || ONLY.split(',').includes(what);

interface Mob {
  entityId: string;
  typeId: string;
  baby: boolean;
  location: Vec3;
}

describe.skipIf(!E2E)('@bds home: a pen animal stays in its pen and alive (Track RF30)', () => {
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
  /**
   * the resting chicken's place: the cell inside the gate, pressed against it (0.85 from its middle). Held in the gate's
   * own cell (z + 0.9) by truth:tp it was pushed out through the shut gate by the server now and then (on e65d61f2 and
   * on the new code alike, with the gate never opened: out north of the gate, then along the fence to the corners)
   */
  const rest = { x: gate.x + 0.5, y: F, z: gate.z + 1.35 };
  /** inside the fence's centre lines (an animal pressed against the fence or the shut gate from inside stands a little in its cell) */
  const inside = (p: Vec3): boolean => p.x > pen.x + 0.5 && p.x < pen.x + 6.5 && p.z > pen.z + 0.5 && p.z < pen.z + 6.5;
  /** the bot's feet strictly within the pen's interior */
  const botIn = (p: Vec3): boolean => p.x > pen.x + 1 && p.x < pen.x + 6 && p.z > pen.z + 1 && p.z < pen.z + 6;
  /** the animals the test moves: name -> kind */
  const named = new Map<string, string>();
  let resting = '';
  /** the gate's opens and closes as the bot saw them: [tick, open] */
  const seen: [bigint, boolean][] = [];
  /** the resting chicken held at the gate: on while `pin.on` */
  const pin = { on: false, timer: undefined as NodeJS.Timeout | undefined };

  async function summon(kind: string, at: Vec3, events: string[] = []): Promise<string> {
    const name = `${kind[0]!.toUpperCase()}${named.size}${tag}`;
    await homeCmd('summon', kind, String(at.x + 0.5), String(F), String(at.z + 0.5), '0', '0', 'minecraft:entity_born', name);
    await sleep(300);
    for (const e of ['minecraft:ageable_grow_up', ...events]) await homeCmd('event', 'entity', `@e[type=${kind},name=${name}]`, e);
    await homeCmd('tag', `@e[type=${kind},name=${name}]`, 'add', `rf30${tag}`);
    named.set(name, kind);
    return name;
  }
  /** before a case: no food animal but the test's own near the pen (a lamb, an escapee of an earlier case put back), no items, every one of the test's in the pen */
  async function tidy(b: HomeBot): Promise<void> {
    const at = `x=${pen.x + 3},y=${F},z=${pen.z + 3},r=40`;
    for (const k of ['sheep', 'chicken', 'cow', 'pig']) await homeCmd('kill', `@e[type=${k},tag=!rf30${tag},${at}]`).catch(() => undefined);
    await homeCmd('kill', `@e[type=item,${at}]`).catch(() => undefined);
    await outside(b);
    await sleep(500);
  }
  const tpNamed = (name: string, p: Vec3): Promise<void> => homeCmd('tp', `@e[type=${named.get(name)!},name=${name}]`, String(p.x), String(p.y), String(p.z)).catch(() => undefined);
  /** the named animals spread over the pen's back rows (not the resting one) */
  async function spread(): Promise<void> {
    const spots: [number, number][] = [[1, 5], [3, 5], [5, 5], [1, 4], [5, 4], [2, 5], [4, 5], [3, 4]];
    let i = 0;
    for (const name of named.keys()) {
      if (name === resting) continue;
      const [dx, dz] = spots[i++ % spots.length]!;
      await tpNamed(name, { x: pen.x + dx + 0.5, y: F, z: pen.z + dz + 0.5 });
    }
  }
  /** the named animals into the two rows right behind the gate (the crowd of RC29 and RC30) */
  async function crowd(): Promise<void> {
    const spots: [number, number][] = [[-1, 1], [1, 1], [0, 2], [-1, 2], [1, 2], [-2, 1], [2, 1], [-2, 2], [2, 2]];
    let i = 0;
    for (const name of named.keys()) {
      if (name === resting) continue;
      const [dx, dz] = spots[i++ % spots.length]!;
      await tpNamed(name, { x: gate.x + dx + 0.5, y: F, z: gate.z + dz + 0.5 });
    }
  }
  const gateOpenNow = (b: HomeBot): boolean => {
    const blk = b.built.mobility!.world.blockAt(gate);
    return blk ? classify(blk).open : false;
  };
  const holdsChickenFood = (b: HomeBot): boolean => {
    const inv = b.built.mobility!.world.inventory;
    const s = inv.slots[inv.selected];
    return !!s && /seeds|pitcher_pod/.test(s.name);
  };
  /** hold the resting chicken at the gate (every 300 ms) until the gate opens or the bot holds seeds */
  function startPin(b: HomeBot): void {
    stopPin();
    pin.on = true;
    const seen0 = seen.length;
    pin.timer = setInterval(() => {
      if (!pin.on) return;
      if (seen.slice(seen0).some(([, o]) => o) || gateOpenNow(b) || holdsChickenFood(b)) {
        pin.on = false; // a resting chicken still walks away from an open gate, and follows seeds
        return;
      }
      void tpNamed(resting, rest);
    }, 300);
  }
  function stopPin(): void {
    pin.on = false;
    if (pin.timer) clearInterval(pin.timer);
    pin.timer = undefined;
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
      for (const name of named.keys()) await tpNamed(name, { x: pen.x + 3.5, y: F, z: pen.z + 4.5 });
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
  const adults = async (b: HomeBot, kind: string): Promise<number> => (await herd(b)).filter((m) => m.typeId === `minecraft:${kind}` && !m.baby).length;

  interface Run {
    what: string;
    /** where the run starts: in the pen (its exit) or outside (its entry and exit) */
    from: 'in' | 'out';
    /** where the bot ends (default outside) */
    to?: 'in' | 'out';
    setup?(b: HomeBot): Promise<void>;
    /** sends the command and waits for its end; the end line */
    go(b: HomeBot): Promise<string>;
  }
  const command = (cmd: string, start: (s: string) => boolean, end: (s: string) => boolean, ms = 180_000) => async (b: HomeBot): Promise<string> => {
    const from = b.said.length;
    await b.command(cmd);
    const s = await b.reply(start, from, 20_000);
    if (end(s)) return s;
    return b.reply((x) => x !== s && end(x), from, ms);
  };
  const walkTo = (to: Vec3) => async (b: HomeBot): Promise<string> => {
    const said0 = b.said.length;
    await b.command(`!goto ${to.x} ${to.y} ${to.z}`);
    await until(() => (b.processes.busy() ? true : undefined), 10_000, 'the walk begun').catch(() => undefined);
    await until(() => (b.processes.busy() ? undefined : true), 120_000, 'the walk over');
    return b.said.slice(said0).join(' / ');
  };
  const shear = (from: 'in' | 'out'): Run => ({ what: '!shear', from, setup: async () => void (await summon('sheep', { x: pen.x + 3, y: F, z: pen.z + 5 })), go: command('!shear', (s) => s.startsWith('shearing ') || s.startsWith('shear: '), (s) => s.startsWith('shear: ')) });
  const eggs = (from: 'in' | 'out'): Run => ({
    what: '!eggs',
    from,
    setup: async (b) => {
      for (const dx of [1, 5]) await b.truth.ok('spawnitem', [pen.x + dx + 0.5, F + 0.2, pen.z + 5 + 0.5, 'egg', 1]);
      await sleep(1000);
    },
    go: command('!eggs', (s) => s.startsWith('picking up eggs') || s.startsWith('eggs: '), (s) => s.startsWith('eggs: ')),
  });
  const milk = (from: 'in' | 'out'): Run => ({ what: '!milk', from, setup: (b) => give(b, 'bucket', 1), go: command('!milk', (s) => s.startsWith('milk: '), (s) => /^milk: \d+ milk bucket|^milk: (no|stopped|nothing)|^milk: .*(gate|short)/.test(s)) });
  const breed = (kind: string, food: string, from: 'in' | 'out'): Run => ({
    what: `!breed ${kind} 1`,
    from,
    setup: (b) => give(b, food, 2),
    go: command(`!breed ${kind} 1`, (s) => s.startsWith('breeding') || s.startsWith('breed:'), (s) => s.startsWith('breed:')),
  });
  const gotoIn: Run = { what: '!goto into the pen', from: 'out', to: 'in', go: walkTo({ x: pen.x + 3, y: F, z: pen.z + 4 }) };
  const gotoOut: Run = { what: '!goto out of the pen', from: 'in', go: walkTo(home) };
  const plan: Run[] = [shear('in'), eggs('out'), milk('in'), breed('sheep', 'wheat', 'out'), gotoIn, gotoOut, shear('out'), eggs('in'), milk('out'), breed('chicken', 'wheat_seeds', 'in')];

  beforeAll(async () => {
    await prepareServer();
    const settings = new RuntimeSettings();
    settings.applyStartup('autoFood', false); // the food chore would hunt the animals
    settings.applyStartup('autoUnload', false);
    const b = await startHomeBot('Cross', {}, { settings });
    bot = b;
    await teleport(b, centre(home));
    await b.truth.clearAround(centre(home), 56); // the herd's 40 round the pen: no animal of an earlier test in this area
    await clearAreaHome(b.truth, c, 24, 6);
    await truthLoaded(b.truth, 'pen', [pen.x, pen.y, pen.z, 7, 7]);
    for (const [dx, dz] of [[2, 3], [3, 3], [4, 3], [3, 5]] as const) await summon('sheep', { x: pen.x + dx, y: F, z: pen.z + dz });
    resting = await summon('chicken', { x: pen.x + 3, y: F, z: pen.z + 1 });
    await summon('chicken', { x: pen.x + 4, y: F, z: pen.z + 5 });
    for (const [dx, dz] of [[2, 4], [4, 4]] as const) await summon('cow', { x: pen.x + dx, y: F, z: pen.z + dz });
    await until(async () => ((await herd(b)).filter((m) => inside(m.location) && !m.baby).length >= 8 ? true : undefined), 15_000, 'eight grown animals in the pen');
    b.task.home!.set(home);
    await b.truth.ok('clear', [b.name]);
    await give(b, 'cobblestone', 16);
    await give(b, 'stone_pickaxe', 1); // the step over the fence digs its cobblestone again in a moment
    await give(b, 'shears', 1);
    const w = b.built.mobility!.world;
    w.onBlockUpdate((p, _before, after) => {
      if (p.x === gate.x && p.y === gate.y && p.z === gate.z) seen.push([b.built.mobility!.loop.state.tick, classify(after).open]);
    });
  }, 240_000);

  afterAll(async () => {
    stopPin();
    if (bot) {
      bot.settings.set('autoEggs', false);
      for (const [name, kind] of named) await homeCmd('kill', `@e[type=${kind},name=${name}]`).catch(() => undefined);
      await bot.truth.clearAround(centre(home), 40).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf30 e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it.skipIf(!runs('resting'))(`${RUNS} runs of the pen jobs with a chicken resting against the inside of the gate: none gets out, the bot gets out and in`, async () => {
    const b = bot!;
    const escapes: string[] = [];
    const stuck: string[] = [];
    const stayed: string[] = []; // ended in the wrong place with the line why (the brief's last resort)
    let crossedOut = 0; // from in, ended out: past the resting chicken
    let entered = 0;
    let fromOut = 0;
    await tidy(b);
    for (let i = 0; i < RUNS; i++) {
      const run = plan[i % plan.length]!;
      await teleport(b, run.from === 'in' ? { x: pen.x + 3.5, y: F, z: pen.z + 3.5 } : centre(home));
      await run.setup?.(b);
      await spread();
      await tpNamed(resting, rest);
      startPin(b);
      await sleep(600);
      const seen0 = seen.length;
      const logs0 = b.logs.length;
      const t0 = Date.now();
      let wasIn = false;
      const watch = setInterval(() => {
        if (botIn(b.built.mobility!.loop.state.pos)) wasIn = true;
      }, 100);
      let end: string;
      try {
        end = await run.go(b);
      } catch (e) {
        end = `(no end: ${(e as Error).message.slice(0, 160)})`;
      }
      await until(() => (b.processes.busy() ? undefined : true), 90_000, 'the bot idle').catch(() => undefined);
      clearInterval(watch);
      stopPin();
      await sleep(2000); // an animal that slipped out walks clear of the fence
      const me = b.built.mobility!.loop.state.pos;
      const endIn = botIn(me);
      const out = await outside(b);
      const open = spells(seen0);
      if (run.from === 'out') {
        fromOut++;
        if (wasIn) entered++;
      }
      const want = run.to ?? 'out';
      const lines = b.logs.slice(logs0).filter((l) => /( gate |pen:|step|lure|aside)/.test(l) && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
      // the brief's last resort: no way out (or in) that keeps the animals in, and no need to force the gate: the
      // bot stays where it is and says why (`pen: I stay in the pen ...`, `pen: not into the pen ...`)
      if ((want === 'in') !== endIn) {
        const said = lines.some((l) => (endIn ? /pen: I stay in the pen/ : /pen: not into the pen/).test(l));
        if (said) stayed.push(`run ${i + 1} ${run.what}`);
        else stuck.push(`run ${i + 1} ${run.what}: ended ${endIn ? 'in' : 'out of'} the pen with no line why`);
      } else if (run.from !== want && run.from === 'in') crossedOut++;
      note(`resting run ${i + 1} ${run.what} (from ${run.from}): "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; in the pen ${wasIn ? 'yes' : 'no'}, ends ${endIn ? 'in' : 'out'}; gate open (ticks) ${open.join(', ') || 'never'}; out: ${out.join(', ') || 'none'}${lines.length ? `; ${lines.join(' | ')}` : ''}`);
      if (out.length) escapes.push(`run ${i + 1} ${run.what}: ${out.join(', ')}`);
      expect(await gateShut(b), `the gate shut after run ${i + 1}`).toBe(true);
    }
    note(`resting: escapes ${escapes.length ? escapes.join('; ') : 'none'}; into the pen in ${entered} of ${fromOut} runs from outside; out of the pen past the chicken in ${crossedOut} runs; stayed with a line: ${stayed.join(', ') || 'none'}; ${stuck.length ? stuck.join('; ') : 'no run ended in the wrong place unsaid'}`);
    expect(escapes).toEqual([]);
    expect(stuck).toEqual([]);
    expect(crossedOut, 'the bot gets out of the pen past the resting chicken').toBeGreaterThanOrEqual(2);
    expect(entered, 'the bot gets into the pen past the resting chicken').toBeGreaterThanOrEqual(Math.min(2, fromOut));
  }, 2_400_000);

  it.skipIf(!runs('get'))('`!get white_wool 1` with no shears and only penned sheep near: none killed, none out, the end line says why', async () => {
    const b = bot!;
    await tidy(b);
    await teleport(b, centre(home));
    await b.truth.ok('clear', [b.name]); // no shears, no iron: the get goes to the hunt
    await give(b, 'cobblestone', 16);
    await spread();
    await tpNamed(resting, { x: pen.x + 1.5, y: F, z: pen.z + 2.5 });
    await sleep(500);
    const sheep0 = await adults(b, 'sheep');
    const seen0 = seen.length;
    const logs0 = b.logs.length;
    const t0 = Date.now();
    let end: string;
    try {
      end = await command('!get white_wool 1', (s) => s.startsWith('getting ') || s.startsWith('get white_wool: '), (s) => s.startsWith('get white_wool: '))(b);
    } catch (e) {
      end = `(no end: ${(e as Error).message.slice(0, 160)})`;
    }
    await until(() => (b.processes.busy() ? undefined : true), 60_000, 'the bot idle').catch(() => undefined);
    await sleep(2000);
    const sheep1 = await adults(b, 'sheep');
    const out = await outside(b);
    const lines = b.logs.slice(logs0).filter((l) => /(kill|pen|get white_wool)/.test(l) && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
    note(`get: "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; sheep ${sheep0} -> ${sheep1}; gate open (ticks) ${spells(seen0).join(', ') || 'never'}; out: ${out.join(', ') || 'none'}; ${lines.join(' | ')}`);
    expect(sheep1, 'no pen sheep killed').toBe(sheep0);
    expect(out).toEqual([]);
    expect(end).toMatch(/pen/);
    expect(await gateShut(b)).toBe(true);
    await give(b, 'shears', 1);
  }, 300_000);

  it.skipIf(!runs('hunt'))('`!food 1 pen` with the animals crowded behind the gate and the chicken resting at it: one kill, as asked', async () => {
    const b = bot!;
    await tidy(b);
    await give(b, 'cobblestone', 16); // as the pen jobs' runs: a block to step over the fence on
    await give(b, 'stone_pickaxe', 1);
    // the bot outside the north fence by the crowd (RC30: the kill over the fence, its drops behind the crowded gate)
    await teleport(b, { x: gate.x + 2.5, y: F, z: gate.z - 1.5 });
    await crowd();
    await tpNamed(resting, rest);
    startPin(b);
    await sleep(600);
    const before = (await herd(b)).filter((m) => !m.baby).length;
    const seen0 = seen.length;
    const logs0 = b.logs.length;
    const t0 = Date.now();
    let end: string;
    try {
      end = await command('!food 1 pen', (s) => s.startsWith('gathering ') || s.startsWith('food: '), (s) => s.startsWith('food: '))(b);
    } catch (e) {
      end = `(no end: ${(e as Error).message.slice(0, 160)})`;
    }
    await until(() => (b.processes.busy() ? undefined : true), 90_000, 'the bot idle').catch(() => undefined);
    stopPin();
    await sleep(2000);
    const out = await outside(b);
    const after = (await herd(b)).filter((m) => !m.baby).length;
    const kills = before - after;
    const lines = b.logs.slice(logs0).filter((l) => /(food:|kill| gate |pen:|step)/.test(l) && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
    note(`hunt: "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; ${kills} killed; gate open (ticks) ${spells(seen0).join(', ') || 'never'}; out: ${out.join(', ') || 'none'}; ${lines.join(' | ')}`);
    expect(kills, 'kills for 1 food item').toBe(1);
    expect(out).toEqual([]);
    expect(await gateShut(b)).toBe(true);
  }, 300_000);

  it.skipIf(!MEASURE || !runs('measure'))('measure: a block by the fence with the animals round it; the lure; the push', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    // 1. the climb: a cobblestone inside by the west fence's middle, every animal round it, 30 s, twice
    const block = { x: pen.x + 1, y: F, z: pen.z + 3 };
    for (let round = 0; round < 2; round++) {
      await teleport(b, centre(home));
      await homeCmd('setblock', String(block.x), String(F), String(block.z), 'cobblestone');
      const ring: [number, number][] = [[0, -1], [0, 1], [1, 0], [1, -1], [1, 1], [2, 0], [0, -2], [0, 2]];
      let i = 0;
      for (const name of named.keys()) {
        const [dx, dz] = ring[i++ % ring.length]!;
        await tpNamed(name, { x: block.x + dx + 0.5, y: F, z: block.z + dz + 0.5 });
      }
      await sleep(30_000);
      const out = await outside(b);
      const onTop = (await herd(b)).filter((m) => m.location.y > F + 0.5).length;
      note(`measure climb ${round + 1}: a block inside by the fence, ${named.size} animals round it for 30 s: ${out.length} out (${out.join(', ') || 'none'}), ${onTop} standing higher than the floor at the end`);
      await homeCmd('setblock', String(block.x), String(F), String(block.z), 'air');
    }
    // 2. the lure: the chicken held at the gate, the bot at the far row with seeds in the hand
    await give(b, 'wheat_seeds', 4);
    for (let round = 0; round < 3; round++) {
      await spread();
      await teleport(b, { x: pen.x + 3.5, y: F, z: pen.z + 5.5 });
      await tpNamed(resting, rest);
      await sleep(500);
      const inv = mob.world.inventory;
      const seedSlot = inv.slots.findIndex((s, k) => k < 9 && !!s && s.name.endsWith('wheat_seeds'));
      const other = inv.slots.findIndex((s, k) => k < 9 && !s?.name.endsWith('seeds'));
      if (seedSlot < 0) {
        note('measure lure: no seeds in the hotbar');
        break;
      }
      b.task.pve!.hotbar.select(seedSlot);
      const t0 = Date.now();
      let left: number | undefined;
      while (Date.now() - t0 < 12_000) {
        const chickens = (await herd(b)).filter((m) => m.typeId === 'minecraft:chicken');
        const nearGate = chickens.filter((m) => Math.hypot(m.location.x - (gate.x + 0.5), m.location.z - (gate.z + 0.5)) <= 2);
        if (nearGate.length === 0) {
          left = Date.now() - t0;
          break;
        }
        await sleep(250);
      }
      b.task.pve!.hotbar.select(Math.max(0, other));
      // back to the gate: does it come back?
      await mob.skills.goto({ type: 'near', p: { x: gate.x + 0.5, y: F, z: gate.z + 1.8 }, r: 0.6 }, { timeoutTicks: 200 });
      await sleep(1000);
      const back = (await herd(b)).filter((m) => m.typeId === 'minecraft:chicken' && Math.hypot(m.location.x - (gate.x + 0.5), m.location.z - (gate.z + 0.5)) <= 2).length;
      note(`measure lure ${round + 1}: seeds held 5 from the gate: ${left === undefined ? 'the chicken stayed at the gate 12 s' : `no chicken within 2 of the gate after ${(left / 1000).toFixed(1)} s`}; after the walk back to the gate (seeds away): ${back} chicken(s) within 2 of it`);
    }
    // 3. the push: the chicken held at the gate, the bot walks along the inside of the fence into it from the east
    for (let round = 0; round < 3; round++) {
      await spread();
      await teleport(b, { x: gate.x + 2.5, y: F, z: gate.z + 1.5 });
      await tpNamed(resting, rest);
      await sleep(400);
      const start = (await herd(b)).find((m) => m.typeId === 'minecraft:chicken' && Math.hypot(m.location.x - rest.x, m.location.z - rest.z) < 0.6)?.location;
      await mob.skills.goto({ type: 'near', p: { x: gate.x - 2 + 0.5, y: F, z: gate.z + 1.5 }, r: 0.5 }, { timeoutTicks: 120 });
      await sleep(500);
      const chickens = (await herd(b)).filter((m) => m.typeId === 'minecraft:chicken');
      const near = chickens.map((m) => Math.hypot(m.location.x - (gate.x + 0.5), m.location.z - (gate.z + 0.5))).sort((a, b2) => a - b2)[0];
      note(`measure push ${round + 1}: chicken at ${start ? `${start.x.toFixed(2)} ${start.z.toFixed(2)}` : '?'}; after the bot walked 4 along the fence through it: nearest chicken ${near?.toFixed(2) ?? '?'} from the gate's middle`);
    }
    await outside(b);
  }, 600_000);
});
