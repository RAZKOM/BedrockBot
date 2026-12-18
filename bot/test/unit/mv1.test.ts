// Track MV1: the move correction beside a planter of open trapdoors (a Realm corner where every walk of the mend
// chore to the portal got local 0.76 behind the server at the top of a jump, the same numbers on every trip).
//   - the shape: an open trapdoor's panel by its `direction` (0 west, 1 east, 2 north, 3 south side of its cell, 0.1825
//     thick; the e2e nav-planter-corner measures the same sides and stops on BDS), a closed one a slab of 0.1825
//   - the fault: the follower's bowl rule (a cauldron's rim is a jump, not a step) took the open trapdoor's cell for a
//     bowl (boxes reaching 1, the floor under the feet). The walk past the planter grazed the panel locally (0.0175 left
//     beside it; the server's body, 0.004 off, did not touch it): the local body jumped without its sprint (a wall
//     touch ends it) while the server's kept it and its sprint-jump boost. Now a door, gate or trapdoor is no bowl.
// The closed-loop case walks the corner (test/unit/fixtures/planter-corner.json: names from the map, states read on the
// Realm) on the model's own physics: the way the chore walked, from the chest out of the house past the planter.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BotSkills, type SkillResult } from '../../src/skills/index.ts';
import { isPanel } from '../../src/skills/nav/grid.ts';
import { classify } from '../../src/skills/terrain/classify.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { GenWorld } from './skills/genworld.ts';

interface Corner {
  size: { x: number; y: number; z: number };
  palette: [name: string, states: string][];
  rows: number[][];
}

/** console block states (`["direction"=1,"open_bit"=true]`) as the block data's plain values. */
function statesOf(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of text.matchAll(/"([^"]+)"=("?)([^,"\]]+)\2/g)) out[m[1]!] = m[2] ? m[3] : m[3] === 'true' ? 1 : m[3] === 'false' ? 0 : Number(m[3]);
  return out;
}

/** the corner at its own coordinates on ground like the Realm's (grass at 63). */
function cornerWorld(): GenWorld {
  const corner = JSON.parse(readFileSync(new URL('./fixtures/planter-corner.json', import.meta.url), 'utf8')) as Corner;
  const min = { x: 310, y: 56, z: -60 };
  const w = new GenWorld({ x: 290, y: 40, z: -80 }, { x: 70, y: 40, z: 70 });
  w.fill({ x: 290, y: 40, z: -80 }, { x: 359, y: 62, z: -11 }, 'dirt');
  w.fill({ x: 290, y: 63, z: -80 }, { x: 359, y: 63, z: -11 }, 'grass_block');
  let r = 0;
  for (let y = 0; y < corner.size.y; y++)
    for (let z = 0; z < corner.size.z; z++) {
      const row = corner.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = corner.palette[row[i]!]!;
        for (let k = 0; k < row[i + 1]!; k++, x++) w.put(min.x + x, min.y + y, min.z + z, name, states ? statesOf(states) : undefined);
      }
    }
  return w;
}

describe('Track MV1: an open trapdoor beside the walk', () => {
  it('the panel of an open trapdoor by its direction, the slab of a closed one (the sides BDS stops the body at)', () => {
    const T = 0.1825;
    const want = [
      [0, 0, 0, T, 1, 1],
      [1 - T, 0, 0, 1, 1, 1],
      [0, 0, 0, 1, 1, T],
      [0, 0, 1 - T, 1, 1, 1],
    ];
    for (const name of ['dark_oak_trapdoor', 'trapdoor', 'spruce_trapdoor']) {
      for (let dir = 0; dir < 4; dir++) {
        const open = blockInfoOf(name, { direction: dir, open_bit: 1, upside_down_bit: 0 });
        expect(open.boxes.map((b) => b.map((v) => +v.toFixed(4))), `${name} ${dir}`).toEqual([want[dir]]);
        expect(isPanel(classify(open)), `${name} ${dir}`).toBe(true);
        const closed = blockInfoOf(name, { direction: dir, open_bit: 0, upside_down_bit: 0 });
        expect(closed.boxes.map((b) => b.map((v) => +v.toFixed(4))), `${name} ${dir} closed`).toEqual([[0, 0, 0, 1, T, 1]]);
        expect(isPanel(classify(closed))).toBe(false);
      }
    }
  });

  it('the walk past the planter grazes the panel and does not jump (before: a jump at the panel of 315 64 -52)', async () => {
    const w = cornerWorld();
    const grazes: string[] = [];
    for (const start of [
      { x: 330.5, y: 57, z: -49.5 },
      { x: 332.5, y: 57, z: -49.5 },
    ]) {
      const { conn, loop } = harness(start);
      const skills = new BotSkills({ loop, world: fakeWorld(w) });
      conn.tick(5);
      let result: SkillResult | undefined;
      const p = skills.goto({ type: 'block', p: { x: 323, y: 64, z: -34 } }).then((r) => (result = r));
      const jumps: string[] = [];
      let past = false;
      for (let t = 0; t < 1200 && skills.nav.busy; t++) {
        conn.tick();
        const s = loop.state;
        // the planter's lane: x 315, z -55 .. -49 (open trapdoors at 315 64 -54 .. -52, panels on their east side)
        if (s.pos.x > 315 && s.pos.x < 316 && s.pos.z > -55 && s.pos.z < -49) {
          past = true;
          if (s.collidedHorizontally) grazes.push(`${start.x}: t ${t} ${s.pos.x.toFixed(4)} ${s.pos.z.toFixed(4)}`);
          if (loop.command.jump || s.pos.y > 64.01) jumps.push(`t ${t} ${s.pos.x.toFixed(4)} ${s.pos.y.toFixed(4)} ${s.pos.z.toFixed(4)}`);
        }
      }
      skills.cancel();
      await p;
      expect(result, JSON.stringify(start)).toEqual({ ok: true });
      expect(past).toBe(true);
      expect(jumps, JSON.stringify(start)).toEqual([]);
    }
    // (the walk from the chest at 330 touches the panel on the model, at 315.5175 -52.33: the case the Realm walked)
    expect(grazes.length).toBeGreaterThan(0);
  });
});
