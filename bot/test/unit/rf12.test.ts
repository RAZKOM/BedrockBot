// Track RF12: Realm check round 11's faults and notes, each as a rule for any world:
//   - F2: a hostile keeps the mend chore off only when it can reach the bot (a path) or hurt it from where it is (a shooter
//     with a line, a drowned with a trident); drowned in water they cannot leave do not; the chore says why once
//   - F3: a home junk throw keeps off the ways the home chores walk between the containers (two rows of chests with an
//     aisle), walking first to a place from which it lands clear; the bot's own throws are remembered while they lie
//   - F4: two carried plain bows join with each other before a throw, whether or not one is kept
//   - F6: a chore that lost the body to a trip and would take it back far from there is dropped, not resumed
//   - W3: the chore's smelt fills the furnace and goes, and comes back for the output when it is ready
//   - W4, W12: a rod's Lure counts: read from the chest memory, the rod fished with, the rod the unload keeps
//   - W5: `!hold <item>` names the item moved; W7: the food chore's refusal is logged once a state; W10: another item of
//     the kind picked up on the walk out of reach is no throw that came back
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Chat, CommandDef } from '../../src/chat/chat.ts';
import { registerPanelCommands, type PanelCommandDeps, type PanelKit } from '../../src/chat/commands-panel.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { rodSlot } from '../../src/skills/fish/fisher.ts';
import { gearKept } from '../../src/skills/home/unloader.ts';
import * as junk from '../../src/skills/inventory/junk.ts';
import type { JunkItem } from '../../src/skills/inventory/junk.ts';
import * as thrown from '../../src/skills/inventory/thrown.ts';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import * as threat from '../../src/tasks/mend-threat.ts';
import type { HoldThreatDeps } from '../../src/tasks/mend-threat.ts';
import * as food from '../../src/tasks/process/food.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessKind, type ProcessStatus } from '../../src/tasks/process/manager.ts';
import * as mend from '../../src/tasks/process/mend.ts';
import { MendChore, MendJob, type MendChoreDeps, type MendJobDeps } from '../../src/tasks/process/mend.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeSource, mob } from './skills/pve-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const piece = (name: string, left: number, max: number, o: Partial<MendPiece> = {}): MendPiece => ({ name, where: 'worn', slot: 1, left, max, mending: true, aside: false, wornOut: false, ...o });

describe('F2: a hostile keeps the mend chore off only when it can reach the bot or hurt it from where it is', () => {
  const rig = (ents: EntityInfo[], verdict: (e: EntityInfo) => { ok: true; blocks: number } | { ok: false; reason: string } | 'pending', held: Record<string, number> = {}) => {
    const map = new Map(ents.map((e) => [e.runtimeId, e]));
    const me = { x: 0.5, y: 64, z: 0.5 };
    const source = new FakeSource();
    const mobs = new MobTracker(source, { entities: () => map, selfRuntimeId: () => 0n, selfPos: () => me });
    for (const [rid, id] of Object.entries(held)) source.emit('mob_equipment', { runtime_entity_id: BigInt(rid), window_id: 0, item: { network_id: id } });
    const d: HoldThreatDeps = { entities: () => map, mobs, grid: () => undefined, path: () => ({ lookup: (e) => verdict(e), peek: () => undefined }) };
    return { d, me };
  };
  // the Realm: 4 drowned in the water within 16 of home by day, none able to come out to the bot
  const drowned = [mob(11n, 'minecraft:drowned', { x: 8.5, y: 60, z: 6.5 }), mob(12n, 'minecraft:drowned', { x: -9.5, y: 60, z: 7.5 }), mob(13n, 'minecraft:drowned', { x: 3.5, y: 59, z: -12.5 })];

  it('drowned in water they cannot leave: no threat (the old rule: any hostile within 16)', () => {
    const r = rig(drowned, () => ({ ok: false, reason: 'no path' }));
    expect(threat.nearHostile(r.d, r.me, 16)).toMatch(/^a drowned/);
    expect(typeof threat.choreThreat).toBe('function');
    expect(threat.choreThreat?.(r.d, r.me, 16)).toBeUndefined();
  });

  it('a drowned with a trident and a line on the bot counts; one that can walk out to it counts; a zombie with a way counts', () => {
    const a = rig(drowned, () => ({ ok: false, reason: 'no path' }), { '11': 7 });
    expect(threat.choreThreat?.(a.d, a.me, 16)?.why).toMatch(/^a drowned 11 blocks off with a line on me/);
    const b = rig(drowned, (e) => (e.runtimeId === 12n ? { ok: true, blocks: 14 } : { ok: false, reason: 'no path' }));
    expect(threat.choreThreat?.(b.d, b.me, 16)?.why).toMatch(/^a drowned 13 blocks off with a way to me \(14 path blocks\)/);
    const z = mob(20n, 'minecraft:zombie', { x: 10.5, y: 64, z: 0.5 });
    const c = rig([z], () => ({ ok: true, blocks: 25 }));
    expect(threat.choreThreat?.(c.d, c.me, 16)?.pending).toBe(false);
    // a zombie whose only way round a wall is long is no threat to the chore
    const w = rig([z], () => ({ ok: true, blocks: 60 }));
    expect(threat.choreThreat?.(w.d, w.me, 16)).toBeUndefined();
  });

  it('a walker whose way is not known yet: pending (the chore waits for the probe); near: a threat', () => {
    const far = rig([mob(21n, 'minecraft:zombie', { x: 12.5, y: 64, z: 0.5 })], () => 'pending');
    expect(threat.choreThreat?.(far.d, far.me, 16)).toMatchObject({ pending: true });
    const near = rig([mob(22n, 'minecraft:zombie', { x: 4.5, y: 64, z: 0.5 })], () => 'pending');
    expect(threat.choreThreat?.(near.d, near.me, 16)).toMatchObject({ pending: false });
  });

  const chore = (t: () => ReturnType<MendChoreDeps['threat']>) => {
    let now = 10_000;
    const lines: string[] = [];
    let runs = 0;
    const job = { phase: 'starting', aborted: undefined, chore: {}, noSource: () => undefined, planLine: () => undefined, backIn: () => undefined, run: () => (runs++, new Promise(() => undefined)) };
    const d: MendChoreDeps = {
      processes: { userProcesses: () => [] },
      settings: { get: () => true },
      isDay: () => true,
      home: () => ({ x: 0, y: 64, z: 0 }),
      position: () => ({ x: 3, y: 64, z: 0 }),
      threat: t,
      pieces: () => [piece('diamond_pickaxe', 359, 1561)],
      busy: () => false,
      job: () => job as unknown as MendJob,
      cancel: () => undefined,
      now: () => now,
      log: { info: (m) => lines.push(m), warn: (m) => lines.push(m) },
    };
    const c = new MendChore(d);
    return { c, lines, tick: () => ((now += 1000), c.wants()), runs: () => runs };
  };

  it('the chore says why it does not start, once (the log and `!mend status`); a pending probe says nothing', () => {
    let t: ReturnType<MendChoreDeps['threat']> = { why: 'a zombie 10 blocks off with a way to me (12 path blocks)', pending: false };
    const r = chore(() => t);
    expect(r.tick()).toBe(false);
    t = { why: 'a zombie 9 blocks off with a way to me (11 path blocks)', pending: false };
    expect(r.tick()).toBe(false);
    expect(r.lines.filter((l) => l.includes('not now: a zombie'))).toEqual(['mend chore: not now: a zombie 10 blocks off with a way to me (12 path blocks)']);
    expect(r.c.line()).toContain('(not now: a zombie 9 blocks off');
    t = { why: 'a zombie 14 blocks off, its way to me not known yet', pending: true };
    expect(r.tick()).toBe(false);
    t = undefined;
    expect(r.tick()).toBe(true);
    // a pass under way goes on while a far mob's way is probed, and stops for one that can reach the bot
    t = { why: 'a zombie 14 blocks off, its way to me not known yet', pending: true };
    expect(r.c.wants()).toBe(true);
    t = 'a zombie 5 blocks off';
    expect(r.c.wants()).toBe(false);
  });

  it('the chore is wired to that rule (no longer to any hostile within 16)', () => {
    expect(src('chat/commands-mend.ts')).toMatch(/threat: \(\) => choreThreat\(threatDeps, mobility\.loop\.state\.pos, MEND_CHORE_HOME\)/);
    // and so are the steps that stand at their source: the fishing (between casts and in a cast) and the ore (live on
    // bds-farm: the chore started past 3 penned drowned, then its fishing ended at once for `a drowned 13 blocks off`)
    const m = src('chat/commands-mend.ts');
    expect(m).toMatch(/const t = reaches\(\);\s*if \(t\) return \{ n, why: `a hostile/);
    expect(m).toMatch(/cancelled: \(\) => cancelled\(\) \|\| reaches\(\) !== undefined/);
    expect(m).toMatch(/const t = reaches\(\);\s*if \(t\) \{\s*why = `a hostile/);
  });
});

describe('F3: a home junk throw keeps off the ways the home chores walk (two rows of chests with an aisle)', () => {
  // the Realm's layout: a row of chests at z 0 and one at z 8 (x 0..8), the aisle z 1..7 between them, walls behind both
  // rows (z -1 and z 9) and at x -1; open ground east of x 9. The unload reads the last chest of the second row standing
  // in the aisle at its west end, and throws there.
  const rowA = Array.from({ length: 9 }, (_, x) => ({ x, y: 0, z: 0 }));
  const rowB = Array.from({ length: 9 }, (_, x) => ({ x, y: 0, z: 8 }));
  const chests = [...rowA, ...rowB];
  const solidAt = (p: Vec3): boolean => {
    if (p.y === -1) return true;
    if (p.y < -1 || p.y > 2) return false;
    if (chests.some((c) => c.x === p.x && c.z === p.z && p.y === 0)) return true;
    if (p.x <= 9 && (p.z === -1 || p.z === 9)) return true; // the walls behind the rows
    if (p.x === -1 && p.z >= -1 && p.z <= 9) return true;
    return false;
  };
  const inAisle = (x: number, z: number): boolean => x >= -0.5 && x <= 9.5 && z >= 0.5 && z <= 7.5;

  it('the ways between the stand cells cover the aisle', () => {
    const feet = { x: 0.5, y: 0, z: 7.5 };
    const stands = thrown.standCells(solidAt, feet, chests);
    const walk = thrown.walkCells?.(stands, 0) ?? new Set<string>();
    for (const z of [1, 3, 4, 5, 7]) for (const x of [0, 4, 8]) expect(walk.has(`${x},${z}`)).toBe(true);
    expect(walk.has('16,4')).toBe(false);
  });

  it('the throw lands off the aisle: the bot walks out of it first (before: thrown into the aisle where it stood)', async () => {
    let feet = { x: 0.5, y: 0, z: 7.5 };
    const looks: Vec3[] = [];
    const gotos: unknown[] = [];
    let at = feet;
    const deps: thrown.ThrowAwayDeps = {
      position: () => feet,
      solidAt,
      lookAt: (p) => {
        looks.push(p);
        at = feet;
        return Promise.resolve();
      },
      waitTicks: () => Promise.resolve(),
      drop: () => Promise.resolve({ ok: true, dropped: 0 }),
      thrown: () => ({ list: () => [], markAway: () => undefined }) as never,
      entities: () => new Map(),
      goto: (g) => {
        gotos.push(g);
        if (g.type === 'block') feet = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      clearOf: () => chests,
      walksTo: () => [{ x: 4, y: 0, z: 4 }],
    };
    const r = await thrown.throwAway(deps);
    expect(looks).toHaveLength(1);
    const dx = looks[0]!.x - at.x;
    const dz = looks[0]!.z - at.z;
    const n = Math.hypot(dx, dz);
    const land = { x: at.x + (dx / n) * thrown.THROW_LAND, z: at.z + (dz / n) * thrown.THROW_LAND };
    expect(inAisle(land.x, land.z)).toBe(false);
    expect(inAisle(at.x, at.z)).toBe(false);
    expect(gotos).toHaveLength(1);
    expect(r.from).toBeDefined();
  });

  it('the bot\'s own throws are remembered while they lie (an item ages only while its chunk ticks)', () => {
    let t = 0;
    const th = new thrown.ThrownItems({ position: () => ({ x: 0.5, y: 0, z: 0.5 }), now: () => t });
    th.expect('rotten_flesh', 14);
    th.added({ runtimeId: 5n, type: 'minecraft:item', pos: { x: 0.6, y: 1.2, z: 0.5 }, item: { name: 'rotten_flesh', count: 14, networkId: 1, metadata: 0 } } as EntityInfo);
    t = 6 * 60_000; // the live pile still lay 6 minutes later
    const ents = new Map<bigint, EntityInfo>([[5n, { runtimeId: 5n, type: 'minecraft:item', pos: { x: 2.5, y: 0, z: 3.5 } } as EntityInfo]]);
    expect(thrown.throwSpots(th, ents)).toEqual([{ x: 2.5, y: 0, z: 3.5 }]);
    expect(th.has(5n)).toBe(true);
  });

  it('every home throw names the places the chores walk to', () => {
    expect(src('chat/commands-home.ts').match(/walksTo: homeWalks/g)).toHaveLength(2);
  });
});

describe('F4: two carried plain bows join with each other before a throw, whether or not one is kept', () => {
  const bow = (slot: number, damage: number, enchanted = false): JunkItem => ({ slot, name: 'bow', count: 1, damage, ...(enchanted ? { enchants: [{ id: 19, lvl: 1 }] } : {}) });

  it('a bow in the home chests makes both spares: they join into the less worn (the Realm: data 200 and 250 thrown)', () => {
    expect(junk.bowJoins([bow(5, 200), bow(7, 250)], [5, 7])).toEqual([{ keep: 5, spare: 7 }]);
    // three: the least worn takes the others while it is worn
    expect(junk.bowJoins([bow(5, 300), bow(6, 350), bow(7, 200)], [5, 6, 7])).toEqual([
      { keep: 7, spare: 5 },
      { keep: 7, spare: 6 },
    ]);
  });

  it('never an enchanted bow; one spare alone joins nothing', () => {
    expect(junk.bowJoins([bow(5, 200, true), bow(7, 250)], [5, 7])).toEqual([]);
    expect(junk.bowJoins([bow(5, 200)], [5])).toEqual([]);
  });
});

describe('F6: a chore that lost the body to a trip is dropped when the body is far from where it lost it', () => {
  class P extends BaseProcess {
    want = true;
    resumed = 0;
    resets = 0;
    readonly name: string;
    readonly kind: ProcessKind;
    private readonly prio: number;
    constructor(name: string, kind: ProcessKind, prio: number) {
      super();
      this.name = name;
      this.kind = kind;
      this.prio = prio;
      this.persistent = kind === 'auto';
    }
    get priority(): number {
      return this.prio;
    }
    override wants(): boolean {
      return !this.done && this.want;
    }
    protected run(_t: number, resumed: boolean): void {
      if (resumed) this.resumed++;
    }
    protected halt(): void {}
    protected override reset(): void {
      this.resets++;
      this.want = false; // (the episode forgotten: it judges again and finds nothing to do here)
    }
    status(): ProcessStatus {
      return { line: this.name };
    }
  }
  const rig = () => {
    let pos: Vec3 = { x: 343, y: 57, z: -53 };
    const lines: string[] = [];
    const pm = new ProcessManager({ body: () => ({ pos }), log: { info: (m: string) => lines.push(m), debug: () => undefined, warn: () => undefined, error: () => undefined } });
    const foodChore = pm.add(new P('food', 'auto', PRIORITY.chore));
    pm.tick();
    expect(pm.active).toBe(foodChore);
    return { pm, foodChore, lines, move: (p: Vec3) => (pos = p) };
  };

  it('`!fly 880 80 -85` with the food chore at work: at the goal the chore is dropped, not run (live: it flew home 697 blocks)', () => {
    const r = rig();
    const release = r.pm.own('flying to 880 80 -85');
    const fly = r.pm.add(new P('fly', 'user', PRIORITY.user));
    r.pm.tick();
    expect(r.pm.active).toBe(fly);
    r.move({ x: 1040, y: 80, z: -53 });
    fly.want = false;
    r.pm.tick();
    release();
    r.pm.tick();
    expect(r.pm.active).toBeUndefined();
    expect(r.foodChore.resets).toBe(1);
    expect(r.lines.some((l) => l.startsWith("process: food dropped: the body is 697 blocks from where it stopped"))).toBe(true);
  });

  it('a short command near where it stopped: the chore goes on', () => {
    const r = rig();
    const go = r.pm.add(new P('goto', 'user', PRIORITY.user));
    r.pm.tick();
    r.move({ x: 350, y: 57, z: -48 });
    go.want = false;
    r.pm.tick();
    expect(r.pm.active).toBe(r.foodChore);
    expect(r.foodChore.resets).toBe(0);
  });
});

describe('W3: the chore\'s smelt fills the furnace and goes; it comes back for the output when it is ready', () => {
  const rig = (readyIn: number | undefined, fish = false) => {
    const furnace = { x: 341, y: 57, z: -54 };
    const steps: string[] = [];
    const jd: MendJobDeps = {
      pieces: () => [piece('diamond_pickaxe', 359, 1561)],
      hand: { want: undefined, job: false },
      furnaces: () => [furnace],
      furnaceReadyIn: () => readyIn,
      collect: () => (steps.push('collect'), Promise.resolve(0)),
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 64,
      home: () => new Map([['raw_copper', 32]]),
      withdraw: () => Promise.resolve(0),
      ore: () => undefined,
      run: () => Promise.resolve(undefined),
      now: () => 0,
      fishing: () => (fish ? { stand: { x: 330, y: 64, z: -38 }, water: { x: 330, y: 63, z: -36 }, walk: 10, rod: 'carried', uses: 300, lure: 3 } : undefined),
      fish: () => (steps.push('fish'), Promise.resolve({ n: 0, why: 'stopped' })),
    };
    const job = new MendJob(jd, undefined, 10, { cap: () => 32, spent: () => undefined, plan: { trips: () => false, critical: () => false } });
    return { job, steps };
  };

  it('a furnace still smelting is no source to stand by: the pass says when it comes back', async () => {
    const r = rig(250_000);
    expect(r.job.noSource()).toMatch(/^the furnace at 341 57 -54 smelts what I put in \(ready in 250 s\): I come back for its output/);
    expect(r.job.backIn?.()).toBe(250_000 - mend.MEND_FURNACE_WAIT_MS);
    const rep = await r.job.run();
    expect(r.steps).toEqual([]);
    expect(rep.backIn).toBe(250_000 - mend.MEND_FURNACE_WAIT_MS);
  });

  it('while it smelts, another source runs (fishing), and no second furnace is filled; ready: its output is taken', async () => {
    const f = rig(250_000, true);
    expect(f.job.planLine()).toMatch(/^fishing/);
    const ready = rig(5_000);
    await ready.job.run();
    expect(ready.steps[0]).toBe('collect');
  });

  it('the chore runs its smelt filling and going; the cooker and the smelt job leave the furnace working', () => {
    expect(src('chat/commands-mend.ts')).toMatch(/s\.inline\(\{ names: \[m\[1\]!\], n: Number\(m\[2\]\), \.\.\.\(tripJob \? \{\} : \{ leave: true \}\) \}/);
    expect(src('skills/food/cook.ts')).toMatch(/if \(o\.leave\) \{\s*res\.readyTicks = input\.count \* per;\s*return 'left';/);
    expect(src('chat/commands-smelt.ts')).toMatch(/held: \(\) => \(lastSmelt && !lastSmelt\.job\.over \? lastSmelt\.job\.heldAt : undefined\) \?\? leftIn\?\.at/);
  });
});

describe('W4, W12: a rod\'s Lure counts', () => {
  const rod = (damage: number, ench: { id: number; lvl: number }[] = []): ItemStack => ({ name: 'fishing_rod', count: 1, damage, enchants: ench, networkId: 1, metadata: 0 });

  it('the rod fished with: the most Lure first (before: the least worn)', () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[3] = rod(0);
    slots[7] = rod(120, [{ id: 24, lvl: 3 }]);
    expect(rodSlot(slots, () => true)).toBe(7);
  });

  it('the unload keeps the best rod (the Lure III one), and a Mending one as ever', () => {
    const kept = gearKept([
      { slot: 3, name: 'fishing_rod', count: 1, damage: 0, enchants: [{ id: 24, lvl: 3 }] },
      { slot: 4, name: 'fishing_rod', count: 1, damage: 246, enchants: [{ id: 26, lvl: 1 }] },
      { slot: 5, name: 'fishing_rod', count: 1, damage: 10 },
    ]);
    expect([...kept].sort()).toEqual([3, 4]);
  });

  it('the chest memory keeps the best Lure of its rods; a rod at home is priced by it', () => {
    expect(src('skills/home/logistics.ts')).toMatch(/if \(lure > 0\) r3\.lure = lure;/);
    expect(src('world/cache/chests.ts')).toMatch(/\.\.\.\(Number\(o\.lure\) > 0 \? \{ lure: Number\(o\.lure\) \} : \{\}\)/);
    expect(src('chat/commands-mend.ts')).toMatch(/lure: rod \? enchantLevel\(rod, LURE\) : homeRodLure\(\)/);
  });
});

describe('W5, W7, W10', () => {
  it('W5: `!hold <item>` names the item moved, also while the slot still shows what was there', async () => {
    const defs = new Map<string, CommandDef>();
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[8] = { name: 'leather', count: 1, networkId: 2, metadata: 0 };
    slots[18] = { name: 'diamond_pickaxe', count: 1, networkId: 3, metadata: 0 };
    const kit: PanelKit = { busy: false, requests: { withScreen: (fn) => fn(), send: () => Promise.resolve({ status: 'ok' }) }, hotbarWhy: () => Promise.resolve(8) };
    const deps: PanelCommandDeps = {
      chat: { register: (d: CommandDef) => defs.set(d.name, d) } as unknown as Chat,
      task: {},
      world: { inventory: { slots, window: () => undefined, setItem: () => undefined } },
      pve: { hotbar: { select: () => true, noteRaw: () => undefined } },
      needsWalking: (c) => `${c} needs walking`,
    };
    registerPanelCommands(deps, () => kit);
    const out: string[] = [];
    defs.get('hold')!.run({ args: ['diamond_pickaxe'], reply: (m: string) => out.push(m) } as never);
    await new Promise<void>((r) => setImmediate(r));
    expect(out).toEqual(['holding diamond_pickaxe x1 (hotbar slot 8) until a job of mine picks another item']);
  });

  it('W7: the food chore\'s refusal is one state whatever its numbers', () => {
    expect(food.whyKind?.('no hunt 140 blocks from home (within 64 only)')).toBe(food.whyKind?.('no hunt 141 blocks from home (within 64 only)'));
    expect(food.whyKind?.('no hunt 140 blocks from home (within 64 only)')).not.toBe(food.whyKind?.('no hunt at time of day 12000 (a hunt starts by day with time to come back by 9000)'));
  });

  it('W10: an item of the kind the bot did not throw, picked up meanwhile, is counted apart', () => {
    const th = new thrown.ThrownItems({ position: () => ({ x: 0.5, y: 0, z: 0.5 }), now: () => 0 });
    th.taken(9n, true, { name: 'minecraft:rotten_flesh', count: 1 });
    th.taken(10n, false, { name: 'rotten_flesh', count: 1 }); // (another player's)
    expect(th.others?.().get('rotten_flesh')).toBe(1);
    expect(src('chat/commands-home.ts')).toMatch(/leftInventory\(dropped, \(n\) => before\.get\(n\) \?\? 0, \(n\) => world\.inventory\.count\(n\) - picked\(n\)\)/);
  });
});
