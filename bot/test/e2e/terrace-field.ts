// e2e helper (Track RF38, shared since Track RF51): the Realm check's terraced field rebuilt block for block on
// bds-home from test/unit/fixtures/terrace-field.json (two terraces: T1 farmland x 358..364 at y 68, T2 x 365..371 at y
// 69, rows z -48..-31, the walkway z -49 1.5 over them), walled round, every dirt cell of the terraces with air over it
// (an old landing) tilled and planted, so every way down a terrace is a drop onto farmland, as on the field's upper
// terraces. Fixture coordinates are the Realm's; `at` moves them into the test's area.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Vec3 } from '../../src/world/types.ts';
import { HOME_CONTAINER, truthLoaded, type HomeBot } from './home-truth.ts';

interface Slice {
  size: Vec3;
  palette: [name: string, states: string][];
  rows: number[][];
}
const SLICE = JSON.parse(readFileSync(new URL('../unit/fixtures/terrace-field.json', import.meta.url), 'utf8')) as Slice;
/** the fixture's own min corner (Realm coordinates). */
export const FMIN = { x: 357, y: 65, z: -50 };
/** the terraces: soil y and x range (fixture coordinates); rows z -48..-31. */
export const TERRACES = [
  { y: 68, x0: 358, x1: 364 },
  { y: 69, x0: 365, x1: 371 },
] as const;
export const Z0 = -48;
export const Z1 = -31;

/** console lines written to the server's stdin in one exec (rf37-smelt-home.test.ts). */
export function consoleLines(lines: string[]): Promise<void> {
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
export const consoleStates = (s: string): string => (s ? ` [${s.replace(/"hanging"=1/, '"hanging"=true').replace(/"hanging"=0/, '"hanging"=false')}]` : '');

interface Crops {
  soil: (string | null)[];
  crop: (string | null)[];
  growth: number[];
}

/** The field moved by `D` (world = fixture + D). */
export class TerraceField {
  /** the fixture's cells, every dirt cell of the terraces with air over it tilled and planted (ripe carrots). */
  readonly cells: Map<string, [string, string]>;
  /** the field cells: fixture cells farmland in the build. */
  readonly farmland: string[];
  readonly D: Vec3;

  constructor(D: Vec3) {
    this.D = D;
    const out = new Map<string, [string, string]>();
    let r = 0;
    for (let y = 0; y < SLICE.size.y; y++)
      for (let z = 0; z < SLICE.size.z; z++) {
        const row = SLICE.rows[r++]!;
        let x = 0;
        for (let i = 0; i < row.length; i += 2) {
          const [name, states] = SLICE.palette[row[i]!]!;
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
    this.cells = out;
    this.farmland = [...out].filter(([, [n]]) => n === 'farmland').map(([k]) => k);
  }

  readonly at = (x: number, y: number, z: number): Vec3 => ({ x: x + this.D.x, y: y + this.D.y, z: z + this.D.z });

  /** the build: a stone wall round the box 9 over its floor, the box cleared, then a fill per run of a block along x. */
  buildLines(): string[] {
    const lo = this.at(FMIN.x, FMIN.y, FMIN.z);
    const hi = this.at(FMIN.x + SLICE.size.x - 1, FMIN.y + SLICE.size.y - 1, FMIN.z + SLICE.size.z - 1);
    const out = [`fill ${lo.x - 1} ${lo.y} ${lo.z - 1} ${hi.x + 1} ${lo.y + 9} ${hi.z + 1} stone`, `fill ${lo.x} ${lo.y} ${lo.z} ${hi.x} ${hi.y} ${hi.z} air`];
    for (let y = FMIN.y; y < FMIN.y + SLICE.size.y; y++)
      for (let z = FMIN.z; z < FMIN.z + SLICE.size.z; z++) {
        let x = FMIN.x;
        while (x < FMIN.x + SLICE.size.x) {
          const c = this.cells.get(`${x},${y},${z}`)!;
          let n = 1;
          while (x + n < FMIN.x + SLICE.size.x && this.cells.get(`${x + n},${y},${z}`)!.join('|') === c.join('|')) n++;
          const p = this.at(x, y, z);
          if (c[0] !== 'air') out.push(`fill ${p.x} ${p.y} ${p.z} ${p.x + n - 1} ${p.y} ${p.z} ${c[0]}${consoleStates(c[1])}`);
          x += n;
        }
      }
    return out;
  }

  /** the min and max corner of the build's box (world coordinates). */
  box(): { lo: Vec3; hi: Vec3 } {
    return { lo: this.at(FMIN.x, FMIN.y, FMIN.z), hi: this.at(FMIN.x + SLICE.size.x - 1, FMIN.y + SLICE.size.y - 1, FMIN.z + SLICE.size.z - 1) };
  }

  /** the cells the bot's model does not show as the build has them, with the setblock that fixes each. */
  differing(b: HomeBot): { text: string; line: string }[] {
    const w = b.built.mobility!.world;
    const bad: { text: string; line: string }[] = [];
    for (const [k, [name, states]] of this.cells) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      const p = this.at(x, y, z);
      const got = w.blockAt(p)?.name;
      if (got !== name && !(got === 'dirt' && name === 'grass_block')) bad.push({ text: `${x} ${y} ${z} ${got} != ${name}`, line: `setblock ${p.x} ${p.y} ${p.z} ${name}${consoleStates(states)}` });
    }
    return bad;
  }

  /** console lines in batches of 200, then a truth ping that waits for them. */
  async sendAll(b: HomeBot, lines: string[]): Promise<void> {
    for (let i = 0; i < lines.length; i += 200) await consoleLines(lines.slice(i, i + 200));
    await b.truth.cmd('ping', [], 30_000 + lines.length * 100);
  }

  /** each terrace's soil and crops now (truth), as fixture cells. */
  async terraces(b: HomeBot): Promise<{ p: Vec3; soil: string; crop: string | null; growth: number }[]> {
    const out: { p: Vec3; soil: string; crop: string | null; growth: number }[] = [];
    for (const t of TERRACES) {
      const o = this.at(t.x0, t.y, Z0);
      const w = t.x1 - t.x0 + 1;
      const r = await truthLoaded<Crops>(b.truth, 'crops', [o.x, o.y, o.z, w, Z1 - Z0 + 1]);
      for (let i = 0; i < r.soil.length; i++) out.push({ p: { x: t.x0 + (i % w), y: t.y, z: Z0 + Math.floor(i / w) }, soil: (r.soil[i] ?? 'air').replace(/^minecraft:/, ''), crop: r.crop[i]?.replace(/^minecraft:/, '') ?? null, growth: r.growth[i] ?? -1 });
    }
    return out;
  }
}
