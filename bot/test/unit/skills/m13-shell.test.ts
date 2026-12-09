// docs/dev/pve.md "The seal-in", decision 0079 addendum (Track M13): walling in to heal is a technique the bot chooses,
// and the shell opens as soon as the threat is gone.
//   - when: shellFirst, any time of day, with or without a blade (no blade and shot by an archer or a witch in sight: at
//     night at any health, by day under 14; no sprint left and low with a melee mob near), only with sealIn on;
//   - inside: eats and watches (shellWatch: a hostile within 16 level and 8 up or down, one that hurts from afar or
//     targets the bot within 24); a hit through a cell that came open builds it again;
//   - out (shellExit): the watch clear for 2 s and a player near (the rescue), or the health at the carry-on mark, or no
//     way to heal in there; never "until day", never below the mark with a hostile in the watch;
//   - the take-down: the other cells it placed dug with a tool that harvests them and picked up, stopped by a hostile;
//   - one line in, one line out (why, how long, the health before and after, the blocks).
import { describe, expect, it } from 'vitest';
import { PveController, SHELL_CLEAR_MS, SHELL_HOLD_MAX_MS, shellExit } from '../../../src/tasks/pve.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { EntityInfo, Vec3 } from '../../../src/world/types.ts';
import { FlatGrid } from './combat-fakes.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

const F = -60;
const me: Vec3 = { x: 0.5, y: F, z: 0.5 };
const stack = (name: string, count: number) => ({ name, networkId: 1, count, metadata: 0 });
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

type Ep = Record<string, unknown>;
interface Flee {
  ep: Ep | undefined;
  sealing: Promise<void> | undefined;
  sealStep(ep: Ep, t: number, now: number, me: Vec3): void;
  token: number;
}

/** A controller at `me` on flat ground with 32 cobblestone, its clock at `tod`, a placer and a digger that keep the grid. */
function rig(opts: { tod?: number; health?: number; food?: number; blade?: boolean; bread?: boolean; noTool?: boolean; cobble?: number; digFail?: string } = {}) {
  const src = new FakeSource();
  const loop = new FakeLoop();
  loop.pos = { ...me };
  const ents = new Map<bigint, EntityInfo>();
  const inventory = new Inventory(() => null, () => 1n);
  let cobble = opts.cobble ?? 32;
  inventory.setItem(0, 0, stack('cobblestone', cobble));
  if (opts.blade) inventory.setItem(0, 1, stack('iron_sword', 1));
  if (opts.bread !== false) inventory.setItem(0, 2, stack('bread', 8));
  const grid = new FlatGrid();
  const digs: { p: Vec3; requireHarvest: boolean | undefined }[] = [];
  const collects: number[] = [];
  const onDig: { fn?: (p: Vec3) => void } = {};
  const mover = Object.assign(new FakeMover(), {
    collect: (r: number) => {
      collects.push(r);
      return Promise.resolve({ ok: true });
    },
    place: (p: Vec3) => {
      grid.add(p.x, p.y, p.z);
      inventory.setItem(0, 0, stack('cobblestone', --cobble));
      return Promise.resolve({ ok: true });
    },
    dig: (p: Vec3, o?: { requireHarvest?: boolean }) => {
      digs.push({ p, requireHarvest: o?.requireHarvest });
      onDig.fn?.(p);
      if (o?.requireHarvest && opts.noTool) return Promise.resolve({ ok: false, reason: 'no_tool' });
      if (opts.digFail) return Promise.resolve({ ok: false, reason: opts.digFail });
      grid.solid.delete(key(p));
      if (!opts.noTool) inventory.setItem(0, 0, stack('cobblestone', ++cobble)); // the drop picked up (none by hand)
      return Promise.resolve({ ok: true });
    },
  });
  Object.assign(mover.nav, { grid });
  const clock = { tod: opts.tod ?? 18_000 };
  const health = opts.health ?? 20;
  const self = { runtimeId: 1n, health, food: opts.food ?? 20 };
  const pve = new PveController({
    source: src,
    world: { entities: ents, inventory, self, blockAt: (p: Vec3) => (grid.solid.has(key(p)) ? { name: 'minecraft:cobblestone' } : grid.isSolid(p.x, p.y, p.z) ? { name: 'minecraft:dirt' } : undefined) },
    loop,
    skills: mover,
    home: () => undefined,
    shelter: () => undefined,
    night: { wantsShelter: () => false, inside: () => false, state: 'idle', status: () => ({ timeOfDay: clock.tod }) },
    inactive: () => false,
    options: { guard: { on: false, radius: 16 } },
  });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health });
  pve.settings.set('mobReflex', false);
  const lines: string[] = [];
  pve.tell = (l) => lines.push(l);
  const hit = () => (pve as unknown as { recentHits: { damage: number; at: number }[] }).recentHits.push({ damage: 4, at: performance.now() });
  const setHealth = (h: number) => src.emit('set_health', { health: h });
  const f = pve.fleeProcess as unknown as Flee;
  /** a surface shell round `me`, as seal() leaves it (placed in the grid), and the episode sealed `ago` ms before `now`. */
  const sealed = (now: number, ago: number, extra: Ep = {}): Ep => {
    const placed: Vec3[] = [];
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) placed.push({ x: dx, y: F + dy, z: dz });
    placed.push({ x: 1, y: F + 2, z: 0 }, { x: 0, y: F + 2, z: 0 }); // the roof's support and the roof
    for (const p of placed) grid.add(p.x, p.y, p.z);
    inventory.setItem(0, 0, stack('cobblestone', (cobble -= placed.length)));
    const ep: Ep = { phase: 'sealed', sealedAt: now - ago, bites: 0, start: { ...me }, startAt: now - ago, shell: { why: 'shot at night with no sword', near: 'a witch 9 blocks off', healthIn: 6, placed, repairs: 0 }, ...extra };
    f.ep = ep;
    return ep;
  };
  return { pve, ents, clock, hit, setHealth, self, f, grid, digs, collects, lines, sealed, onDig, inventory };
}

describe('Track M13: the shell is a technique the bot chooses (shellFirst)', () => {
  it('by day with no blade, shot by an archer in sight: critical under 14 health (base: only at night), not at 16, not with a blade, not with sealIn off', () => {
    const s = rig({ tod: 6_000, health: 12 });
    s.ents.set(7n, mob(7n, 'minecraft:skeleton', { x: 10.5, y: F, z: 0.5 }));
    s.hit();
    expect(s.pve.critical(me)).toBe(false); // sealIn off (the default)
    s.pve.settings.set('sealIn', true);
    expect(s.pve.shellFirst(me, true)).toBe('shot with no sword');
    expect(s.pve.critical(me)).toBe(true);
    s.setHealth(16);
    expect(s.pve.critical(me)).toBe(false); // by day at 16: the run (or the elytra) first
    s.clock.tod = 18_000;
    expect(s.pve.shellFirst(me, true)).toBe('shot at night with no sword'); // at night at any health (Track M12)
    s.pve.dispose();
    const b = rig({ tod: 6_000, health: 12, blade: true });
    b.pve.settings.set('sealIn', true);
    b.ents.set(7n, mob(7n, 'minecraft:skeleton', { x: 10.5, y: F, z: 0.5 }));
    b.hit();
    expect(b.pve.shellFirst(me, true)).toBeUndefined(); // a blade: fight it
    b.pve.dispose();
  });

  it('no sprint left (food 6) and low with a melee mob within 6: critical at any time of day, blade or not; food 7, or nothing within 6: not', () => {
    for (const blade of [false, true]) {
      const s = rig({ tod: 6_000, health: 7, food: 6, blade });
      s.pve.settings.set('sealIn', true);
      s.ents.set(8n, mob(8n, 'minecraft:zombie', { x: 5.5, y: F, z: 0.5 }));
      expect(s.pve.shellFirst(me, false)).toBe('too hungry to outrun them');
      expect(s.pve.critical(me)).toBe(true); // base: 7 > 4 and unhit, not critical
      s.self.food = 7;
      expect(s.pve.critical(me)).toBe(false);
      s.self.food = 6;
      s.ents.set(8n, mob(8n, 'minecraft:zombie', { x: 8.5, y: F, z: 0.5 }));
      expect(s.pve.critical(me)).toBe(false);
      s.pve.dispose();
    }
  });

  it('the walled-in line: once, when the shell is up, with the health then, why and what is near', async () => {
    const s = rig({ tod: 18_000, health: 9 });
    s.pve.settings.set('sealIn', true);
    s.ents.set(7n, mob(7n, 'minecraft:witch', { x: 9.5, y: F, z: 0.5 }));
    s.hit();
    const ep: Ep = { phase: 'seal', bites: 0, start: { ...me }, startAt: performance.now() };
    s.f.ep = ep;
    s.f.sealStep(ep, s.f.token, performance.now(), me);
    s.setHealth(4); // hit again while it builds: the line says the health it went in with
    await s.f.sealing;
    expect(ep.phase).toBe('sealed');
    expect(s.lines).toEqual(['walled myself in at health 4 of 20 (shot at night with no sword; a witch 9 blocks off): I come out once they are gone']);
    s.f.sealStep(ep, s.f.token, performance.now(), me);
    expect(s.lines).toHaveLength(1);
    s.pve.dispose();
  });
});

describe('Track M13: when the shell opens (shellExit)', () => {
  it('the rule: the watch clear 2 s and a player near, the health at the mark or no way to heal; held: only at the mark after SHELL_HOLD_MAX_MS', () => {
    // (the steps below come 2001 ms apart: SHELL_CLEAR_MS is 2000, and a sum less its start is not always 2000 in floating point)
    expect(SHELL_CLEAR_MS).toBe(2000);
    const base = { clearMs: SHELL_CLEAR_MS, heldMs: 1000, health: 6, mark: 14, player: false, canHeal: true };
    expect(shellExit(base)).toBeUndefined(); // healing in there
    expect(shellExit({ ...base, player: true })).toBe('player');
    expect(shellExit({ ...base, player: true, clearMs: SHELL_CLEAR_MS - 1 })).toBeUndefined();
    expect(shellExit({ ...base, health: 14 })).toBe('clear');
    expect(shellExit({ ...base, canHeal: false })).toBe('noheal');
    const held = { ...base, clearMs: undefined };
    expect(shellExit({ ...held, health: 20 })).toBeUndefined();
    expect(shellExit({ ...held, health: 13.5, heldMs: SHELL_HOLD_MAX_MS * 3 })).toBeUndefined(); // never below the mark with a hostile in the watch
    expect(shellExit({ ...held, health: 14, heldMs: SHELL_HOLD_MAX_MS })).toBe('held');
  });

  it('a shell put up at night opens at full health once nothing is in the watch for 2 s: never "until day" (base: shut until day)', () => {
    const s = rig({ tod: 18_000, health: 20 });
    s.pve.settings.set('sealIn', true);
    const now = performance.now();
    const ep = s.sealed(now, 30_000, { night: true });
    s.f.sealStep(ep, s.f.token, now, me);
    expect(s.f.sealing).toBeUndefined(); // the watch clear for 0 s
    s.f.sealStep(ep, s.f.token, now + 2001, me);
    expect(s.f.sealing).toBeDefined();
    s.pve.dispose();
  });

  it('a witch 20 blocks off (out of 16, in the watch) keeps it shut at full health; a zombie 20 off does not (base: out with no mob within 16)', () => {
    for (const type of ['witch', 'zombie']) {
      const s = rig({ tod: 18_000, health: 20, blade: true });
      s.pve.settings.set('sealIn', true);
      s.ents.set(7n, mob(7n, `minecraft:${type}`, { x: 20.5, y: F, z: 0.5 }));
      const now = performance.now();
      const ep = s.sealed(now, 30_000);
      s.f.sealStep(ep, s.f.token, now, me);
      s.f.sealStep(ep, s.f.token, now + 2001, me);
      expect(s.f.sealing !== undefined).toBe(type === 'zombie');
      s.pve.dispose();
    }
  });

  it('the rescue: the mobs gone and a player within 16 opens it at health 6; with no player it heals first (base: shut until 20)', () => {
    for (const player of [true, false]) {
      const s = rig({ tod: 18_000, health: 6, blade: true });
      s.pve.settings.set('sealIn', true);
      if (player) s.ents.set(50n, mob(50n, 'minecraft:player', { x: 4.5, y: F + 1.62, z: 0.5 }, { username: 'Helper' }));
      const now = performance.now();
      const ep = s.sealed(now, 30_000);
      s.f.sealStep(ep, s.f.token, now, me);
      s.f.sealStep(ep, s.f.token, now + 2001, me);
      expect(s.f.sealing !== undefined).toBe(player);
      s.pve.dispose();
    }
  });

  it('the mobs gone at health 6: out at the carry-on mark (14), not at 20; with nothing to eat and the food under 18 out at once', () => {
    const s = rig({ tod: 18_000, health: 6, blade: true });
    s.pve.settings.set('sealIn', true);
    const now = performance.now();
    const ep = s.sealed(now, 30_000);
    s.f.sealStep(ep, s.f.token, now, me);
    s.f.sealStep(ep, s.f.token, now + 5000, me);
    expect(s.f.sealing).toBeUndefined();
    s.setHealth(14);
    s.f.sealStep(ep, s.f.token, now + 6000, me);
    expect(s.f.sealing).toBeDefined();
    s.pve.dispose();
    const n = rig({ tod: 18_000, health: 6, food: 12, bread: false, blade: true });
    n.pve.settings.set('sealIn', true);
    const ep2 = n.sealed(now, 30_000);
    n.f.sealStep(ep2, n.f.token, now, me);
    n.f.sealStep(ep2, n.f.token, now + 2001, me);
    expect(n.f.sealing).toBeDefined();
    n.pve.dispose();
  });

  it('a zombie by the shell: never out below the mark, not even after 15 min (base: out at 5 min); at the mark after 10 min out on the far side, the rest left up', async () => {
    const s = rig({ tod: 18_000, health: 10, blade: true });
    s.pve.settings.set('sealIn', true);
    s.ents.set(8n, mob(8n, 'minecraft:zombie', { x: 2.5, y: F, z: 0.5 }));
    const now = performance.now();
    const ep = s.sealed(now, 900_000);
    s.f.sealStep(ep, s.f.token, now, me);
    expect(s.f.sealing).toBeUndefined();
    s.setHealth(20);
    s.f.sealStep(ep, s.f.token, now, me);
    expect(s.f.sealing).toBeDefined();
    await s.f.sealing;
    expect(s.digs.map((d) => key(d.p)).sort()).toEqual([`-1,${F},0`, `-1,${F + 1},0`].sort()); // the side away from the zombie (+x)
    expect(s.lines.at(-1)).toMatch(/^out of my shell after 15 min 0 s: a zombie 2 blocks off still about after 15 min 0 s, with the health to carry on; health 6 -> 20 of 20; the rest of the shell stays up$/);
    expect(s.f.ep).toBeUndefined();
    s.pve.dispose();
  });
});

describe('Track M13: the take-down and the line out', () => {
  it('opened with nothing in the watch: the side, then every other placed cell with a tool that harvests it (never the column under the feet), the drops collected, one line', async () => {
    const s = rig({ tod: 18_000, health: 6, blade: true });
    s.pve.settings.set('sealIn', true);
    s.ents.set(50n, mob(50n, 'minecraft:player', { x: 4.5, y: F + 1.62, z: 0.5 }, { username: 'Helper' }));
    const now = performance.now();
    const ep = s.sealed(now, 74_000);
    s.grid.add(0, F - 1, 0); // the block under the feet (never dug)
    s.f.sealStep(ep, s.f.token, now, me);
    s.f.sealStep(ep, s.f.token, now + 2001, me);
    await s.f.sealing;
    const opened = s.digs.slice(0, 2);
    expect(opened.every((d) => d.requireHarvest === undefined)).toBe(true); // the way out is dug whatever the tool
    const rest = s.digs.slice(2);
    expect(rest).toHaveLength(8);
    expect(rest.every((d) => d.requireHarvest === true)).toBe(true);
    expect(s.digs.some((d) => d.p.x === 0 && d.p.z === 0 && d.p.y < F)).toBe(false);
    expect(s.collects).toEqual([3]);
    expect(s.lines).toEqual(['out of my shell after 1 min 16 s: the mobs are gone and a player is here; health 6 -> 6 of 20; picked up 10 blocks']);
    expect(s.f.ep).toBeUndefined();
    s.pve.dispose();
  });

  it('a hostile comes into the watch during the take-down: it stops and says what is left standing', async () => {
    const s = rig({ tod: 18_000, health: 14, blade: true });
    s.pve.settings.set('sealIn', true);
    const now = performance.now();
    const ep = s.sealed(now, 40_000);
    let n = 0;
    s.onDig.fn = () => {
      if (++n === 4) s.ents.set(9n, mob(9n, 'minecraft:zombie', { x: 9.5, y: F, z: 0.5 }));
    };
    s.f.sealStep(ep, s.f.token, now, me);
    s.f.sealStep(ep, s.f.token, now + 2001, me);
    await s.f.sealing;
    expect(s.digs).toHaveLength(4);
    expect(s.collects).toEqual([]);
    expect(s.lines.at(-1)).toBe('out of my shell after 42 s: the mobs are gone; health 6 -> 14 of 20; picked up 4 blocks, left 6 standing (a zombie 9 blocks off came)');
    s.pve.dispose();
  });

  it('no carried tool harvests the blocks: the way out dug, the rest left standing and said', async () => {
    const s = rig({ tod: 18_000, health: 14, blade: true, noTool: true });
    s.pve.settings.set('sealIn', true);
    const now = performance.now();
    const ep = s.sealed(now, 40_000);
    s.f.sealStep(ep, s.f.token, now, me);
    s.f.sealStep(ep, s.f.token, now + 2001, me);
    await s.f.sealing;
    expect(s.digs).toHaveLength(10);
    expect(s.lines.at(-1)).toBe('out of my shell after 42 s: the mobs are gone; health 6 -> 14 of 20; left its 8 blocks standing (no tool of mine digs them up)');
    s.pve.dispose();
  });

  it('a hit through a cell that came open with a hostile in the watch: built again (at most twice)', () => {
    const s = rig({ tod: 18_000, health: 10, blade: true });
    s.pve.settings.set('sealIn', true);
    s.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: 8.5, y: F, z: 0.5 }));
    const now = performance.now();
    const ep = s.sealed(now, 20_000);
    s.f.sealStep(ep, s.f.token, now, me);
    expect(ep.phase).toBe('sealed'); // closed: nothing to build
    s.grid.solid.delete(key({ x: 1, y: F + 1, z: 0 }));
    s.f.sealStep(ep, s.f.token, now, me);
    expect(ep.phase).toBe('sealed'); // open, no hit
    s.hit();
    s.f.sealStep(ep, s.f.token, now, me);
    expect(ep.phase).toBe('seal');
    expect((ep.shell as { repairs: number }).repairs).toBe(1);
    s.pve.dispose();
  });
});

describe('Track M13: a shell that did not go up is no shell', () => {
  it('a dig-in whose digging stops (a dig timed out) is tried once more, then the episode ends: no standing in the open as if walled in (base: `sealed` at once)', async () => {
    const s = rig({ tod: 18_000, health: 9, cobble: 0, digFail: 'timeout' });
    s.pve.settings.set('sealIn', true);
    s.ents.set(7n, mob(7n, 'minecraft:skeleton', { x: 9.5, y: F, z: 0.5 }));
    const ep: Ep = { phase: 'seal', bites: 0, start: { ...me }, startAt: performance.now() };
    s.f.ep = ep;
    s.f.sealStep(ep, s.f.token, performance.now(), me);
    await s.f.sealing;
    expect(ep.phase).toBe('seal'); // tried again
    expect(s.f.ep).toBe(ep);
    s.f.sealStep(ep, s.f.token, performance.now(), me);
    await s.f.sealing;
    expect(s.f.ep).toBeUndefined();
    expect(s.digs.length).toBe(2);
    expect(s.lines).toEqual([]); // never said it walled in
    s.pve.dispose();
  });
});
