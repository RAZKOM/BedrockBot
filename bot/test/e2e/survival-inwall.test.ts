// e2e (tag @bds), Track RF22 (F4), docs/dev/survival.md "Out of a block the body is inside": the bot teleported into a
// block (RC22: a `/tp` into a dirt hillside, a death in 15 s), on a test server (bds-pve: NETHER_BDS_PORT=19144
// NETHER_BDS_CONTAINER=bds-pve; nether-truth.ts). Difficulty normal, the clock frozen at noon, no natural spawns,
// keepInventory on. One afk-task bot, no armour. Each run lays a hill of the material round a cell of the flat ground
// (x -3..3, z -3..3 round it, the feet's level and the two over it), stands the bot outside it at full health and food
// with its kit, then teleports it by `/tp` into the hill's middle (feet and head inside the material) and watches for
// INWALL_SECONDS (25): the run ends at a death, or once the body has been out of every block for 2 s.
//   enclosed  the hill all round: no free cell beside the body (the block at the eyes must go)
//   side      the hill's face: the cells east of the body open at the feet and the head (a step of a block leads out)
// Per run: death, the damage the server dealt by cause (truth:hurtlog), the lowest health, the seconds from the `/tp`
// until the eyes were out of every block (the bot's model) and until the body was, the escape's line.
// Env: INWALL_MAT (dirt,sand,stone), INWALL_KIT (pick,bare), INWALL_SCENE (enclosed,side), INWALL_ARM a label: `before`
// removes the in-wall process from the manager (the base has none), anything else runs it; INWALL_SECONDS (25),
// INWALL_OUT (JSONL rows), INWALL_EXPECT=1 (assert: no death but bare hands in stone, the eyes out within 1.5 s of the
// `/tp` where the kit or a step does it).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inWallProcessOf } from '../../src/chat/commands-portal.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { insideCells } from '../../src/skills/survival/inwall.ts';
import { dfill, E2E, netherCmd, privateArea, sleep, startNetherBot, teleport, until, type NetherBot } from './nether-truth.ts';

const list = (v: string | undefined, d: string): string[] => (v ?? d).split(',').filter(Boolean);
const MATS = list(process.env.INWALL_MAT, 'dirt,sand,stone');
const KITS = list(process.env.INWALL_KIT, 'pick,bare');
const SCENES = list(process.env.INWALL_SCENE, 'enclosed,side');
const ARM = process.env.INWALL_ARM ?? 'after';
const SECONDS = Number(process.env.INWALL_SECONDS ?? 25);
const OUT = process.env.INWALL_OUT;
const EXPECT = process.env.INWALL_EXPECT === '1';
const r1 = (v: number): number => Math.round(v * 10) / 10;
const r2 = (v: number): number => Math.round(v * 100) / 100;

interface Row {
  arm: string;
  mat: string;
  kit: string;
  scene: string;
  died: boolean;
  damage: number;
  byCause: Record<string, number>;
  lowest: number;
  /** Seconds from the `/tp` until the eyes were out of every block (-1: never). */
  eyesOutS: number;
  /** Seconds from the `/tp` until the body was out of every block (-1: never). */
  outS: number;
  seconds: number;
  line: string;
}

describe.skipIf(!E2E)('@bds inwall: out of a block the body is inside (Track RF22)', () => {
  let bot: NetherBot | undefined;
  const rows: Row[] = [];
  const area = privateArea();
  const OY = -60; // the flat ground's feet level
  const note = (s: string): void => {
    console.log(s);
  };

  beforeAll(async () => {
    for (const c of [
      ['difficulty', 'normal'],
      ['gamerule', 'dodaylightcycle', 'false'],
      ['gamerule', 'doweathercycle', 'false'],
      ['gamerule', 'domobspawning', 'false'],
      ['gamerule', 'keepinventory', 'true'],
      ['gamerule', 'doimmediaterespawn', 'false'],
      ['time', 'set', 'noon'],
      ['weather', 'clear'],
    ]) {
      await netherCmd(...c);
    }
    bot = await startNetherBot('Wall');
    const p = inWallProcessOf(bot.task);
    if (ARM === 'before' && p) bot.processes.stop(p, 'dispose'); // the base: no such process
    note(`[inwall] area ${area.x} ${area.z}, arm ${ARM} (process ${ARM === 'before' ? 'removed' : p ? 'on' : 'missing'})`);
  }, 240_000);

  afterAll(async () => {
    for (const k of SCENES) {
      const rs = rows.filter((r) => r.scene === k);
      if (rs.length) note(`[inwall] ${ARM} ${k}: ${rs.length} runs, ${rs.filter((r) => r.died).length} deaths; ${rs.map((r) => `${r.mat}/${r.kit} ${r.died ? 'died' : `eyes ${r.eyesOutS} s, out ${r.outS} s`} dmg ${r.damage}`).join('; ')}`);
    }
    if (bot) {
      await clear(bot).catch(() => undefined);
      await bot.stop();
    }
  }, 120_000);

  async function clear(b: NetherBot): Promise<void> {
    await dfill(b, 'overworld', { x: area.x - 8, y: OY, z: area.z - 8 }, { x: area.x + 8, y: OY + 5, z: area.z + 8 }, 'air');
    await dfill(b, 'overworld', { x: area.x - 8, y: OY - 1, z: area.z - 8 }, { x: area.x + 8, y: OY - 1, z: area.z + 8 }, 'grass_block');
    await netherCmd('kill', '@e[type=item]').catch(() => undefined);
    await netherCmd('kill', '@e[type=falling_block]').catch(() => undefined);
  }

  async function lay(b: NetherBot, mat: string, scene: string): Promise<void> {
    await clear(b);
    await dfill(b, 'overworld', { x: area.x - 3, y: OY, z: area.z - 3 }, { x: area.x + 3, y: OY + 2, z: area.z + 3 }, mat);
    if (scene === 'side') await dfill(b, 'overworld', { x: area.x + 1, y: OY, z: area.z }, { x: area.x + 3, y: OY + 1, z: area.z }, 'air');
  }

  async function setKit(b: NetherBot, kit: string): Promise<void> {
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('unequip', [b.name]);
    if (kit === 'pick') await b.truth.ok('give', [b.name, 'diamond_pickaxe', 1]);
    await b.truth.setHealth(b.name, 20);
    await b.truth.ok('setfood', [b.name, 20, 5]);
    await netherCmd('effect', b.name, 'clear').catch(() => undefined);
  }

  async function run(b: NetherBot, mat: string, kit: string, scene: string): Promise<Row> {
    const mob = b.built.mobility!;
    const w = mob.world;
    const loop = mob.loop;
    const grid = mob.skills.nav.grid;
    const resp = b.built.respawn!;
    const feet: Vec3 = { x: area.x + 0.5, y: OY, z: area.z + 0.5 };
    // stand beside the scene, lay it, the kit, full health
    await teleport(b, { x: area.x + 6.5, y: OY, z: area.z + 6.5 }).catch(() => undefined);
    await lay(b, mat, scene);
    await setKit(b, kit);
    await sleep(1500);
    const d0 = resp.deaths;
    const p = inWallProcessOf(b.task);
    const last0 = p?.last;
    const tick0 = await b.truth.now();
    // RC22's teleport into the hill
    await netherCmd('tp', b.name, String(feet.x), String(feet.y), String(feet.z));
    await until(() => {
      const q = b.task.position();
      return q && Math.hypot(q.x - feet.x, q.z - feet.z) < 0.6 && Math.abs(q.y - feet.y) < 1 ? true : undefined;
    }, 20_000, 'the body in the hill', 20);
    const t0 = Date.now();
    let lowest = 20;
    let eyesOut: number | undefined;
    let out: number | undefined;
    let freeSince: number | undefined;
    let end = 'timeout';
    while (Date.now() - t0 < SECONDS * 1000) {
      await sleep(50);
      const h = w.self.health;
      if (h > 0) lowest = Math.min(lowest, h);
      if (resp.deaths > d0) {
        end = 'died';
        break;
      }
      const cells = insideCells(grid, loop.state.pos);
      const now = Date.now();
      if (!cells.some((c) => c.eye) && Date.now() - t0 > 100) eyesOut ??= now;
      if (cells.length === 0 && Date.now() - t0 > 100) {
        out ??= now;
        freeSince ??= now;
        if (now - freeSince >= 2000) {
          end = 'out';
          break;
        }
      } else freeSince = undefined;
    }
    const seconds = r1((Date.now() - t0) / 1000);
    await sleep(1000);
    const hurt = (await b.truth.hurtlog(tick0, b.name)).events.filter((e) => e.victimName === b.name);
    const byCause: Record<string, number> = {};
    for (const e of hurt) byCause[e.cause] = r1((byCause[e.cause] ?? 0) + e.damage);
    const died = end === 'died' || resp.deaths > d0;
    const line = p && p.last !== last0 ? (p.last?.line ?? '') : '';
    const row: Row = {
      arm: ARM,
      mat,
      kit,
      scene,
      died,
      damage: r1(hurt.reduce((s, e) => s + e.damage, 0)),
      byCause,
      lowest: died ? 0 : r1(lowest),
      eyesOutS: eyesOut === undefined || died ? -1 : r2((eyesOut - t0) / 1000),
      outS: out === undefined || died ? -1 : r2((out - t0) / 1000),
      seconds,
      line,
    };
    rows.push(row);
    note(`[inwall] ${JSON.stringify(row)}`);
    if (OUT) appendFileSync(OUT, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`);
    if (died) {
      await until(() => (w.self.health > 0 && b.task.position() ? true : undefined), 30_000, 'the respawn', 500).catch(() => undefined);
      await sleep(2500);
    }
    return row;
  }

  for (const scene of SCENES) {
    it(`${scene}: teleported into a hill of ${MATS.join(', ')} with ${KITS.join(', ')} (${ARM})`, async () => {
      const b = bot!;
      for (const mat of MATS) for (const kit of KITS) await run(b, mat, kit, scene);
      if (EXPECT) {
        const mine = rows.filter((r) => r.scene === scene);
        expect(mine.filter((r) => r.died && !(r.kit === 'bare' && r.mat === 'stone' && scene === 'enclosed'))).toEqual([]);
        // the eyes out within 1.5 s of the `/tp` (the first in-wall hurt, then a dig: dirt by hand 0.75 s) where a step
        // leads out or the kit digs the block in time; sand falls in again (a second dig) and bare hands dig stone in 7.5 s
        expect(mine.filter((r) => (scene === 'side' || r.kit === 'pick' || r.mat !== 'stone') && r.mat !== 'sand' && (r.eyesOutS < 0 || r.eyesOutS > 1.5))).toEqual([]);
      }
    }, 60_000 + MATS.length * KITS.length * (SECONDS + 40) * 1000);
  }
});
