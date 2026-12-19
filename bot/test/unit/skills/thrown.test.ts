// decision 0090 decision 13: a drop stays dropped. The bot's own throws matched to its drop requests
// (by entity id: time, place and item), the throw's direction (a free one, not into a wall), and the walk out of reach.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { leftInventory, lessReturned, returnedSince, setThrown, THROW_AWAY_R, throwAway, throwDirection, thrownFor, ThrownItems, THROWN_BACK_MS, THROWN_BACK_R, THROWN_KEEP_MS, THROWN_MATCH_MS, THROWN_REMEMBER_MS, throwSpots, withReturned } from '../../../src/skills/inventory/thrown.ts';
import { Avoidance, THROWN_AVOID_R } from '../../../src/skills/nav/avoidance.ts';
import { findPath, NavGrid } from '../../../src/skills/nav/index.ts';
import { flatGen } from './genworld.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import type { EntityInfo, Vec3 } from '../../../src/world/types.ts';

const ent = (id: bigint, name: string, count: number, pos: Vec3, type = 'minecraft:item'): EntityInfo => ({
  runtimeId: id,
  uniqueId: id,
  type,
  ...(type === 'minecraft:item' ? { item: { name, networkId: 1, count, metadata: 0 } } : {}),
  pos,
  vel: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  headYaw: 0,
  onGround: false,
  updatedAt: 0,
});
const feet = { x: 10.5, y: 64, z: 10.5 };

describe('ThrownItems: the bot\'s own throws by entity id', () => {
  it('an item spawned at the body within the match window after the announced drop is the throw', () => {
    let t = 0;
    const th = new ThrownItems({ position: () => feet, now: () => t });
    th.expect('minecraft:cobblestone', 128);
    t = 150;
    th.added(ent(1n, 'cobblestone', 64, { x: 10.6, y: 65.3, z: 10.4 }));
    th.added(ent(2n, 'cobblestone', 64, { x: 10.5, y: 65.3, z: 10.5 }));
    th.added(ent(3n, 'cobblestone', 64, { x: 10.5, y: 65.3, z: 10.5 })); // more than announced: not ours
    expect([th.has(1n), th.has(2n), th.has(3n)]).toEqual([true, true, false]);
    // (Track RF12: remembered past an item's despawn time, while it may still lie where its chunk did not tick)
    t = 150 + THROWN_KEEP_MS;
    expect(th.has(1n)).toBe(true);
    t = 150 + THROWN_REMEMBER_MS;
    expect(th.has(1n)).toBe(false);
  });

  it('not the throw: another item, one spawned away from the body (a dig, a mob\'s drop), one too late, a mob', () => {
    let t = 0;
    const th = new ThrownItems({ position: () => feet, now: () => t });
    th.expect('rotten_flesh', 10);
    th.added(ent(1n, 'bone', 2, { x: 10.5, y: 65.3, z: 10.5 }));
    th.added(ent(2n, 'rotten_flesh', 1, { x: 13.5, y: 64.2, z: 10.5 })); // a zombie killed 3 blocks out
    th.added(ent(3n, 'rotten_flesh', 1, { x: 10.5, y: 67.5, z: 10.5 })); // a block broken over the head
    th.added(ent(4n, 'zombie', 1, { x: 10.5, y: 65, z: 10.5 }, 'minecraft:zombie'));
    t = THROWN_MATCH_MS + 1;
    th.added(ent(5n, 'rotten_flesh', 10, { x: 10.5, y: 65.3, z: 10.5 }));
    expect([1n, 2n, 3n, 4n, 5n].map((i) => th.has(i))).toEqual([false, false, false, false, false]);
  });

  it('a throw the bot picked back up marks its kind near there for THROWN_BACK_MS; another\'s pickup, a merge or a far place does not', () => {
    let t = 0;
    let pos: Vec3 = { ...feet };
    const th = new ThrownItems({ position: () => pos, now: () => t });
    th.expect('dirt', 3);
    th.added(ent(1n, 'dirt', 3, { x: 10.5, y: 65.3, z: 10.5 }));
    th.expect('wheat_seeds', 1);
    th.added(ent(2n, 'wheat_seeds', 1, { x: 10.5, y: 65.3, z: 10.5 }));
    th.taken(2n, false); // another player took the seeds
    expect(th.cameBack('wheat_seeds')).toBe(false);
    th.taken(9n, true); // not a throw of the bot's
    expect(th.cameBack('dirt')).toBe(false);
    th.taken(1n, true); // the bot stood in its own dirt when the pickup delay ended
    expect(th.cameBack('minecraft:dirt')).toBe(true);
    expect(th.cameBack('cobblestone')).toBe(false);
    pos = { x: feet.x + THROWN_BACK_R + 1, y: 64, z: feet.z }; // walked on: not here
    expect(th.cameBack('dirt')).toBe(false);
    pos = { x: feet.x + THROWN_BACK_R - 1, y: 64, z: feet.z };
    expect(th.cameBack('dirt')).toBe(true);
    t += THROWN_BACK_MS;
    expect(th.cameBack('dirt')).toBe(false);
    expect(th.stats.back).toBe(1);
  });

  it('Track RF6 (W6): a drop at the feet that came back (the keeper at 36 of 36 during a walk) does not stop a throw that walks away; one it walked away from does', () => {
    const t = 0;
    const th = new ThrownItems({ position: () => feet, now: () => t });
    th.expect('rotten_flesh', 4);
    th.added(ent(1n, 'rotten_flesh', 4, { x: 10.5, y: 65.3, z: 10.5 }));
    th.expect('string', 1);
    th.added(ent(2n, 'string', 1, { x: 10.5, y: 65.3, z: 10.5 }));
    th.markAway([2n]); // throwAway saw this one and walked clear of it
    th.taken(1n, true);
    th.taken(2n, true);
    expect(th.cameBack('rotten_flesh')).toBe(true); // the keeper does not drop it at its feet again here
    expect(th.cameBack('rotten_flesh', undefined, { away: true })).toBe(false); // the unload throws it, walking clear
    expect(th.cameBack('string', undefined, { away: true })).toBe(true);
    const home = readFileSync(new URL('../../../src/chat/commands-home.ts', import.meta.url), 'utf8');
    expect(home).toMatch(/const orders = all\.filter\(\(o\) => !k\.thrown\?\.cameBack\(o\.name, undefined, \{ away: true \}\)\);/);
    expect(home).toMatch(/kept \$\{stayed\.map/); // what stays for that reason is said in the unload's line
  });

  it('every thrower asks cameBack first: the stash step, the room chore, the home junk throw, the keeper at 36 of 36; the tracker reports takes', () => {
    const src = (p: string) => readFileSync(new URL(`../../../src/${p}`, import.meta.url), 'utf8');
    expect(src('chat/commands-get.ts')).toMatch(/cameBack: \(n\) => survivalKitOf\(d\.task\)\?\.thrown\?\.cameBack\(n\)/);
    expect(src('chat/commands-get.ts')).toMatch(/throwAway: \(drops\) => throwAway\((\{ \.\.\.)?throwDeps\(/); // (Track RF11: with the next walk's goal)
    const home = src('chat/commands-home.ts');
    expect(home.match(/k\.thrown\?\.cameBack\(/g)).toHaveLength(2);
    expect(src('skills/survival/keeper.ts')).toMatch(/st\.kind !== 'drop' \|\| !this\.d\.thrown\?\.\(\)\?\.cameBack\?\.\(st\.item\)/);
    // (Track RF9: the handler also logs the pickup, pickupLine)
    expect(src('skills/survival/index.ts')).toMatch(/onTake\?\.\(\(e, by\) => \{\s*const mine = by === world\.self\.runtimeId;[\s\S]*?t\.taken\(e\.runtimeId, mine, e\.item\);/); // (Track RF12, W10: what was taken)
    expect(src('world/entities.ts')).toMatch(/for \(const fn of \[\.\.\.this\.takeFns\]\) fn\(e, toBigInt\(p\.target\)\)/);
  });

  it('registered under the inventory model (one per bot), the collector reads it there (BotSkills.collect)', () => {
    const inv = {};
    const th = new ThrownItems({ position: () => feet });
    setThrown(inv, th);
    expect(thrownFor(inv)).toBe(th);
    setThrown(inv, undefined);
    expect(thrownFor(inv)).toBeUndefined();
    const skills = readFileSync(new URL('../../../src/skills/index.ts', import.meta.url), 'utf8');
    expect(skills).toMatch(/ignore: \(id\) => thrownFor\(inventory\)\?\.has\(id\)/);
    const kit = readFileSync(new URL('../../../src/skills/survival/index.ts', import.meta.url), 'utf8');
    expect(kit).toMatch(/entityTracker\.onAdd\(\(e\) => t\.added\(e\)\)/);
    const home = readFileSync(new URL('../../../src/chat/commands-home.ts', import.meta.url), 'utf8');
    expect(home).toMatch(/drop: async \(name, count(, slots)?\) => \{[\s\S]{0,1000}throwAway\(/); // (Track RF11: the bow join comes first)
  });
});

describe('throwDirection: away from walls', () => {
  it('a free direction whose back is free too; none in a 1-wide tunnel end', () => {
    const wallEast = (p: Vec3) => p.x >= 12; // a wall 2 blocks east
    const d = throwDirection(wallEast, feet)!;
    expect(d.x).toBeLessThanOrEqual(0);
    const open = throwDirection(() => false, feet)!;
    expect(open).toEqual({ x: 1, z: 0 });
    // walled in on every side but west, west's back (east) blocked: west still chosen
    const pocket = (p: Vec3) => !(p.z === 10 && p.x <= 10);
    expect(throwDirection(pocket, feet)).toEqual({ x: -1, z: 0 });
    expect(throwDirection(() => true, feet)).toBeUndefined();
    expect(throwDirection(() => undefined, feet)).toBeUndefined(); // not loaded: never thrown into
  });

  it('with places the job walks to next (the home chests), the throw lands farthest from the nearest of them', () => {
    const floor = (p: Vec3) => p.y < 64;
    // a chest 3 east (the open field's first choice was east, onto it) and one 3 north
    const east = { x: 13, y: 64, z: 10 };
    const north = { x: 10, y: 64, z: 7 };
    expect(throwDirection(floor, feet, [east])).toEqual({ x: -1, z: 0 });
    expect(throwDirection(floor, feet, [east, north])).toEqual({ x: -Math.SQRT1_2, z: Math.SQRT1_2 });
    // the chest the bot stands at (within 2.5) and one far off (beyond 16) are not judged: east as before
    expect(throwDirection(floor, feet, [{ x: 11, y: 64, z: 10 }, { x: 40, y: 64, z: 10 }])).toEqual({ x: 1, z: 0 });
    // a wall wins: west blocked, the throw goes to the best free direction left (never into the wall)
    const westWall = (p: Vec3) => p.y < 64 || p.x <= 8;
    const d = throwDirection(westWall, feet, [east])!;
    expect(d.x).toBeGreaterThanOrEqual(0);
    expect(d.z).not.toBe(0);
  });
});

describe('throwAway: face, drop, walk out of reach', () => {
  const setUp = (landAt: Vec3 | undefined) => {
    let t = 0;
    let pos = { ...feet };
    const ents = new Map<bigint, EntityInfo>();
    const th = new ThrownItems({ position: () => pos, now: () => t });
    const calls: string[] = [];
    const gotos: NavGoal[] = [];
    const deps = {
      position: () => pos,
      solidAt: (p: Vec3) => p.y < 64,
      lookAt: (p: Vec3) => {
        calls.push(`look ${Math.sign(p.x - feet.x)},${Math.sign(p.z - feet.z)} up ${(p.y - feet.y).toFixed(2)}`);
        return Promise.resolve();
      },
      waitTicks: (n: number) => {
        t += n * 50;
        return Promise.resolve();
      },
      drop: () => {
        calls.push('drop');
        th.expect('cobblestone', 64);
        const e = ent(9n, 'cobblestone', 64, { x: pos.x, y: pos.y + 1.3, z: pos.z });
        ents.set(9n, e);
        th.added(e);
        if (landAt) e.pos = landAt;
        return Promise.resolve({ ok: true, dropped: 64 });
      },
      thrown: () => th,
      entities: () => ents,
      goto: (g: NavGoal) => {
        gotos.push(g);
        pos = { x: feet.x - 5, y: feet.y, z: feet.z };
        return Promise.resolve({ ok: true as const });
      },
    };
    return { deps, calls, gotos, ents, th };
  };

  it('looks up into a free direction before the drop and walks away from stacks that landed in reach', async () => {
    const s = setUp({ x: feet.x + 1.2, y: 64.1, z: feet.z });
    const r = await throwAway(s.deps);
    expect(s.calls).toEqual(['look 1,0 up 2.82', 'drop']);
    expect(r).toMatchObject({ ok: true, dropped: 64, seen: 1, away: 'ok' });
    const g = s.gotos[0]!;
    expect(g.type).toBe('runAway');
    if (g.type === 'runAway') {
      expect(g.r).toBe(THROW_AWAY_R);
      expect(typeof g.from === 'function' ? g.from() : g.from).toEqual([{ x: feet.x + 1.2, y: 64.1, z: feet.z }]);
    }
    s.th.taken(9n, true);
    expect(s.th.cameBack('cobblestone', undefined, { away: true })).toBe(true); // Track RF6: marked a walk-away throw
  });

  it('the walk away never digs or places: blocks dug on the way out are the kind just thrown', async () => {
    const s = setUp({ x: feet.x + 1.2, y: 64.1, z: feet.z });
    let opts: unknown;
    const goto = s.deps.goto;
    s.deps.goto = (g: NavGoal, o?: unknown) => {
      opts = o;
      return goto(g);
    };
    await throwAway(s.deps);
    expect(opts).toMatchObject({ allowBreak: false, allowPlace: false, digWay: false });
  });

  it('faces away from the places the job goes to next (clearOf)', async () => {
    const s = setUp({ x: feet.x - 3.6, y: 64.1, z: feet.z });
    const r = await throwAway({ ...s.deps, clearOf: () => [{ x: 13, y: 64, z: 10 }] });
    expect(s.calls).toEqual(['look -1,0 up 2.82', 'drop']);
    expect(r).toMatchObject({ dropped: 64, seen: 1 });
  });

  it('no walk when the throw carried them out of reach', async () => {
    const s = setUp({ x: feet.x + 3.6, y: 64.1, z: feet.z });
    const r = await throwAway(s.deps);
    expect(r).toMatchObject({ dropped: 64, seen: 1 });
    expect(r.away).toBeUndefined();
    expect(s.gotos).toEqual([]);
  });
});

describe('a throw that came back on the way is said, not counted as gone', () => {
  it('returned counts the throws the bot took back by name; returnedSince keeps what is still carried; the reply says it', () => {
    let t = 0;
    const th = new ThrownItems({ position: () => feet, now: () => t });
    th.expect('phantom_membrane', 12);
    th.added(ent(1n, 'phantom_membrane', 12, { x: 10.5, y: 65.3, z: 10.5 }));
    th.expect('rotten_flesh', 64);
    th.added(ent(2n, 'rotten_flesh', 64, { x: 10.5, y: 65.3, z: 10.5 }));
    const before = th.returned();
    t = 3000;
    th.taken(1n, true); // the walk to the next chest went over the membranes
    th.taken(2n, false); // another player took the flesh: not the bot's
    expect(th.returned().get('phantom_membrane')).toBe(12);
    expect(returnedSince(th, before, () => 12)).toEqual([{ name: 'phantom_membrane', count: 12 }]);
    expect(returnedSince(th, before, () => 4)).toEqual([{ name: 'phantom_membrane', count: 4 }]); // 8 stored since: only what is carried
    expect(returnedSince(th, before, () => 0)).toEqual([]);
    expect(returnedSince(th, th.returned(), () => 12)).toEqual([]); // nothing since the job started
    const line = 'unload junk: threw away 12 phantom_membrane, 64 rotten_flesh (from 2 chests), 76 in all';
    expect(withReturned(line, [])).toBe(line);
    expect(withReturned(line, [{ name: 'phantom_membrane', count: 4 }])).toBe(`${line}; 4 phantom_membrane came back to me on my way and I still carry them (!drop phantom_membrane)`);
    const long = `unload junk: ${'x'.repeat(200)}`;
    expect(withReturned(long, [{ name: 'phantom_membrane', count: 4 }])).toBe(`${long}; 4 phantom_membrane came back to me`);
  });

  it('Track RF6 (F5): a throw counts what left the inventory: never more than the carried count fell; what did not go is named', () => {
    const before = new Map([['spider_eye', 1], ['arrow', 3], ['rotten_flesh', 4]]);
    const after = new Map([['spider_eye', 1], ['arrow', 0], ['rotten_flesh', 1]]);
    const r = leftInventory(
      [{ name: 'spider_eye', count: 1 }, { name: 'arrow', count: 3 }, { name: 'rotten_flesh', count: 2 }, { name: 'rotten_flesh', count: 2 }],
      (n) => before.get(n) ?? 0,
      (n) => after.get(n) ?? 0,
    );
    expect(r.dropped).toEqual([{ name: 'arrow', count: 3 }, { name: 'rotten_flesh', count: 3 }]);
    expect(r.back).toEqual([{ name: 'spider_eye', count: 1 }, { name: 'rotten_flesh', count: 1 }]);
    // all of it gone: as the keeper said
    expect(leftInventory([{ name: 'arrow', count: 3 }], () => 3, () => 0)).toEqual({ dropped: [{ name: 'arrow', count: 3 }], back: [] });
    const home = readFileSync(new URL('../../../src/chat/commands-home.ts', import.meta.url), 'utf8');
    expect(home).toMatch(/const real = leftInventory\(dropped, /);
    expect(home).toMatch(/return \{ dropped: real\.dropped, /);
  });

  it('the home throws keep the home chests clear and both unload replies say what came back', () => {
    const home = readFileSync(new URL('../../../src/chat/commands-home.ts', import.meta.url), 'utf8');
    expect(home).toMatch(/clearOf: \(\) => logistics\.records\(\)/);
    expect(home).toMatch(/k\.avoidance\.throws \?\?= \(\) => throwSpots\(k\.thrown, world\.entities\)/);
    expect(home).toMatch(/withReturned\(junkCleanLine\(lessReturned\(r\.report, back\(\)\)\), back\(\)\)/);
    // (Track RF46: the unload's short line to the game, the whole one to the panel, both from the same report)
    expect(home).toMatch(/const rep = lessReturned\(r\.report, back\(\)\);/);
    expect(home).toMatch(/withReturned\(unloadShort\(rep\), back\(\)\)/);
    expect(home).toMatch(/withReturned\(unloadLine\(rep\), back\(\)\)/);
  });
});

describe('the walks keep off the recent throws of the bot (nav/avoidance.ts), a cost and never a block', () => {
  const thrownAt = (t: { v: number }, at: Vec3[]) => {
    const th = new ThrownItems({ position: () => ({ x: at[0]!.x, y: -60, z: at[0]!.z }), now: () => t.v });
    const ents = new Map<bigint, EntityInfo>();
    at.forEach((p, i) => {
      const id = BigInt(i + 1);
      th.expect('rotten_flesh', 20);
      const e = ent(id, 'rotten_flesh', 20, { x: p.x, y: -59, z: p.z });
      th.added(e);
      e.pos = p; // landed
      ents.set(id, e);
    });
    return { th, ents };
  };

  it('throwSpots: the throws still on the ground, as long as they lie (THROWN_REMEMBER_MS); the Avoidance sources and costs', () => {
    const t = { v: 0 };
    const { th, ents } = thrownAt(t, [{ x: 5.5, y: -59.9, z: 5.5 }, { x: 8.5, y: -59.9, z: 5.5 }]);
    ents.delete(2n); // picked up by someone: gone
    expect(throwSpots(th, ents)).toEqual([{ x: 5.5, y: -59.9, z: 5.5 }]);
    const a = new Avoidance({ entities: () => new Map(), throws: () => throwSpots(th, ents) });
    const fn = a.costFn()!;
    expect(a.last.throws).toBe(1);
    expect(fn(5, -60, 5)).toBeGreaterThan(30); // on the stack
    expect(fn(6, -60, 5)).toBeGreaterThan(0); // within reach of it
    expect(fn(5, -60, 8)).toBe(0); // 3 away
    expect(fn(5, -56, 5)).toBe(0); // far above
    expect(a.sources()[0]).toMatchObject({ r: THROWN_AVOID_R, flat: true });
    // Track RF6: past 2 min still kept off (the live walk home 161 s after an unload's throw picked it back up)
    t.v = THROWN_BACK_MS + 1;
    expect(throwSpots(th, ents)).toEqual([{ x: 5.5, y: -59.9, z: 5.5 }]);
    // Track RF12 (F3): past an item's despawn time still kept off while it lies (its chunk did not tick: the live pile in
    // the chest aisle 6 minutes after the throw, the bot away meanwhile); gone from the entities: nothing to keep off
    t.v = THROWN_KEEP_MS + 1;
    expect(throwSpots(th, ents)).toEqual([{ x: 5.5, y: -59.9, z: 5.5 }]);
    ents.delete(1n);
    expect(throwSpots(th, ents)).toEqual([]);
    expect(a.costFn()).toBeUndefined();
    // no throws: no source at all, nothing else changes (the kit's mob, spawner and lava costs stay as they were)
    expect(new Avoidance({ entities: () => new Map() }).costFn()).toBeUndefined();
  });

  it('a walk goes round a fresh throw when there is room, and still reaches a stand on or beside one', () => {
    const t = { v: 0 };
    const w = flatGen();
    const { th, ents } = thrownAt(t, [{ x: 5.5, y: -59.9, z: 5.5 }]);
    const cost = () => new Avoidance({ entities: () => new Map(), throws: () => throwSpots(th, ents) }).costFn();
    const plain = findPath(new NavGrid(w), { x: 0, y: -60, z: 5 }, { type: 'block', p: { x: 10, y: -60, z: 5 } });
    const round = findPath(new NavGrid(w), { x: 0, y: -60, z: 5 }, { type: 'block', p: { x: 10, y: -60, z: 5 } }, { cellCost: cost() });
    expect(plain.status).toBe('found');
    expect(round.status).toBe('found');
    const near = (path: { x: number; z: number }[]) => Math.min(...path.map((n) => Math.hypot(n.x + 0.5 - 5.5, n.z + 0.5 - 5.5)));
    expect(near(plain.path)).toBe(0); // straight over it
    expect(near(round.path)).toBeGreaterThanOrEqual(2); // round it
    // the goal is the stack's own cell, or the cell beside it (a chest's stand): reached
    for (const p of [{ x: 5, y: -60, z: 5 }, { x: 6, y: -60, z: 5 }]) {
      const r = findPath(new NavGrid(w), { x: 0, y: -60, z: 5 }, { type: 'block', p }, { cellCost: cost() });
      expect(r.status, `${p.x} ${p.z}`).toBe('found');
      expect(r.path.at(-1)).toMatchObject(p);
    }
    // a 1-wide corridor with the stack in it: no way round, the walk crosses it
    w.fill({ x: -64, y: -60, z: 4 }, { x: 63, y: -59, z: 4 }, 'stone');
    w.fill({ x: -64, y: -60, z: 6 }, { x: 63, y: -59, z: 6 }, 'stone');
    w.fill({ x: -64, y: -58, z: 4 }, { x: 63, y: -58, z: 6 }, 'stone');
    const corridor = findPath(new NavGrid(w), { x: 0, y: -60, z: 5 }, { type: 'block', p: { x: 10, y: -60, z: 5 } }, { cellCost: cost() });
    expect(corridor.status).toBe('found');
    expect(near(corridor.path)).toBe(0);
  });

  it('lessReturned: the report counts what stays thrown; a kind that all came back stays at 0 for the line', () => {
    const rep = { dropped: [{ name: 'phantom_membrane', count: 12 }, { name: 'rotten_flesh', count: 128 }] };
    expect(lessReturned(rep, [])).toBe(rep);
    expect(lessReturned(rep, [{ name: 'phantom_membrane', count: 4 }]).dropped).toEqual([{ name: 'phantom_membrane', count: 8 }, { name: 'rotten_flesh', count: 128 }]);
    expect(lessReturned(rep, [{ name: 'phantom_membrane', count: 12 }]).dropped[0]).toEqual({ name: 'phantom_membrane', count: 0 });
    expect(rep.dropped[0]!.count).toBe(12); // the report itself is left as it was
  });
});
