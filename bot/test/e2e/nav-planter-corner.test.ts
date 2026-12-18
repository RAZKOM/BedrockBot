// e2e (tag @bds), Track MV1, docs/dev/pathfinding.md "Trapdoors": the Realm corner where the mend chore's walk to the
// portal got the same move correction on every trip (local 0.76 behind the server at the top of a jump, beside a planter
// of open trapdoors), rebuilt block for block on bds-home at the corner's own coordinates (the same float rounding as on
// the Realm) from test/unit/fixtures/planter-corner.json (names from the map, states read with /testforblock: the bed of
// grass with the open dark oak trapdoors beside it and at its ends, the house with its stairs and its open door). The
// bot walks the chore's way (from the chest out through the house, up its stairs, out of the door and south past the
// planter) and back, and the walks' corrections are counted. NAV_TRACE=1 prints the body's ticks of a walk with one.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { yawTowards } from '../../src/skills/nav/follower.ts';
import { boxesOf } from '../../src/skills/terrain/shapes.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { HOME_CONTAINER, HOME_TARGET } from './home-truth.ts';
import { E2E, connectBot, describeCorrections, disconnectBot, fmt, sleep, teleport, truthDiff, type MoveBot } from './move-truth.ts';

const TRACE = process.env.NAV_TRACE === '1';

interface Corner {
  size: Vec3;
  palette: [name: string, states: string][];
  /** per (y, z) row in yzx order: palette index, run length, ... along x */
  rows: number[][];
}
const corner = JSON.parse(readFileSync(new URL('../unit/fixtures/planter-corner.json', import.meta.url), 'utf8')) as Corner;
/** the corner's min cell (its own coordinates). */
const MIN = { x: 310, y: 56, z: -60 };
/** the ground round the corner (the Realm's surface: grass at 63). */
const PLATE = { x0: MIN.x - 12, x1: MIN.x + corner.size.x + 11, z0: MIN.z - 12, z1: MIN.z + corner.size.z + 11 };

/** console lines written to the server's stdin in one exec (send-command's own way in, without an exec a line). */
function consoleLines(container: string, lines: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('docker', ['exec', '-i', container, 'sh', '-c', 'proc=$(find /proc -mindepth 2 -maxdepth 2 -name exe -lname "/data/bedrock_server-*" -printf "%h" -quit); [ -n "$proc" ] && cat > "$proc/fd/0"']);
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`console lines failed (${code}): ${err}`))));
    p.stdin.end(lines.join('\n') + '\n');
  });
}

/** the corner's fills: the plate, then a fill per run along x (states written out). */
function cornerLines(): string[] {
  const out: string[] = [
    `fill ${PLATE.x0} 60 ${PLATE.z0} ${PLATE.x1} 62 ${PLATE.z1} dirt`,
    `fill ${PLATE.x0} 63 ${PLATE.z0} ${PLATE.x1} 63 ${PLATE.z1} grass_block`,
    `fill ${PLATE.x0} 64 ${PLATE.z0} ${PLATE.x1} 72 ${PLATE.z1} air`,
  ];
  let r = 0;
  for (let y = 0; y < corner.size.y; y++)
    for (let z = 0; z < corner.size.z; z++) {
      const row = corner.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = corner.palette[row[i]!]!;
        const n = row[i + 1]!;
        const a = { x: MIN.x + x, y: MIN.y + y, z: MIN.z + z };
        out.push(`fill ${a.x} ${a.y} ${a.z} ${a.x + n - 1} ${a.y} ${a.z} ${name}${states ? ' ' + states : ''}`);
        x += n;
      }
    }
  return out;
}

/** the cells of the corner that the model does not show as the fixture has them, with the setblock that fixes each. */
function differing(bot: MoveBot): { text: string; line: string }[] {
  const bad: { text: string; line: string }[] = [];
  let r = 0;
  for (let y = 0; y < corner.size.y; y++)
    for (let z = 0; z < corner.size.z; z++) {
      const row = corner.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = corner.palette[row[i]!]!;
        for (let k = 0; k < row[i + 1]!; k++, x++) {
          const p = { x: MIN.x + x, y: MIN.y + y, z: MIN.z + z };
          const got = bot.world.blockAt(p)?.name;
          // (grass under a block turns to dirt on the server: the same full block for a walk)
          if (got !== name && !(got === 'dirt' && name === 'grass_block')) bad.push({ text: `${p.x} ${p.y} ${p.z} ${got} != ${name}`, line: `setblock ${p.x} ${p.y} ${p.z} ${name}${states ? ' ' + states : ''}` });
        }
      }
    }
  return bad;
}

/**
 * console lines, then a wait until the server has run them all: BDS runs one console line a tick, so a truth ping sent
 * after them (the same input) answers once they are done.
 */
async function sendAll(bot: MoveBot, lines: string[]): Promise<void> {
  for (let i = 0; i < lines.length; i += 200) await consoleLines(HOME_CONTAINER, lines.slice(i, i + 200));
  await bot.truth.cmd('ping', [], 30_000 + lines.length * 100);
}

describe.skipIf(!E2E)('@bds nav: the planter corner of the Realm, the walk past it (bds-home, Track MV1)', () => {
  let bot: MoveBot;
  const summary: string[] = [];

  beforeAll(async () => {
    bot = await connectBot('NavCorner', { target: HOME_TARGET, container: HOME_CONTAINER });
    await teleport(bot, { x: 322.5, y: -60, z: -50.5 });
    await sendAll(bot, cornerLines());
    await bot.loop.waitTicks(20);
    let bad = differing(bot);
    for (let round = 0; bad.length && round < 2; round++) {
      await sendAll(bot, bad.map((b) => b.line));
      await bot.loop.waitTicks(20);
      bad = differing(bot);
    }
    expect(bad.slice(0, 10).map((b) => b.text), `${bad.length} cells differ`).toEqual([]);
    await bot.loop.waitTicks(10);
  }, 400_000);

  afterAll(async () => {
    console.log(`[nav-planter-corner e2e]\n  ${summary.join('\n  ')}`);
    try {
      if (bot) {
        await teleport(bot, { x: 322.5, y: -60, z: -50.5 });
        await sendAll(bot, [`fill ${PLATE.x0} 56 ${PLATE.z0} ${PLATE.x1} 72 ${PLATE.z1} air`]);
      }
    } finally {
      await disconnectBot(bot);
    }
  }, 120_000);

  async function walk(label: string, from: Vec3, goal: Vec3, yaw: number) {
    await teleport(bot, from, yaw);
    await bot.loop.waitTicks(5);
    const before = bot.corrections.length;
    const trace: string[] = [];
    const offTrace = bot.loop.onBeforeStep((tick, s) => {
      if (TRACE) queueMicrotask(() => trace.push(`tick ${tick} p ${fmt(s.pos)} v ${fmt(s.vel)} g ${s.onGround} ch ${s.collidedHorizontally} | ${JSON.stringify(bot.loop.command)}`));
    });
    const plan = bot.skills.nav.plan({ type: 'block', p: goal }, from);
    const res = await bot.skills.goto({ type: 'block', p: goal }, { timeoutTicks: 1200 });
    await bot.loop.waitTicks(10);
    offTrace();
    const got = bot.corrections.slice(before);
    if (TRACE && got.length) console.log(`[nav-planter-corner trace] ${label}\n${trace.join('\n')}`);
    const rep = bot.skills.status().lastGoto!;
    const td = await truthDiff(bot);
    const m = plan ? plan.path.map((n) => `${n.move}@${n.x},${n.y},${n.z}`) : [];
    const line = `${label}: ${res.ok ? 'ok' : JSON.stringify(res)} in ${rep.ticks} ticks, plan ${plan?.status ?? 'none'} (${m.join(' ')}), ${got.length} correction(s), end ${fmt(td.local)}, truth diff ${td.diff.toFixed(4)}${describeCorrections(got)}`;
    summary.push(line);
    return { res, got, line };
  }

  // the chore's two starts (the chest it parked the elytra in), the way south past the planter, and the way back
  for (const [label, from] of [
    ['from the chest at 330', { x: 330.5, y: 57, z: -49.5 }],
    ['from the chest at 332', { x: 332.5, y: 57, z: -49.5 }],
  ] as const) {
    it(`${label}: out of the house and south past the planter, no move correction`, async () => {
      const a = await walk(`${label}, south`, from, { x: 323, y: 64, z: -34 }, 90);
      expect(a.res, a.line).toEqual({ ok: true });
      expect(a.got.length, a.line).toBe(0);
    }, 180_000);
  }

  it('back north past the planter into the house, no move correction', async () => {
    const b = await walk('back north', { x: 323.5, y: 64, z: -33.5 }, { x: 330, y: 57, z: -50 }, 180);
    expect(b.res, b.line).toEqual({ ok: true });
    expect(b.got.length, b.line).toBe(0);
  }, 180_000);

  // the server's panel of an open trapdoor by its direction: the body pushed from the cell's centre towards each side
  // stops at the panel's face (0.5 - 0.3 - thickness off the centre) or walks out of the cell
  it('an open trapdoor: the side and thickness of its panel on the server are the model\'s', async () => {
    const cell = { x: MIN.x + 40, y: -60, z: MIN.z - 30 };
    const sides = [
      ['east', 1, 0],
      ['west', -1, 0],
      ['south', 0, 1],
      ['north', 0, -1],
    ] as const;
    const seen: [string, number][] = [];
    const want: [string, number][] = [];
    for (const dir of [0, 1, 2, 3]) {
      await consoleLines(HOME_CONTAINER, [`setblock ${cell.x} ${cell.y} ${cell.z} dark_oak_trapdoor ["direction"=${dir},"open_bit"=true,"upside_down_bit"=false]`]);
      const t0 = performance.now();
      while (Number(bot.world.blockAt(cell)?.states.direction) !== dir && performance.now() - t0 < 5000) await sleep(50);
      const box = boxesOf(bot.world.blockAt(cell)!)[0]!;
      for (const [name, dx, dz] of sides) {
        await teleport(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, yawTowards(dx, dz));
        bot.loop.setCommand({ forward: 1, yaw: yawTowards(dx, dz), sprint: false });
        await bot.loop.waitTicks(12);
        bot.loop.release();
        await bot.loop.waitTicks(5);
        const t = (await bot.truth.pos(bot.name)).location;
        const off = (t.x - (cell.x + 0.5)) * dx + (t.z - (cell.z + 0.5)) * dz;
        if (off < 0.45) seen.push([`dir ${dir} ${name}`, off]);
        // the model: the panel on this side stops the centre at its face
        const lo = dx ? box[0] : box[2];
        const hi = dx ? box[3] : box[5];
        const onSide = dx + dz > 0 ? hi > 1 - 1e-6 && lo > 0.5 : lo < 1e-6 && hi < 0.5;
        if (onSide) want.push([`dir ${dir} ${name}`, dx + dz > 0 ? lo - 0.8 : 0.2 - hi]);
      }
    }
    await consoleLines(HOME_CONTAINER, [`setblock ${cell.x} ${cell.y} ${cell.z} air`]);
    const text = (l: [string, number][]): string => l.map(([k, v]) => `${k} ${v.toFixed(4)}`).join(', ');
    summary.push(`panels: server ${text(seen)}; model ${text(want)}`);
    // the sides, and where the body stops by each (0.0175 off the centre for the 0.1825 panel; 3/16 would be 0.0125)
    expect(seen.map(([k]) => k)).toEqual(want.map(([k]) => k));
    for (let i = 0; i < want.length; i++) expect(Math.abs(seen[i]![1] - want[i]![1]), text(seen)).toBeLessThan(0.002);
  }, 240_000);
});
