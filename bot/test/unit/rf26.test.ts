// Track RF26: the `!light` faults of Realm check 27 (docs/light.md). F1 a false success over cells not loaded, F2 the
// light walk dug a build, F3 the same refused torch cells chosen again, F4 an instant `!light` pushed a build's save out
// of the undo book, F5 torches fetched though coal and sticks were carried, F6 `light: done: light: ...`.
import { describe, expect, it } from 'vitest';
import type { BlockInfo, Vec3 } from '../../src/world/types.ts';
import type { BlockAt } from '../../src/skills/light/model.ts';
import { LIGHT_WALK, LightJob, planArea, type LightJobDeps, type ProbeVerdict } from '../../src/skills/light/job.ts';
import { torchFloor } from '../../src/skills/light/plan.ts';
import { getTorches } from '../../src/skills/light/torches.ts';
import { OperatorBook, UNDO_KEEP, droppedWords, lightPlan, sendable, undoPlan, type UndoEntry } from '../../src/skills/operator/operator.ts';
import { lightEndLine, lightResult } from '../../src/tasks/process/light.ts';
import { endLine } from '../../src/tasks/job-alerts.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import { readyRegistry } from './world/helpers.ts';

const reg = readyRegistry();
const infos = new Map<string, BlockInfo>();
function info(name: string, states?: Record<string, unknown>): BlockInfo {
  const k = `${name}${states ? JSON.stringify(states) : ''}`;
  let b = infos.get(k);
  if (!b) {
    const id = reg.stateIdOf(name, states);
    if (id === undefined) throw new Error(`no state for ${k}`);
    b = reg.blockInfo(id);
    infos.set(k, b);
  }
  return b;
}
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const GROUND = -61;

/** A flat world (grass at GROUND) with cells set; `loaded` false: the bot has no chunk of it (blockAt undefined). */
class World {
  readonly cells = new Map<string, BlockInfo>();
  loaded = true;
  set(p: Vec3, name: string, states?: Record<string, unknown>): void {
    this.cells.set(key(p), info(name, states));
  }
  fill(a: Vec3, b: Vec3, name: string): void {
    for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++) for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) this.set({ x, y, z }, name);
  }
  blockAt: BlockAt = (p) => (!this.loaded ? undefined : (this.cells.get(key(p)) ?? (p.y > GROUND ? info('air') : info(p.y === GROUND ? 'grass_block' : 'dirt'))));
  columnTop = (_x?: number, _z?: number): number | undefined => (this.loaded ? 40 : undefined);
}

/** A closed stone room: the inside 1..h over GROUND. */
function room(w: World, min: { x: number; z: number }, sx: number, sz: number, h = 3, floorY = GROUND): { min: Vec3; max: Vec3 } {
  w.fill({ x: min.x - 1, y: floorY, z: min.z - 1 }, { x: min.x + sx, y: floorY + h + 1, z: min.z + sz }, 'stone');
  w.fill({ x: min.x, y: floorY + 1, z: min.z }, { x: min.x + sx - 1, y: floorY + h, z: min.z + sz - 1 }, 'air');
  return { min: { x: min.x, y: floorY + 1, z: min.z }, max: { x: min.x + sx - 1, y: floorY + h, z: min.z + sz - 1 } };
}

interface Fake {
  deps: LightJobDeps;
  placed: Vec3[];
  tries: string[];
  walks: { p: Vec3; opts: GotoOptions | undefined }[];
}

/** The job's ports over `w`: torches carried, a goto that arrives (and `onGoto`), a place that sets the torch unless `refuse` says why not. */
function fake(w: World, torches: number, o: { refuse?: (p: Vec3, face: string) => string | undefined; probe?: (p: Vec3) => ProbeVerdict; onGoto?: (p: Vec3) => boolean } = {}): Fake {
  let have = torches;
  const placed: Vec3[] = [];
  const tries: string[] = [];
  const walks: Fake['walks'] = [];
  let at: Vec3 = { x: 0, y: GROUND + 1, z: 0 };
  const deps: LightJobDeps = {
    blockAt: (p) => w.blockAt(p),
    columnTop: (x, z) => w.columnTop(x, z),
    position: () => at,
    unloaded: (area) => (w.loaded ? undefined : { columns: (area.max.x - area.min.x + 1) * (area.max.z - area.min.z + 1), at: { x: area.min.x, z: area.min.z } }),
    ...(o.probe ? { probe: (g) => Promise.resolve(o.probe!((g as { p: Vec3 }).p)) } : {}),
    goto: (g, opts) => {
      const p = (g as { p?: Vec3 }).p;
      walks.push({ p: p!, opts });
      if (o.onGoto && !o.onGoto(p!)) return Promise.resolve({ ok: false, reason: 'unreachable' });
      if (p) at = { ...p };
      return Promise.resolve({ ok: true });
    },
    place: (p, opts) => {
      tries.push(key(p));
      if (have <= 0) return Promise.resolve({ ok: false, reason: 'no_item' });
      const why = o.refuse?.(p, opts.face ?? 'up');
      if (why) return Promise.resolve({ ok: false, reason: why });
      have--;
      w.set(p, 'torch', { torch_facing_direction: opts.face === 'up' ? 'top' : ({ west: 'east', east: 'west', north: 'south', south: 'north' } as Record<string, string>)[opts.face!]! });
      placed.push(p);
      return Promise.resolve({ ok: true });
    },
    carried: () => have,
    getTorches: (n) => Promise.resolve(have >= n ? undefined : `${have} of ${n} torches: short of 1 coal`),
  };
  return { deps, placed, tries, walks };
}

describe('Track RF26 F1: cells not loaded are neither taken nor lit', () => {
  it('the area unloaded after the preview (a walk home for torches): the job walks back, reads, places every torch (RC27: all "taken", `done` with none placed)', async () => {
    const w = new World();
    const box = room(w, { x: 2000, z: 0 }, 21, 21);
    const planned = planArea({ blockAt: w.blockAt, columnTop: w.columnTop }, box).torches.length;
    expect(planned).toBeGreaterThan(0);
    // the bot walked away: nothing of the area is loaded; a walk to it loads it
    w.loaded = false;
    const f = fake(w, 64, { onGoto: () => ((w.loaded = true), true) });
    const end = await new LightJob(f.deps, box, () => 0).run(() => false);
    expect(end.placed).toBe(planned);
    expect(end.darkAfter).toBe(0);
    expect(end.unseen ?? 0).toBe(0);
    expect(lightResult('design castle', end).state).toBe('done');
  });

  it('an area that stays unloaded: partly done or failed with the columns not seen, never "no dark spawn spot left"', async () => {
    const w = new World();
    const box = room(w, { x: 2100, z: 0 }, 21, 21);
    w.loaded = false;
    const f = fake(w, 64);
    const end = await new LightJob(f.deps, box, () => 0).run(() => false);
    expect(end.placed).toBe(0);
    expect(end.unseen).toBe(21 * 21);
    const r = lightResult('design castle', end);
    expect(r.state).toBe('failed');
    expect(r.why).not.toMatch(/no dark spawn spot left/);
    expect(r.why).toMatch(/^light: failed: design castle: no torch placed in 1 s; 441 columns of the area not seen \(not loaded\)/);
    // it walked near the area to see it, a few times at most
    expect(f.walks.length).toBeGreaterThan(0);
    expect(f.walks.length).toBeLessThanOrEqual(4);
  });
});

describe('Track RF26 F2: the light walk never digs, and a spot out of reach is skipped at once', () => {
  it('a tall build: its top room out of reach on foot is never walked to, every walk digs and places nothing, the end line says how many and `instant`', async () => {
    const w = new World();
    const low = room(w, { x: 2200, z: 0 }, 9, 9);
    // a dark room on a tower 20 over the ground, no stairs up
    const TOP = GROUND + 20;
    w.fill({ x: 2214, y: GROUND + 1, z: -1 }, { x: 2224, y: TOP - 1, z: 9 }, 'stone');
    const high = room(w, { x: 2215, z: 0 }, 9, 9, 3, TOP);
    const box = { min: { x: low.min.x - 1, y: low.min.y, z: low.min.z - 1 }, max: { x: high.max.x + 1, y: high.max.y, z: high.max.z + 1 } };
    const f = fake(w, 64, { probe: (p) => (p.y > GROUND + 10 ? { status: 'none' } : { status: 'found', blocks: 12 }) });
    const t0 = Date.now();
    const end = await new LightJob(f.deps, box, () => 0).run(() => false);
    expect(Date.now() - t0).toBeLessThan(5000);
    // no walk to the top, no click there
    expect(f.walks.filter((x) => x.p.y > GROUND + 10)).toEqual([]);
    expect(f.tries.filter((k) => Number(k.split(',')[1]) > GROUND + 10)).toEqual([]);
    // every walk: no dig, no place, capped in time and way
    expect(f.walks.length).toBeGreaterThan(0);
    for (const x of f.walks) {
      expect(x.opts).toMatchObject(LIGHT_WALK);
      expect(x.opts?.timeoutTicks).toBeLessThanOrEqual(6000);
      expect(x.opts?.maxWay).toBeGreaterThan(0);
    }
    expect(end.outOfReach).toBeGreaterThan(0);
    expect(end.placed).toBeGreaterThan(0);
    const line = lightEndLine('design tower', end);
    expect(line).toMatch(/^light: partly done: design tower: placed \d+ torch(es)? in 1 s; \d+ spawn spots still dark \(.*\d+ out of reach on foot: `instant` places (it|them) if I am op'd/);
  });

  it('a capped walk that fails: the spot and the cells round it are not planned again', async () => {
    const w = new World();
    const box = room(w, { x: 2300, z: 0 }, 15, 15);
    const bad = new Set<string>();
    const f = fake(w, 64, {
      onGoto: (p) => {
        if (bad.size === 0) {
          bad.add(key(p));
          return false;
        }
        return !bad.has(key(p));
      },
    });
    const end = await new LightJob(f.deps, box, () => 0).run(() => false);
    const first = [...bad][0]!.split(',').map(Number) as [number, number, number];
    // walked once to the bad cell, never again to it or a cell within 2 of it
    const near = f.walks.filter((x) => Math.abs(x.p.x - first[0]) <= 2 && Math.abs(x.p.y - first[1]) <= 2 && Math.abs(x.p.z - first[2]) <= 2);
    expect(near.length).toBe(1);
    expect(end.outOfReach).toBe(1);
  });
});

describe('Track RF26 F3: a refused torch cell is not chosen again', () => {
  it('the planner leaves a grass_path floor out (BDS refuses a torch on it: Realm check 27, 7 clicks)', () => {
    expect(torchFloor(info('grass_path'))).toBe(false);
    expect(torchFloor(info('stone'))).toBe(true);
    expect(torchFloor(info('grass_block'))).toBe(true);
  });

  it('every floor torch on stone refused: each cell clicked once, the next rounds take other supports, the end line says why', async () => {
    const w = new World();
    const box = room(w, { x: 2400, z: 0 }, 21, 21);
    const f = fake(w, 64, { refuse: (_p, face) => (face === 'up' ? 'refused' : undefined) });
    const end = await new LightJob(f.deps, box, () => 0).run(() => false);
    const counts = new Map<string, number>();
    for (const k of f.tries) counts.set(k, (counts.get(k) ?? 0) + 1);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
    expect(end.refused).toBeGreaterThan(0);
    // the walls took the place of the floors
    expect(end.placed).toBeGreaterThan(0);
    if (end.darkAfter) expect(lightEndLine('r', end)).toMatch(/refused by the server \(floor stone\)/);
  });
});

describe('Track RF26 F4: an instant `!light` never pushes a build out of the undo book', () => {
  const entry = (n: number): UndoEntry => ({ n, label: `fill ${n}`, at: n, parts: [{ name: `bbundo_${n}`, min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }] });
  it('the torches are the undo (no structure saved); a torch list pushes out only a torch list; anything pushed out is said', () => {
    const p = lightPlan(
      [
        { p: { x: 1, y: 2, z: 3 }, facing: 'top' },
        { p: { x: 9, y: 2, z: -4 }, facing: 'north' },
      ],
      { torches: 2, area: '8 round me', dark: 40 },
    );
    expect(p.saves).toEqual([]);
    const b = new OperatorBook(undefined);
    for (let i = 0; i < UNDO_KEEP; i++) b.addUndo(entry(b.takeNumber()));
    // RC27: the 11th entry, an instant `!light`, pushed bbundo_47 (a build's save) out
    const torches = (n: number): UndoEntry => ({ n, label: `light 2 torches in 8 round me`, at: n, parts: [], torches: [{ x: 1, y: 2, z: 3 }, { x: 9, y: 2, z: -4 }] });
    expect(b.addUndo(torches(b.takeNumber()))).toEqual([]);
    expect(b.undos().filter((e) => !e.torches).length).toBe(UNDO_KEEP);
    for (let i = 0; i < UNDO_KEEP - 1; i++) expect(b.addUndo(torches(b.takeNumber()))).toEqual([]);
    const out = b.addUndo(torches(b.takeNumber()));
    expect(out.map((e) => e.n)).toEqual([UNDO_KEEP + 1]);
    expect(b.undos().filter((e) => !e.torches).map((e) => e.n)).toEqual(Array.from({ length: UNDO_KEEP }, (_, i) => i + 1));
    expect(droppedWords(out)).toBe(`!undo no longer keeps light 2 torches in 8 round me (it keeps the last ${UNDO_KEEP} torch jobs)`);
    // a save pushes out the oldest save, and says so
    const out2 = b.addUndo(entry(b.takeNumber()));
    expect(out2.map((e) => e.n)).toEqual([1]);
    expect(droppedWords(out2)).toBe(`!undo no longer keeps fill 1 (it keeps the last ${UNDO_KEEP} saves)`);
    expect(droppedWords([])).toBeUndefined();
    // the undo of the torches: each taken away where it still is
    const u = undoPlan(b.lastUndo()!.torches ? b.lastUndo()! : b.undos().find((e) => e.torches)!);
    expect(u.steps.map((s) => s.cmd)).toEqual(['/fill 1 2 3 1 2 3 air replace torch', '/fill 9 2 -4 9 2 -4 air replace torch']);
    expect(u.steps.every((s) => sendable(s.cmd))).toBe(true);
    expect(u.saves).toEqual([]);
  });
});

describe('Track RF26 F5: torches crafted from what is carried before any walk to a chest', () => {
  /** Ports: torches, coal and sticks carried (a torch: 1 coal + 1 stick, 4 a craft); the chests hold `chest` torches. */
  function ports(t: number, coal: number, sticks: number, chest = 0) {
    const inv = { torch: t, coal, stick: sticks };
    const calls: string[] = [];
    let chestLeft = chest;
    return {
      calls,
      inv,
      p: {
        carried: () => inv.torch,
        chain: (n: number) => {
          const crafts = Math.ceil(Math.max(0, n - inv.torch) / 4);
          const missing = [
            ...(crafts > inv.coal ? [{ item: 'coal', n: crafts - inv.coal }] : []),
            ...(crafts > inv.stick ? [{ item: 'stick', n: crafts - inv.stick }] : []),
          ];
          return { missing, steps: crafts ? [{ item: 'torch', n: crafts * 4 }] : [] };
        },
        craft: (_item: string, n: number) => {
          calls.push(`craft ${n}`);
          inv.coal -= n / 4;
          inv.stick -= n / 4;
          inv.torch += n;
          return Promise.resolve({ ok: true });
        },
        ensure: (item: string, n: number) => {
          calls.push(`fetch ${item} ${n}`);
          if (item === 'torch') {
            const take = Math.min(chestLeft, Math.max(0, n - inv.torch));
            chestLeft -= take;
            inv.torch += take;
          }
          return Promise.resolve({ loose: item === 'torch' ? inv.torch : 0 });
        },
        loose: (item: string) => (item === 'coal' ? inv.coal : item === 'stick' ? inv.stick : inv.torch),
      },
    };
  }

  it('RC27: 2 torches, 10 coal and 10 sticks carried for 35: crafted, no walk to the chest', async () => {
    const x = ports(2, 10, 10, 64);
    expect(await getTorches(x.p, 35, () => false)).toBeUndefined();
    expect(x.calls).toEqual(['craft 36']);
    expect(x.inv.torch).toBe(38);
  });

  it('short after crafting: the rest fetched, after the craft', async () => {
    const x = ports(0, 2, 2, 64);
    expect(await getTorches(x.p, 20, () => false)).toBeUndefined();
    expect(x.calls).toEqual(['craft 8', 'fetch torch 20']);
    expect(x.inv.torch).toBe(20);
  });

  it('nothing to craft from: fetched at once; none anywhere: why', async () => {
    const x = ports(0, 0, 0, 0);
    expect(await getTorches(x.p, 4, () => false)).toMatch(/^0 of 4 torches: short of 1 coal, 1 stick/);
    expect(x.calls[0]).toBe('fetch torch 4');
  });
});

describe('Track RF26 F6: the end line says its head once', () => {
  it('`light: done: <area>: ...` as the job-end wrapper says it (RC27: `light: done: light: ...`)', () => {
    const done = { placed: 1, planned: 1, darkBefore: 4, darkAfter: 0, ms: 22_000 };
    const line = lightEndLine('20248 93 -488 to 20266 102 -475', done);
    expect(line).toBe('light: done: 20248 93 -488 to 20266 102 -475: placed 1 torch in 22 s, no dark spawn spot left');
    expect(endLine('light', lightResult('20248 93 -488 to 20266 102 -475', done))).toBe(line);
    const part = { placed: 7, planned: 8, darkBefore: 785, darkAfter: 165, ms: 84_000, why: '2 more torches wanted' };
    const pl = lightEndLine('field', part);
    expect(pl).toBe('light: partly done: field: placed 7 torches in 84 s; 165 spawn spots still dark (2 more torches wanted)');
    expect(endLine('light', lightResult('field', part))).toBe(pl);
    const none = { placed: 0, planned: 3, darkBefore: 40, darkAfter: 40, ms: 5_000, why: 'no torches' };
    expect(endLine('light', lightResult('x', none))).toBe('light: failed: x: no torch placed in 5 s; 40 spawn spots still dark (no torches)');
  });
});
