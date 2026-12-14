// Track M15: Realm check round 12's faults and notes, each as a rule for any world:
//   - F1: every step of the flight and the shell owns the body as a trip does (the mend watcher holds nothing and walks
//     nowhere meanwhile); the take-down's list is every block the episode placed (a dug-in shell's roof, a doorway whose
//     dig failed), a dig that failed for a moment is tried again before its block counts as left, the line's cause is the
//     real one (a mob came, the bot was hurt, a dig failed N times) and what stands is read from the world after; no bite
//     is started in the step that opens the shell
//   - F5: the mend chore's reach is the home's area (home and its containers), and out of it the chore says why once
//   - W3: `!test mobs` counts a run's floors from before its health cut
//   - W4: the junk a walk picked up whose throw was refused is said once, not three times; a throw lands away from the
//     orbs and items lying near
//   - W5: in a shell (and fleeing at low health) a bite keeps every point, one food is kept for the way home
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as eat from '../../src/skills/survival/eat.ts';
import * as thrown from '../../src/skills/inventory/thrown.ts';
import { MobSeries, parseMobsArgs, type MobRecord, type MobSeriesPorts } from '../../src/skills/test/mobs.ts';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import { homeArea } from '../../src/skills/home/reach.ts'; // Track RF23
import { MendChore, type MendChoreDeps, type MendJob } from '../../src/tasks/process/mend.ts';
import { PveController } from '../../src/tasks/pve.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FlatGrid } from './skills/combat-fakes.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './skills/pve-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const k = (x: number, y: number, z: number): string => `${x},${y},${z}`;
const stack = (name: string, count: number): ItemStack => ({ name, count, networkId: 1, metadata: 0, blockRuntimeId: 7 });

// ---- the shell ----------------------------------------------------------------------------------------------------

const F = -60;
const pme: Vec3 = { x: 0.5, y: F, z: 0.5 };
type Ep = Record<string, unknown>;
interface Flee {
  ep: Ep | undefined;
  sealing: Promise<void> | undefined;
  sealStep(ep: Ep, t: number, now: number, me: Vec3): void;
  token: number;
}

/**
 * a controller at pme on flat ground (FlatGrid, floor -61), cobblestone and food carried; `dig(p, n)`: the answer to the
 * n-th dig of that cell (undefined: ok); a player 4 blocks east (the shell opens once the watch is clear 2 s).
 */
function rig(o: { dig?: (p: Vec3, n: number) => { ok: false; reason: string } | undefined; health?: number; food?: number; foods?: ItemStack[]; onDig?: (n: number) => void } = {}) {
  const src0 = new FakeSource();
  const loop = new FakeLoop();
  loop.pos = { ...pme };
  const ents = new Map<bigint, EntityInfo>();
  const inventory = new Inventory(() => null, () => 1n);
  let cobble = 32;
  inventory.setItem(0, 0, stack('cobblestone', cobble));
  inventory.setItem(0, 1, stack('iron_pickaxe', 1));
  (o.foods ?? [stack('bread', 8)]).forEach((f, i) => inventory.setItem(0, 2 + i, f));
  const grid = new FlatGrid();
  const key = (p: Vec3): string => k(p.x, p.y, p.z);
  const tries = new Map<string, number>();
  const digs: string[] = [];
  const mover = Object.assign(new FakeMover(), {
    collect: () => Promise.resolve({ ok: true }),
    place: (p: Vec3) => {
      grid.add(p.x, p.y, p.z);
      inventory.setItem(0, 0, stack('cobblestone', --cobble));
      return Promise.resolve({ ok: true });
    },
    dig: (p: Vec3) => {
      const n = (tries.get(key(p)) ?? 0) + 1;
      tries.set(key(p), n);
      digs.push(key(p));
      o.onDig?.(digs.length);
      const fail = o.dig?.(p, n);
      if (fail) return Promise.resolve(fail);
      if (!grid.solid.delete(key(p))) return Promise.resolve({ ok: false, reason: 'no_block' });
      inventory.setItem(0, 0, stack('cobblestone', ++cobble));
      return Promise.resolve({ ok: true });
    },
  });
  Object.assign(mover.nav, { grid });
  const self = { runtimeId: 1n, health: o.health ?? 20, food: o.food ?? 20 };
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: () => undefined };
  const pve = new PveController({
    source: src0,
    world: { entities: ents, inventory, self, blockAt: (p: Vec3) => (grid.solid.has(key(p)) ? { name: 'minecraft:cobblestone' } : grid.isSolid(p.x, p.y, p.z) ? { name: 'minecraft:dirt' } : { name: 'minecraft:air' }) },
    loop,
    skills: mover,
    home: () => undefined,
    shelter: () => undefined,
    night: { wantsShelter: () => false, inside: () => false, state: 'idle', status: () => ({ timeOfDay: 6000 }) },
    inactive: () => false,
    options: { guard: { on: false, radius: 16 } },
    log,
  });
  src0.emit('start_game', { entity_id: -42n });
  src0.emit('set_health', { health: self.health });
  pve.settings.set('mobReflex', false);
  pve.settings.set('sealIn', true);
  const lines: string[] = [];
  pve.tell = (l) => lines.push(l);
  const eats: ({ item?: string } | undefined)[] = [];
  pve.kit = () => ({ eat: (x?: { item?: string }) => (eats.push(x), Promise.resolve({ ok: true })), equip: () => Promise.resolve({ ok: true, equipped: [] }), armour: { worn: () => [], plan: () => [] }, overrides: {} });
  const f = pve.fleeProcess as unknown as Flee;
  return { pve, ents, grid, f, lines, logs, inventory, self, digs, eats, hurt: (h: number) => src0.emit('set_health', { health: h }) };
}

/** a closed surface shell round pme (8 walls, the roof, a support) and its episode, 30 s in. */
function shell(s: ReturnType<typeof rig>, o: { dugIn?: boolean; placed?: Vec3[] } = {}): Ep {
  const now = performance.now();
  const placed: Vec3[] = o.placed ?? [];
  if (!o.placed) {
    for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) placed.push({ x: dx, y: F + dy, z: dz });
    placed.push({ x: 1, y: F + 2, z: 0 }, { x: 0, y: F + 2, z: 0 });
  }
  for (const p of placed) s.grid.add(p.x, p.y, p.z);
  return { phase: 'sealed', sealedAt: now - 30_000, bites: 0, start: { ...pme }, startAt: now - 30_000, ...(o.dugIn ? { dugIn: true } : {}), shell: { why: 'test', near: 'nothing near', healthIn: 6, placed, repairs: 0, said: true } };
}

/** the episode opened (a player near, the watch clear 2 s) and the take-down run to its line. */
async function open(s: ReturnType<typeof rig>, ep: Ep): Promise<void> {
  s.ents.set(50n, mob(50n, 'minecraft:player', { x: 4.5, y: F + 1.62, z: 0.5 }, { username: 'Helper' }));
  s.f.ep = ep;
  const now = performance.now();
  s.f.sealStep(ep, s.f.token, now, pme);
  s.f.sealStep(ep, s.f.token, now + 2001, pme);
  await s.f.sealing;
}

const standing = (s: ReturnType<typeof rig>, ep: Ep): number => ((ep.shell as { placed: Vec3[] }).placed.filter((p) => s.grid.solid.has(k(p.x, p.y, p.z))).length);

describe('Track M15 F1: the shell comes down whole and says what it left', () => {
  it('the first dig (the doorway) timed out: tried again, the shell comes down whole (base: never tried again, `0 left` with it standing)', async () => {
    const s = rig({ health: 6, dig: (_p, n) => (n === 1 && s.digs.length === 1 ? { ok: false, reason: 'timeout' } : undefined) });
    const ep = shell(s);
    await open(s, ep);
    expect(standing(s, ep)).toBe(0);
    expect(s.lines.at(-1)).toBe('out of my shell after 32 s: the mobs are gone and a player is here; health 6 -> 6 of 20; picked up 10 blocks');
    s.pve.dispose();
  }, 20_000);

  it('a cell whose dig times out every time: tried 3 times, then left, and the line says so; the count is the world\'s (base: `no tool of mine digs them up` with a pickaxe carried)', async () => {
    const bad = k(-1, F + 1, 0);
    const s = rig({ health: 6, dig: (p) => (k(p.x, p.y, p.z) === bad ? { ok: false, reason: 'timeout' } : undefined) });
    const ep = shell(s);
    await open(s, ep);
    expect(s.digs.filter((d) => d === bad)).toHaveLength(3);
    expect(standing(s, ep)).toBe(1);
    expect(s.lines.at(-1)).toMatch(/; picked up 9 blocks, left 1 standing \(a dig failed 3 times\)$/);
    s.pve.dispose();
  }, 20_000);

  it('no tool harvests it: one try, the line names the tool (as before)', async () => {
    const bad = k(-1, F + 1, 0);
    const s = rig({ health: 6, dig: (p) => (k(p.x, p.y, p.z) === bad ? { ok: false, reason: 'no_tool' } : undefined) });
    const ep = shell(s);
    await open(s, ep);
    expect(s.digs.filter((d) => d === bad)).toHaveLength(1);
    expect(s.lines.at(-1)).toMatch(/; picked up 9 blocks, left 1 standing \(no tool of mine digs them up\)$/);
    s.pve.dispose();
  }, 20_000);

  it('the bot is hurt during the take-down: it stops, the rest stays, the line says why (base: dug on, `picked up 10 blocks`)', async () => {
    const ref: { s?: ReturnType<typeof rig> } = {};
    const s = rig({ health: 6, onDig: (n) => n === 3 && ref.s?.hurt(4) });
    ref.s = s;
    const ep = shell(s);
    await open(s, ep);
    expect(standing(s, ep)).toBeGreaterThan(0);
    expect(s.lines.at(-1)).toMatch(/, left \d+ standing \(I was hurt\)$/);
    s.pve.dispose();
  }, 20_000);

  it("a dug-in shell's roof whose opening dig timed out is taken down too, and counted (base: the roof stays, nothing said)", async () => {
    const roof = { x: 0, y: F + 2, z: 0 };
    const s = rig({ health: 6, dig: (_p, n) => (n === 1 ? { ok: false, reason: 'timeout' } : undefined) });
    const ep = shell(s, { dugIn: true, placed: [roof] });
    await open(s, ep);
    expect(s.grid.solid.has(k(roof.x, roof.y, roof.z))).toBe(false);
    expect(s.lines.at(-1)).toBe('out of my shell after 32 s: the mobs are gone and a player is here; health 6 -> 6 of 20; picked up 1 block');
    s.pve.dispose();
  }, 20_000);

  it('every step of the flight and the shell holds the body: the mend watcher reads it as a trip (base: no such word)', () => {
    const s = rig({ health: 6 });
    const pve = s.pve as unknown as { survivalHolds?: () => string | undefined };
    expect(pve.survivalHolds?.()).toBeUndefined();
    s.f.ep = { phase: 'seal' };
    expect(pve.survivalHolds?.()).toBe('walling in');
    s.f.ep = { phase: 'sealed' };
    expect(pve.survivalHolds?.()).toBe('walled in');
    s.f.ep = { phase: 'unseal' };
    expect(pve.survivalHolds?.()).toBe('taking the shell down');
    s.f.ep = { phase: 'away' };
    expect(pve.survivalHolds?.()).toBe('fleeing');
    s.f.ep = undefined;
    s.pve.dispose();
    // the watcher's `taken` (its holds end, its walk to the orbs stops) and its `handFree` (no hold starts) read it
    const m = src('chat/commands-mend.ts');
    expect(m).toMatch(/const bodyTaken = \(\): string \| undefined => \{[\s\S]*?pve\.survivalHolds\(\)[\s\S]*?\};/);
    expect(m).toMatch(/handFree: \(\) => \{[\s\S]*?bodyTaken\(\) === undefined/);
  });

  it('no bite starts in the step that opens the shell (base: a bite fetched as the first dig began); at food 19 none at all', async () => {
    const s = rig({ health: 6, food: 19, foods: [stack('cod', 18)] });
    const ep = shell(s);
    await open(s, ep);
    expect(s.eats).toEqual([]);
    expect(standing(s, ep)).toBe(0);
    s.pve.dispose();
  }, 20_000);
});

// ---- W5: food in a shell -----------------------------------------------------------------------------------------

describe('Track M15 W5: a bite in a shell keeps every point, one food kept for the way home', () => {
  const bite = (slots: ItemStack[], food: number, health: number, keep = 0, low = health < 14): string | undefined => eat.boundedBite?.(slots, { food, health }, { low, keep })?.name;

  it('boundedBite: the most points once the bar has room for all of them (base: none)', () => {
    expect(typeof eat.boundedBite).toBe('function');
    // full health: cod (2) at 18, not at 19; with steak (8) the steak at 12, nothing before
    expect(bite([stack('cod', 18)], 19, 20)).toBeUndefined();
    expect(bite([stack('cod', 18)], 18, 20)).toBe('cod');
    expect(bite([stack('cod', 18), stack('cooked_beef', 2)], 15, 20)).toBeUndefined();
    expect(bite([stack('cod', 18), stack('cooked_beef', 2)], 12, 20)).toBe('cooked_beef');
  });

  it('boundedBite: low health under food 18: the smallest food that brings the regeneration back, else the biggest', () => {
    expect(bite([stack('cod', 4), stack('tropical_fish', 1), stack('cooked_beef', 2)], 17, 6)).toBe('tropical_fish');
    expect(bite([stack('cod', 4), stack('cooked_beef', 2)], 16, 6)).toBe('cod');
    expect(bite([stack('cod', 4)], 10, 6)).toBe('cod');
    // at food 18 or more the regeneration runs: the no-waste rule
    expect(bite([stack('cod', 4)], 19, 6)).toBeUndefined();
  });

  it('boundedBite: one food kept for the way home, unless the bar is empty; rotten flesh only with nothing else and the food under 6', () => {
    expect(bite([stack('cod', 1)], 10, 6, 1)).toBeUndefined();
    expect(bite([stack('cod', 2)], 10, 6, 1)).toBe('cod');
    expect(bite([stack('cod', 1)], 0, 6, 1)).toBe('cod');
    expect(bite([stack('rotten_flesh', 4)], 10, 6)).toBeUndefined();
    expect(bite([stack('rotten_flesh', 4)], 5, 6)).toBe('rotten_flesh');
  });

  it('in the shell at health 6: no bite at food 19 (base: a cod, 1 of its 2 points lost), a cod at 18, the smallest one that reaches 18 at 17', () => {
    for (const [food, want] of [
      [19, []],
      [18, [{ item: 'cod' }]],
    ] as const) {
      const s = rig({ health: 6, food, foods: [stack('cod', 18), stack('tropical_fish', 1)] });
      const ep = shell(s);
      s.ents.set(7n, mob(7n, 'minecraft:zombie', { x: 4.5, y: F, z: 0.5 })); // a mob in the watch: the shell stays shut
      s.f.ep = ep;
      s.f.sealStep(ep, s.f.token, performance.now(), pme);
      expect(s.eats).toEqual(want);
      s.pve.dispose();
    }
    const s = rig({ health: 6, food: 17, foods: [stack('cod', 18), stack('tropical_fish', 1)] });
    const ep = shell(s);
    s.ents.set(7n, mob(7n, 'minecraft:zombie', { x: 4.5, y: F, z: 0.5 }));
    s.f.ep = ep;
    s.f.sealStep(ep, s.f.token, performance.now(), pme);
    expect(s.eats).toEqual([{ item: 'tropical_fish' }]);
    s.pve.dispose();
  });

  it('the one food kept is no healing in there: with the watch clear under the mark, the shell opens (`noheal`)', async () => {
    const s = rig({ health: 6, food: 12, foods: [stack('cod', 1)] });
    const ep = shell(s);
    s.f.ep = ep;
    const now = performance.now();
    s.f.sealStep(ep, s.f.token, now, pme);
    s.f.sealStep(ep, s.f.token, now + 2001, pme);
    await s.f.sealing;
    expect(s.eats).toEqual([]);
    expect(s.lines.at(-1)).toMatch(/^out of my shell after 32 s: the mobs are gone \(nothing left to eat, so no more healing in there\)/);
    s.pve.dispose();
  }, 20_000);
});

// ---- F5: the mend chore at home ----------------------------------------------------------------------------------

const piece = (name: string, left: number, max: number): MendPiece => ({ name, where: 'worn', slot: 1, left, max, mending: true, aside: false, wornOut: false });

describe('Track M15 F5: the mend chore reaches the home area where the bot idles, and says why it does not start', () => {
  const chore = (at: Vec3, containers: Vec3[]) => {
    let now = 10_000;
    const lines: string[] = [];
    const job = { phase: 'starting', aborted: undefined, chore: {}, noSource: () => undefined, planLine: () => undefined, backIn: () => undefined, run: () => new Promise(() => undefined) };
    const d = {
      processes: { userProcesses: () => [] },
      settings: { get: () => true },
      isDay: () => true,
      home: () => ({ x: 343, y: 57, z: -53 }),
      // (Track RF23: the home area, as the home logistics give it with these containers known)
      homeArea: () => homeArea({ x: 343, y: 57, z: -53 }, at, 16, containers),
      position: () => at,
      threat: () => undefined,
      pieces: () => [piece('netherite_chestplate', 210, 592)],
      busy: () => false,
      job: () => job as unknown as MendJob,
      cancel: () => undefined,
      now: () => now,
      log: { info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) },
    } as MendChoreDeps;
    const c = new MendChore(d);
    return { c, lines, tick: () => ((now += 1000), c.wants()) };
  };
  // the Realm: home 343 57 -53; the bot idles by the barrels at 321.5 64 -55.6 (21.5 off), where the chest scan ends
  const barrels = [
    { x: 320, y: 64, z: -57 },
    { x: 320, y: 65, z: -57 },
  ];

  it('by a home container 21.5 from home: the chore starts (base: never, over MEND_CHORE_HOME 16)', () => {
    const r = chore({ x: 321.5, y: 64, z: -55.6 }, barrels);
    expect(r.tick()).toBe(true);
  });

  it('out of the home area: not started, why said once in the log and in `!mend status` (base: nothing)', () => {
    const r = chore({ x: 300.5, y: 64, z: -55.6 }, barrels);
    expect(r.tick()).toBe(false);
    expect(r.tick()).toBe(false);
    // (Track RF23: the home area every home chore starts by, in its words)
    expect(r.lines.filter((l) => l.startsWith('mend chore: not here'))).toEqual(['mend chore: not here: 43 blocks from home, out of the home area']);
    expect(r.c.line()).toContain('(not here: 43 blocks from home, out of the home area)');
  });

  it('the chore is wired to the home area (Track RF23: the home logistics\' area, round its containers too)', () => {
    expect(src('chat/commands-mend.ts')).toMatch(/homeArea: area,/);
    expect(src('chat/commands-mend.ts')).toMatch(/const area = homeAreaOf\(task\);/);
  });
});

// ---- W3: `!test mobs` floors ----------------------------------------------------------------------------------------

describe('Track M15 W3: a run counts the floors its health cut started', () => {
  it('a shell begun while the health was cut is the run\'s (base: `floors none`)', async () => {
    const floors: Record<string, number> = {};
    let taken: Record<string, number> = {};
    const recs: MobRecord[] = [];
    const ports: MobSeriesPorts = {
      run: () => Promise.resolve({ ok: true }),
      restore: () => Promise.resolve({ ok: true, steps: [], commands: 0 }),
      vitals: () => {
        floors.seal = (floors.seal ?? 0) + 1; // the cut's low health walls the bot in at once
        taken = { unknown: 2 }; // the cut's own /damage: no mob's hit
        return Promise.resolve({ ok: true, steps: [] });
      },
      position: () => ({ x: 0.5, y: -60, z: 0.5 }),
      home: () => undefined,
      health: () => 6,
      food: () => 20,
      deaths: () => 0,
      recovered: () => Promise.resolve(),
      entities: () => new Map(),
      dead: () => false,
      counters: () => ({ reflex: 0, taken, floors }),
      onDamage: () => () => undefined,
      say: () => undefined,
      write: (r) => recs.push(r as MobRecord),
      now: () => Date.now(),
      sleep: () => Promise.resolve(),
    };
    const spec = parseMobsArgs(['zombie', 'health', '6', '10s']);
    if ('error' in spec) throw new Error(spec.error);
    let t = 0;
    await new MobSeries(spec, { ...ports, now: () => (t += 1000) }, 'm1ttest').run();
    const run = recs.find((r) => r.type === 'mobs')!;
    expect(run.floors).toEqual({ seal: 1 });
    expect(run.hits).toEqual({});
  });
});

// ---- W4: junk away from home -------------------------------------------------------------------------------------

describe('Track M15 W4: junk away from home', () => {
  it('the junk a walk picked up whose throw is refused: said once, with why (base: `throwing it away` three times in 1 s)', async () => {
    const s = rig();
    const inv = s.inventory;
    const before = s.pve.junkSnapshot();
    inv.setItem(0, 9, stack('rotten_flesh', 2));
    let asked = 0;
    s.pve.junkThrow = () => (asked++, Promise.resolve({ dropped: [], reason: 'kept 2 rotten_flesh: it came back after the last throw here' }));
    await s.pve.throwPickedJunk(before, 'on the walk to the orbs');
    expect(asked).toBe(1);
    expect(s.logs.filter((l) => l.startsWith('pve: picked up junk'))).toHaveLength(1);
    expect(s.logs).toContain('pve: the junk on the walk to the orbs stays carried (kept 2 rotten_flesh: it came back after the last throw here)');
    s.pve.dispose();
  }, 20_000);

  it('a throw lands away from the orbs and items lying near (base: the first free direction, onto them)', async () => {
    const feet = { x: 0.5, y: 64, z: 0.5 };
    let look: Vec3 | undefined;
    const deps = {
      position: () => feet,
      solidAt: (p: Vec3) => p.y < 64,
      lookAt: (p: Vec3) => ((look = p), Promise.resolve()),
      waitTicks: () => Promise.resolve(),
      drop: () => Promise.resolve({ ok: true, dropped: 0 }),
      thrown: () => undefined,
      entities: () => new Map<bigint, EntityInfo>(),
      goto: () => Promise.resolve({ ok: true }),
      keepOff: () => [
        { x: 6.2, y: 64, z: 0.4 },
        { x: 5.5, y: 64.2, z: 1.5 },
      ],
    } as thrown.ThrowAwayDeps;
    await thrown.throwAway(deps);
    expect(look).toBeDefined();
    expect(look!.x).toBeLessThan(feet.x); // west, away from the orbs to the east
  });
});
