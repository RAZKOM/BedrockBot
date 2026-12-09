// Track FR2 (docs/dev/flight.md "The goal's cell", docs/dev/flight-kit.md "Long trips with no box"): the rules behind
// the Realm round 7 findings, each general:
//   - a goal read from a body standing on a partial block (a slab, a path, a 0.75 block) is the cell the body is in,
//     never the one over it (commands-fly.ts feetCellOf)
//   - the corridor ends a trip whose re-plan from where a walk just found no way is the same walk (executor.ts)
//   - a failed walk of the corridor is told once the trip decided: a step when the trip went on, the trip's one note
//     when it gave up there (executor.ts settleStep, GotoProcess `onward`)
//   - a trip's flight that came down out of rockets is a step of its trip (tasks/process/fly.ts flyResult)
//   - the lines: one pair of brackets (labelWith), the low-fireworks line without a box, the rockets at hand said once
import { describe, expect, it } from 'vitest';
import { feetCellOf, labelWith } from '../../../src/chat/commands-fly.ts';
import { CorridorExecutor, type CorridorPorts, type StepOutcome } from '../../../src/skills/fly/corridor/executor.ts';
import { fireworksLowLine, rocketsUnderNeedLine, tripPriceLine } from '../../../src/skills/fly/kit.ts';
import { flyResult } from '../../../src/tasks/process/fly.ts';
import { GotoProcess } from '../../../src/tasks/process/goto.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { corridorWorld } from './fly-corridor-world.ts';

describe("the goal's cell from a body's feet (feetCellOf)", () => {
  it('a body on a partial block stands in the cell of that block, not the one over it', () => {
    // the Realm: home's feet at y 57.75 on a 0.75 high block; Math.round made it 58, a cell no walk reaches
    expect(feetCellOf({ x: 183.5, y: 57.75, z: -84.5 })).toEqual({ x: 183, y: 57, z: -85 });
    expect(feetCellOf({ x: 0.5, y: 64.5, z: 0.5 })).toEqual({ x: 0, y: 64, z: 0 }); // a slab
    expect(feetCellOf({ x: 0.5, y: 64.9375, z: 0.5 })).toEqual({ x: 0, y: 64, z: 0 }); // a path block
    expect(feetCellOf({ x: -0.5, y: -59.5, z: -0.5 })).toEqual({ x: -1, y: -60, z: -1 });
    // a full block's top read with float error is that cell
    expect(feetCellOf({ x: 0.5, y: 64.9999999, z: 0.5 })).toEqual({ x: 0, y: 65, z: 0 });
    expect(feetCellOf({ x: 0.5, y: 65, z: 0.5 })).toEqual({ x: 0, y: 65, z: 0 });
  });
});

describe('a walk line names its goal in one pair of brackets (labelWith)', () => {
  it('a label with its own coordinates takes the note inside them', () => {
    expect(labelWith('home (183 57 -85)', '70 blocks')).toBe('home (183 57 -85, 70 blocks)');
    expect(labelWith('Steve', '300 blocks')).toBe('Steve (300 blocks)');
  });
});

describe('the corridor and a walk that finds no way (executor.ts)', () => {
  const origin = { x: 1000, z: 2000 };
  const rig = (reason: string, okFrom = Infinity) => {
    const w = corridorWorld(origin);
    const walkLeg = { ...w.corridor.legs.at(-1)!, from: w.flyEnd, portals: [] };
    const corridor = { ...w.corridor, status: 'found' as const, legs: [walkLeg] };
    const provider = w.stub([corridor]);
    let pos: Vec3 = { x: w.flyEnd.x + 0.5, y: w.flyEnd.y, z: w.flyEnd.z + 0.5 };
    const walks: Vec3[] = [];
    const onwards: boolean[] = [];
    const ports: CorridorPorts = {
      provider,
      position: () => ({ ...pos }),
      dim: () => 0,
      solid: (x, y, z) => w.solidAt(x, y, z),
      loaded: () => true,
      waitLoaded: () => Promise.resolve(true),
      flySky: () => Promise.resolve({ ok: false, reason: 'unused' }),
      flyUnder: () => Promise.resolve({ ok: false, reason: 'unused' }),
      walk: (cell, _label, onward) => {
        walks.push(cell);
        void onward?.then((o) => onwards.push(o));
        if (walks.length >= okFrom) {
          pos = { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 };
          return Promise.resolve<StepOutcome>({ ok: true, at: { ...pos } });
        }
        return Promise.resolve<StepOutcome>({ ok: false, reason, at: { ...pos } });
      },
      stopped: () => false,
    };
    return { w, walks, onwards, ex: new CorridorExecutor(ports, { underFly: false }), provider };
  };

  it('the same walk from the same place after `unreachable`: the trip ends after one re-plan (it planned and walked it 5 times)', async () => {
    const t = rig('unreachable');
    const r = await t.ex.run(t.w.goal, 'home');
    expect(r.ok).toBe(false);
    expect(t.walks).toHaveLength(1);
    expect(r.plans).toBe(2);
    expect(r.reason).toMatch(/failed \(unreachable\), and the plan from here is the same way$/);
  });

  it('a walk that fails for another reason (a fight cut it) is planned and walked again', async () => {
    const t = rig('timeout', 2);
    const r = await t.ex.run(t.w.goal, 'home');
    expect(r.ok).toBe(true);
    expect(t.walks).toHaveLength(2);
  });

  it("a failed walk's end is told once the trip decided: onward when it went on, the trip's note when it gave up", async () => {
    const on = rig('timeout', 2);
    await on.ex.run(on.w.goal, 'home');
    await Promise.resolve();
    expect(on.onwards).toEqual([true, true]);
    const off = rig('unreachable');
    await off.ex.run(off.w.goal, 'home');
    await Promise.resolve();
    expect(off.onwards).toEqual([false]);
  });
});

describe("a walk that is one step of a trip (GotoProcess `onward`)", () => {
  const mover = () => {
    let end: ((r: { ok: boolean; reason?: string }) => void) | undefined;
    return {
      goto: () =>
        new Promise<{ ok: boolean; reason?: string }>((r) => {
          end = r;
        }),
      cancel: () => undefined,
      nav: { busy: false },
      end: (r: { ok: boolean; reason?: string }) => end?.(r),
    };
  };
  const goal = { type: 'block' as const, p: { x: 5, y: -60, z: 5 } };

  it('failed and the trip went on: a step, onward (no note); failed and the trip gave up: failed, its note', async () => {
    const pm = new ProcessManager();
    const m1 = mover();
    const a = pm.add(new GotoProcess({ goal, mover: m1 as never, position: () => ({ x: 0, y: -60, z: 0 }), onward: Promise.resolve(true) }));
    m1.end({ ok: false, reason: 'unreachable' });
    expect(await a.outcome).toMatchObject({ state: 'failed', step: true, onward: true });
    const m2 = mover();
    const b = pm.add(new GotoProcess({ goal, mover: m2 as never, position: () => ({ x: 0, y: -60, z: 0 }), onward: Promise.resolve(false) }));
    m2.end({ ok: false, reason: 'unreachable' });
    const ob = await b.outcome;
    expect(ob.state).toBe('failed');
    expect(ob.onward).toBeUndefined();
    pm.dispose();
  });
});

describe("a trip's flight that came down out of rockets is a step of it (flyResult)", () => {
  it('no_rockets on a leg: failed, a step, onward; not a leg: as before', () => {
    expect(flyResult({ ok: false, reason: 'no_rockets' }, true)).toMatchObject({ state: 'failed', step: true, onward: true });
    expect(flyResult({ ok: false, reason: 'no_rockets' }, true).why).toMatch(/; the trip went on$/);
    expect(flyResult({ ok: false, reason: 'no_rockets' }, false).onward).toBeUndefined();
  });
});

describe('the rocket lines (kit.ts)', () => {
  it('low fireworks with no box carried does not speak of an empty box; the item is firework_rocket', () => {
    expect(fireworksLowLine(3, false)).toBe('fireworks low: 3 rockets left and no fireworks box; give me more (drop them or !bring firework_rocket 64)');
    expect(fireworksLowLine(1)).toBe('fireworks low: 1 rocket left and the box is empty; give me more (drop them or !bring firework_rocket 64)');
  });

  it('the rockets at hand under the need are said once: by their own line, not again in the price', () => {
    expect(tripPriceLine(15, 4, 80, 0, true)).toBe("about 15 rockets and 80 of the elytra's uses");
    expect(tripPriceLine(9, 45, 119)).toBe("about 9 rockets of the 45 at hand and 119 of the elytra's uses");
    expect(rocketsUnderNeedLine(4, 30)).toBe('fly: 4 rockets at hand, under the 30 I want for this flight: if they run out I come down and walk the rest');
    expect(rocketsUnderNeedLine(1, 30)).toMatch(/^fly: 1 rocket at hand,/);
  });
});
