// e2e (tag @bds), Track RF38 (Realm check 37), docs/dev/farming.md "Terraced fields" and "Trampling": the owner's
// terraced field again, and farmland on every walk. On the Realm `!farm 8` worked 1 terrace of the field (every way down
// a terrace was a drop onto farmland, which Track RF37 made no move at all), and a plain `!home go` trampled a cell
// (since RF37 no walk but the farmer's had a farmland rule).
// On bds-home (flat, peaceful, truth pack, random ticks off): two terraces and the walkway of the Realm check's field,
// rebuilt block for block from test/unit/fixtures/terrace-field.json (T1 farmland x 358..364 at y 68, T2 x 365..371 at
// y 69, rows z -48..-31, the walkway z -49 1.5 over the terraces) in a private area (the fixture's 357 65 -50 at the
// area's x - 8, y -63, z - 10), walled round; every dirt cell of the terraces (old landings) tilled and planted, so
// every way down a terrace is a drop onto farmland, as on the field's upper terraces.
//   farm     `!farm` from T2 with a hoe and 16 carrots: both terraces harvested and planted, no farmland lost at the end
//            (before: T1 left and said).
//   price    a plain `!goto` from T2 to T1 with one way down onto dirt 14 rows off: the walk takes it, no landing on
//            farmland (before: straight down onto the farmland).
//   repair   the same walk with the dirt cell tilled again (no other way): the walks land on farmland; the first one
//            that tramples its cell (1 in 4 on BDS) tills and plants it again at once (before: left as dirt).
//   nohoe    the same with no hoe: the trampled cell left and said once in the log.
//   steps    Track RF40 (Realm check 38): T2 young, T1 ripe, `!farm` from T2 with a hoe: the run steps down onto T1;
//            again (T1 ripe again) until a landing tramples its cell. Each run ends done with T1 harvested and planted,
//            every step counted (a trampled landing ended its goto `unreachable`: before, the stand was left with the
//            no-hoe line and T1 said left), the end line counts the landings mended; each step lands on the cell its
//            line names (before: a cell past the one planned, 1.11 past the edge, every time).
// RF38_BEFORE=1: a run of the base source (the notes say `before`). Env: HOME_* (home-truth.ts), RF38_ONLY=a,b.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import type { BlockInfo, Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, HOME_CONTAINER, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const BEFORE = process.env.RF38_BEFORE === '1';
const skip = (k: string): boolean => process.env.RF38_ONLY !== undefined && !process.env.RF38_ONLY.split(',').includes(k);

interface Slice {
  size: Vec3;
  palette: [name: string, states: string][];
  rows: number[][];
}
const field = JSON.parse(readFileSync(new URL('../unit/fixtures/terrace-field.json', import.meta.url), 'utf8')) as Slice;
/** the fixture's own min corner (Realm coordinates). */
const FMIN = { x: 357, y: 65, z: -50 };
/** the terraces: soil y and x range (fixture coordinates); rows z -48..-31. */
const TERRACES = [
  { y: 68, x0: 358, x1: 364 },
  { y: 69, x0: 365, x1: 371 },
] as const;
const Z0 = -48;
const Z1 = -31;

/** console lines written to the server's stdin in one exec (rf37-smelt-home.test.ts). */
function consoleLines(lines: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('docker', ['exec', '-i', HOME_CONTAINER, 'sh', '-c', 'proc=$(find /proc -mindepth 2 -maxdepth 2 -name exe -lname "/data/bedrock_server-*" -printf "%h" -quit); [ -n "$proc" ] && cat > "$proc/fd/0"']);
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`console lines failed (${code}): ${err}`))));
    p.stdin.end(lines.join('\n') + '\n');
  });
}

/** the fixture's block states as console states (`"hanging"=1` is a boolean there). */
const consoleStates = (s: string): string => (s ? ` [${s.replace(/"hanging"=1/, '"hanging"=true').replace(/"hanging"=0/, '"hanging"=false')}]` : '');

describe.skipIf(!E2E)("@bds Track RF38: the Realm check's terraced field and farmland on every walk (bds-home)", () => {
  const area = privateArea();
  /** world = fixture + D. */
  const D = { x: area.x - 8 - FMIN.x, y: -63 - FMIN.y, z: area.z - 10 - FMIN.z };
  const at = (x: number, y: number, z: number): Vec3 => ({ x: x + D.x, y: y + D.y, z: z + D.z });
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  /** the fixture's cells, every dirt cell of the terraces with air over it tilled and planted (ripe carrots). */
  function cells(): Map<string, [string, string]> {
    const out = new Map<string, [string, string]>();
    let r = 0;
    for (let y = 0; y < field.size.y; y++)
      for (let z = 0; z < field.size.z; z++) {
        const row = field.rows[r++]!;
        let x = 0;
        for (let i = 0; i < row.length; i += 2) {
          const [name, states] = field.palette[row[i]!]!;
          for (let k = 0; k < row[i + 1]!; k++, x++) out.set(`${FMIN.x + x},${FMIN.y + y},${FMIN.z + z}`, [name, states]);
        }
      }
    for (const t of TERRACES)
      for (let x = t.x0; x <= t.x1; x++)
        for (let z = Z0; z <= Z1; z++) {
          if (out.get(`${x},${t.y},${z}`)?.[0] !== 'dirt' || out.get(`${x},${t.y + 1},${z}`)?.[0] !== 'air') continue;
          out.set(`${x},${t.y},${z}`, ['farmland', '"moisturized_amount"=7']);
          out.set(`${x},${t.y + 1},${z}`, ['carrots', '"growth"=7']);
        }
    return out;
  }
  const FIELD = cells();

  /** the build: a stone wall round the box 9 over its floor, the box cleared, then a fill per run of a block along x. */
  function buildLines(): string[] {
    const lo = at(FMIN.x, FMIN.y, FMIN.z);
    const hi = at(FMIN.x + field.size.x - 1, FMIN.y + field.size.y - 1, FMIN.z + field.size.z - 1);
    const out = [`fill ${lo.x - 1} ${lo.y} ${lo.z - 1} ${hi.x + 1} ${lo.y + 9} ${hi.z + 1} stone`, `fill ${lo.x} ${lo.y} ${lo.z} ${hi.x} ${hi.y} ${hi.z} air`];
    for (let y = FMIN.y; y < FMIN.y + field.size.y; y++)
      for (let z = FMIN.z; z < FMIN.z + field.size.z; z++) {
        let x = FMIN.x;
        while (x < FMIN.x + field.size.x) {
          const c = FIELD.get(`${x},${y},${z}`)!;
          let n = 1;
          while (x + n < FMIN.x + field.size.x && FIELD.get(`${x + n},${y},${z}`)!.join('|') === c.join('|')) n++;
          const p = at(x, y, z);
          if (c[0] !== 'air') out.push(`fill ${p.x} ${p.y} ${p.z} ${p.x + n - 1} ${p.y} ${p.z} ${c[0]}${consoleStates(c[1])}`);
          x += n;
        }
      }
    return out;
  }

  /** the cells the bot's model does not show as the build has them, with the setblock that fixes each. */
  function differing(b: HomeBot): { text: string; line: string }[] {
    const w = b.built.mobility!.world;
    const bad: { text: string; line: string }[] = [];
    for (const [k, [name, states]] of FIELD) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      const p = at(x, y, z);
      const got = w.blockAt(p)?.name;
      if (got !== name && !(got === 'dirt' && name === 'grass_block')) bad.push({ text: `${x} ${y} ${z} ${got} != ${name}`, line: `setblock ${p.x} ${p.y} ${p.z} ${name}${consoleStates(states)}` });
    }
    return bad;
  }

  async function sendAll(b: HomeBot, lines: string[]): Promise<void> {
    for (let i = 0; i < lines.length; i += 200) await consoleLines(lines.slice(i, i + 200));
    await b.truth.cmd('ping', [], 30_000 + lines.length * 100);
  }

  interface Crops {
    soil: (string | null)[];
    crop: (string | null)[];
    growth: number[];
  }
  /** each terrace's soil and crops now (truth), as fixture cells. */
  async function terraces(b: HomeBot): Promise<{ p: Vec3; soil: string; crop: string | null; growth: number }[]> {
    const out: { p: Vec3; soil: string; crop: string | null; growth: number }[] = [];
    for (const t of TERRACES) {
      const o = at(t.x0, t.y, Z0);
      const w = t.x1 - t.x0 + 1;
      const r = await truthLoaded<Crops>(b.truth, 'crops', [o.x, o.y, o.z, w, Z1 - Z0 + 1]);
      for (let i = 0; i < r.soil.length; i++) out.push({ p: { x: t.x0 + (i % w), y: t.y, z: Z0 + Math.floor(i / w) }, soil: (r.soil[i] ?? 'air').replace(/^minecraft:/, ''), crop: r.crop[i]?.replace(/^minecraft:/, '') ?? null, growth: r.growth[i] ?? -1 });
    }
    return out;
  }
  /** the field cells: fixture cells farmland in the build. */
  const FARMLAND = [...FIELD].filter(([, [n]]) => n === 'farmland').map(([k]) => k);

  /**
   * Watch a walk: the landings of a fall over 0.75 (the block under the feet) and every farmland of the terraces turned to
   * dirt or grass in the model (a trample: the server's own update).
   */
  function watch(b: HomeBot) {
    const m = b.built.mobility!;
    const landings: { p: Vec3; under: string; fall: number }[] = [];
    const trampled: Vec3[] = [];
    let top: number | undefined;
    const offStep = m.loop.onBeforeStep(() => {
      const s = m.loop.state;
      if (!s.onGround) top = Math.max(top ?? s.pos.y, s.pos.y);
      else if (top !== undefined) {
        const fall = top - s.pos.y;
        top = undefined;
        if (fall > 0.75) {
          const p = { x: Math.floor(s.pos.x) - D.x, y: Math.floor(s.pos.y - 0.1) - D.y, z: Math.floor(s.pos.z) - D.z };
          landings.push({ p, under: m.world.blockAt({ x: p.x + D.x, y: p.y + D.y, z: p.z + D.z })?.name ?? '?', fall });
        }
      }
    });
    const offUpd = m.world.onBlockUpdate((p: Vec3, before: BlockInfo | undefined, after: BlockInfo) => {
      if (before?.name === 'farmland' && /^(dirt|grass_block)$/.test(after.name)) trampled.push({ x: p.x - D.x, y: p.y - D.y, z: p.z - D.z });
    });
    return {
      landings,
      trampled,
      off: () => {
        offStep();
        offUpd();
      },
    };
  }

  /** `!goto` a T1 cell (fixture coordinates, its soil y) from T2; its reply, its ms, the landings and tramples. */
  async function walkDown(b: HomeBot, fromZ: number, to: Vec3) {
    await teleport(b, { ...at(369.5, 69.9375, fromZ + 0.5) });
    await b.built.mobility!.loop.waitTicks(10);
    const w = watch(b);
    const n = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    const g = at(to.x, to.y, to.z);
    await b.command(`!goto ${g.x} ${g.y} ${g.z}`);
    const reply = await until(() => b.said.slice(n).find((l) => !l.startsWith('walking to')), 60_000, 'the goto reply').catch(() => 'no reply');
    const ms = Date.now() - t0;
    // a trample's repair runs after the walk's end: give it time to finish
    if (w.trampled.length) await until(() => (b.logs.slice(logFrom).some((l) => l.includes('walk: trampled the farmland at')) ? true : undefined), 8_000, 'the repair').catch(() => undefined);
    await b.built.mobility!.loop.waitTicks(20);
    w.off();
    const logs = b.logs.slice(logFrom).filter((l) => /walk: trampled|trample/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    return { reply, ms, landings: w.landings, trampled: w.trampled, logs };
  }

  beforeAll(async () => {
    await prepareServer();
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const b = await startHomeBot('Rf38Field');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    const lo = at(FMIN.x, FMIN.y, FMIN.z);
    await teleport(b, { x: lo.x + 8.5, y: -60, z: lo.z - 4.5 }); // north of the box, on the flat ground: its chunks in view
    await clearAreaHome(b.truth, { x: area.x, z: area.z }, 20, 16);
    await sendAll(b, buildLines());
    await teleport(b, at(369.5, 69.9375, -38.5));
    await b.built.mobility!.loop.waitTicks(20);
    let bad = differing(b);
    for (let round = 0; bad.length && round < 2; round++) {
      await sendAll(b, bad.map((x) => x.line));
      await b.built.mobility!.loop.waitTicks(20);
      bad = differing(b);
    }
    expect(bad.slice(0, 10).map((x) => x.text), `${bad.length} cells differ`).toEqual([]);
    await b.truth.setHealth(b.name, 20);
  }, 600_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await clearAreaHome(bot.truth, { x: area.x, z: area.z }, 20, 16).catch(() => undefined);
      await bot.stop();
    }
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
    process.stdout.write(`[rf38-farmland e2e${BEFORE ? ' before' : ''}] BDS ${E2E_VERSION}, area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}\n`);
  }, 300_000);

  it.skipIf(skip('farm'))('farm: `!farm` from T2 with a hoe: both terraces harvested and planted, no farmland lost (before: T1 left)', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await b.truth.ok('give', [b.name, 'carrot', 16]);
    await teleport(b, at(369.5, 69.9375, -38.5));
    const before = await terraces(b);
    const ripe = before.filter((c) => c.crop === 'carrots' && c.growth >= 7).length;
    const farmland = before.filter((c) => c.soil === 'farmland').length;
    expect(farmland).toBe(FARMLAND.length);
    const w = watch(b);
    const n = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!farm');
    const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 20_000, 'farm process');
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 480_000))]);
    if (end === 'timeout') await b.command('!stop');
    const ms = Date.now() - t0;
    await b.built.mobility!.loop.waitTicks(20);
    w.off();
    const line = proc.task.endLine();
    const after = await terraces(b);
    const lost = after.filter((c, i) => before[i]!.soil === 'farmland' && c.soil !== 'farmland');
    const unplanted = after.filter((c, i) => before[i]!.soil === 'farmland' && c.crop !== 'carrots');
    const logs = b.logs.slice(logFrom);
    const count = (re: RegExp) => logs.filter((l) => re.test(l)).length;
    const st = proc.task.stats as typeof proc.task.stats & { landings?: number; landingsTrampled?: number };
    notes.push(
      `farm${BEFORE ? ' (before)' : ''}: ${end} in ${(ms / 1000).toFixed(1)} s: ${line}; ripe ${ripe}, harvested ${st.harvested}, planted ${st.planted}; farmland ${farmland}, lost at the end ${lost.length} (${lost.map((c) => `${c.p.x} ${c.p.y} ${c.p.z} ${c.soil}`).join(', ')}), unplanted ${unplanted.length}; landings on farmland ${w.landings.filter((l) => l.under === 'farmland').length} (trampled ${w.trampled.length}); steps down ${st.landings ?? '-'}; unreachable walks ${count(/goto unreachable|: unreachable/)}, left where it lies ${count(/left where it lies/)}, passed over ${count(/passed over/)}; said: ${b.said.slice(n).join(' | ')}`,
    );
    notes.push(...logs.filter((l) => /stepped down|walk: trampled|drops onto farmland|sweep of/.test(l)).slice(0, 16).map((l) => `  ${l.replace(/^\S+ \w+ /, '')}`));
    expect(end).toBe('done');
    expect(st.harvested).toBeGreaterThanOrEqual(ripe);
    expect(lost).toEqual([]);
    expect(unplanted).toEqual([]);
    expect(line).toMatch(/^farm: done, nothing left to harvest or plant/);
  }, 600_000);

  it.skipIf(skip('price'))('price: a plain `!goto` down a terrace walks round to the way down onto dirt, no landing on farmland (before: straight down)', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    // the one way down that lands on no farmland: T1's last column, 14 rows off the walk's line
    const way = at(364, 68, -32);
    await sendAll(b, [`setblock ${way.x} ${way.y + 1} ${way.z} air`, `setblock ${way.x} ${way.y} ${way.z} dirt`]);
    await until(() => (b.built.mobility!.world.blockAt(way)?.name === 'dirt' ? true : undefined), 10_000, 'the dirt way down in the model');
    const r = await walkDown(b, -46, { x: 360, y: 68, z: -46 });
    const farm = r.landings.filter((l) => l.under === 'farmland');
    notes.push(`price${BEFORE ? ' (before)' : ''}: ${r.reply} in ${(r.ms / 1000).toFixed(1)} s; landings ${r.landings.map((l) => `${l.p.x} ${l.p.y} ${l.p.z} ${l.under} (${l.fall.toFixed(2)})`).join(', ') || 'none'}; trampled ${r.trampled.length}`);
    // the dirt way down tilled and planted again for the next cases
    await sendAll(b, [`setblock ${way.x} ${way.y} ${way.z} farmland ["moisturized_amount"=7]`, `setblock ${way.x} ${way.y + 1} ${way.z} carrots ["growth"=0]`]);
    expect(r.reply).not.toMatch(/^goto:/);
    expect(farm).toEqual([]);
    expect(r.landings.some((l) => l.p.x === 364 && l.p.z === -32)).toBe(true);
  }, 180_000);

  /** walks down a terrace (each from a row of its own, no other way) until one tramples its cell or `tries` ran. */
  async function untilTrampled(b: HomeBot, label: string, tries: number) {
    const runs: Awaited<ReturnType<typeof walkDown>>[] = [];
    for (let i = 0; i < tries; i++) {
      const z = Z0 + 1 + ((i * 5) % (Z1 - Z0 - 1));
      const r = await walkDown(b, z, { x: 360, y: 68, z });
      runs.push(r);
      notes.push(`${label}${BEFORE ? ' (before)' : ''} try ${i + 1}: ${r.reply} in ${(r.ms / 1000).toFixed(1)} s; landings on farmland ${r.landings.filter((l) => l.under === 'farmland').length}; trampled ${r.trampled.map((p) => `${p.x} ${p.y} ${p.z}`).join(', ') || 'none'}${r.logs.length ? `; ${r.logs.join(' | ')}` : ''}`);
      if (r.trampled.length) break;
    }
    return runs;
  }

  it.skipIf(skip('repair'))('repair: no other way down, a hoe and carrots: the walk lands on farmland; a trampled cell tilled and planted again at once (before: dirt)', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await b.truth.ok('give', [b.name, 'carrot', 16]);
    const runs = await untilTrampled(b, 'repair', 16);
    const last = runs.at(-1)!;
    expect(runs.every((r) => r.landings.some((l) => l.under === 'farmland'))).toBe(true); // the only way: taken
    expect(last.trampled.length, 'no landing trampled in 16 tries (1 in 4 each)').toBeGreaterThan(0);
    const p = last.trampled[0]!;
    const g = at(p.x, p.y, p.z);
    const now = await truthLoaded<Crops>(b.truth, 'crops', [g.x, g.y, g.z, 1, 1]);
    notes.push(`repair${BEFORE ? ' (before)' : ''}: the cell ${p.x} ${p.y} ${p.z} after: ${now.soil[0]} / ${now.crop[0]}`);
    expect(now.soil[0]?.replace(/^minecraft:/, '')).toBe('farmland');
    expect(now.crop[0]?.replace(/^minecraft:/, '')).toBe('carrots');
    expect(last.logs.some((l) => /walk: trampled the farmland at .*; tilled and planted carrot again/.test(l))).toBe(true);
  }, 600_000);

  it.skipIf(skip('steps'))('steps: `!farm` steps down onto T1; a landing that tramples is a step made, mended and counted; it lands on the cell named (Track RF40)', async () => {
    const b = bot!;
    const t1 = FARMLAND.filter((k) => k.split(',')[1] === '68');
    const t2 = FARMLAND.filter((k) => k.split(',')[1] === '69');
    const set = (keys: string[], growth: number): string[] =>
      keys.flatMap((k) => {
        const [x, y, z] = k.split(',').map(Number) as [number, number, number];
        const p = at(x, y, z);
        return [`setblock ${p.x} ${p.y} ${p.z} farmland ["moisturized_amount"=7]`, `setblock ${p.x} ${p.y + 1} ${p.z} carrots ["growth"=${growth}]`];
      });
    const runs: { end: string; line: string; steps: number; trampled: number; named: string[]; landed: string[]; left: number; noHoe: number }[] = [];
    for (let run = 0; run < 8; run++) {
      await b.truth.ok('clear', [b.name]);
      await sendAll(b, [...set(t2, 0), ...set(t1, 7)]);
      await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
      await b.truth.ok('give', [b.name, 'carrot', 16]);
      await teleport(b, at(369.5, 69.9375, -38.5));
      await b.built.mobility!.loop.waitTicks(20);
      const w = watch(b);
      const n = b.said.length;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command('!farm');
      const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 20_000, 'farm process');
      const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 300_000))]);
      if (end === 'timeout') await b.command('!stop');
      await b.built.mobility!.loop.waitTicks(20);
      w.off();
      const line = proc.task.endLine();
      const logs = b.logs.slice(logFrom).map((l) => l.replace(/^\S+ \w+ /, ''));
      const said = b.said.slice(n);
      const named: string[] = [];
      for (const l of logs) {
        const m = /farm: stepped down onto the farmland at (-?\d+) (-?\d+) (-?\d+)/.exec(l);
        if (m) named.push(`${Number(m[1]) - D.x} ${Number(m[2]) - D.y} ${Number(m[3]) - D.z}`);
      }
      const after = await terraces(b);
      const left = after.filter((c) => c.p.y === 68 && FARMLAND.includes(`${c.p.x},${c.p.y},${c.p.z}`) && (c.soil !== 'farmland' || c.crop !== 'carrots' || c.growth >= 7)).length;
      const st = proc.task.stats as typeof proc.task.stats & { landings?: number; landingsTrampled?: number };
      const r = {
        end: String(end),
        line,
        steps: st.landings ?? 0,
        trampled: w.trampled.length,
        named,
        landed: w.landings.filter((l) => l.p.y === 68).map((l) => `${l.p.x} ${l.p.y} ${l.p.z}`),
        left,
        noHoe: said.filter((l) => l.includes('drops onto farmland (it would trample it)')).length,
      };
      runs.push(r);
      notes.push(`steps${BEFORE ? ' (before)' : ''} run ${run + 1}: ${r.end} in ${((Date.now() - t0) / 1000).toFixed(0)} s; steps ${r.steps}, landings seen ${r.landed.join(', ') || 'none'}, named ${r.named.join(', ') || 'none'}, trampled ${r.trampled}; T1 cells not done ${r.left}; no-hoe lines ${r.noHoe}; ${line}`);
      notes.push(...logs.filter((l) => /stepped down onto|walk: trampled|no step down|drops onto farmland/.test(l)).slice(0, 8).map((l) => `  ${l}`));
      if (r.trampled > 0) break;
    }
    for (const r of runs) {
      expect(r.end).toBe('done');
      expect(r.left).toBe(0);
      expect(r.noHoe).toBe(0);
      expect(r.steps).toBeGreaterThanOrEqual(1);
      expect(r.named.length).toBe(r.steps);
      expect(r.landed.slice(0, r.named.length)).toEqual(r.named); // each step landed on the cell its line names
      expect(r.line).not.toMatch(/chosen:/);
    }
    const hit = runs.find((r) => r.trampled > 0);
    expect(hit, 'no landing trampled in 8 runs (about 1 in 3 each)').toBeDefined();
    expect(hit!.line).toMatch(/stepped down a terrace onto farmland (once|\d+ times) \(the only way\), (1 landing|\d+ landings) trampled and tilled again/);
  }, 1_800_000);

  it.skipIf(skip('nohoe'))('nohoe: the same with no hoe: the trampled cell left and said once (before: said nowhere)', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'carrot', 16]);
    const runs = await untilTrampled(b, 'nohoe', 16);
    const last = runs.at(-1)!;
    expect(last.trampled.length, 'no landing trampled in 16 tries (1 in 4 each)').toBeGreaterThan(0);
    const p = last.trampled[0]!;
    const g = at(p.x, p.y, p.z);
    const now = await truthLoaded<Crops>(b.truth, 'crops', [g.x, g.y, g.z, 1, 1]);
    expect(now.soil[0]?.replace(/^minecraft:/, '')).not.toBe('farmland');
    expect(last.logs.filter((l) => new RegExp(`walk: trampled the farmland at ${g.x} ${g.y} ${g.z} .*no hoe carried to till it again`).test(l))).toHaveLength(1);
  }, 600_000);
});
