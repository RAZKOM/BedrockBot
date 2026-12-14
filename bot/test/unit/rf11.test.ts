// Track RF11: the rules behind the round's notes, each general:
//   - W1: a trip owns the body from its start to its end (ProcessManager.own): no chore starts between its steps, and
//     nothing waits after it (FR3's timed gap, ProcessManager.bridge and TRIP_STEP_GAP_MS, is gone); danger still takes
//     the body and the walk home is never held
//   - W2: every junk throw lands away from where the bot walks next (ProcessManager.nextWalk: the goal of the walk a
//     paused or queued job goes on with), and the walks keep off the throws from the start (Avoidance `throws`); a home
//     throw keeps off the cells where the chores stand to read the chests (Realm round 10, F4)
//   - W3: a furnace the bot did not fill is no `!mend` source
//   - W4: `!get <kind>_log` counts that kind and fells its trees; `!get log` takes any kind
//   - W5: plain bows of one kind join in the crafting grid (bowJoins, combinedDamage); an enchanted one never does
// (the new exports are read off the module, so on the base source each case fails for its own rule, not an import)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Chat, CommandDef } from '../../src/chat/chat.ts';
import { registerGatherCommands } from '../../src/chat/commands.ts';
import type { Tree } from '../../src/skills/index.ts';
import * as junk from '../../src/skills/inventory/junk.ts';
import type { JunkItem } from '../../src/skills/inventory/junk.ts';
import { entryFor, lookup } from '../../src/skills/items/catalog.ts';
import * as tools from '../../src/skills/survival/tools.ts';
import * as thrown from '../../src/skills/inventory/thrown.ts';
import { chooseMendSource, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessKind, type ProcessStatus } from '../../src/tasks/process/manager.ts';
import * as gw from '../../src/tasks/gatherWood.ts';
import { GatherWoodTask, logsIn, noTreesLine, type GatherDeps } from '../../src/tasks/gatherWood.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';

class P extends BaseProcess {
  want = true;
  goal: Vec3 | undefined;
  readonly name: string;
  readonly kind: ProcessKind;
  private readonly prio: number;
  constructor(name: string, kind: ProcessKind, prio: number, goal?: Vec3) {
    super();
    this.name = name;
    this.kind = kind;
    this.prio = prio;
    this.goal = goal;
  }
  get priority(): number {
    return this.prio;
  }
  override wants(): boolean {
    return !this.done && this.want;
  }
  walkGoal(): Vec3 | undefined {
    return this.goal;
  }
  protected run(): void {}
  protected halt(): void {}
  status(): ProcessStatus {
    return { line: this.name };
  }
}


describe('W1: a trip owns the body from its start to its end (ProcessManager.own)', () => {
  it('no chore between the steps; the release lets it run at once, with no wait', () => {
    let now = 1000;
    const pm = new ProcessManager({ now: () => now });
    const mend = pm.add(new P('mend', 'auto', PRIORITY.chore));
    mend.want = false;
    pm.tick();
    expect(typeof pm.own).toBe('function');
    const release = pm.own('flying to home');
    expect(pm.ownedBy).toBe('flying to home');
    // step 1: the walk to the takeoff site
    const walk = pm.add(new P('goto', 'user', PRIORITY.user));
    pm.tick();
    expect(pm.active).toBe(walk);
    walk.want = false;
    mend.want = true;
    // the gap between the steps, however long: the chore waits
    for (let i = 0; i < 20; i++) {
      now += 1000;
      pm.tick();
      expect(pm.active).toBeUndefined();
    }
    // step 2: the flight
    const fly = pm.add(new P('fly', 'user', PRIORITY.user));
    pm.tick();
    expect(pm.active).toBe(fly);
    fly.want = false;
    pm.tick();
    expect(pm.active).toBeUndefined();
    // the trip ends: the chore runs at once, with no time passed
    release();
    expect(pm.active).toBe(mend);
    expect(pm.ownedBy).toBeUndefined();
    release(); // a second release does nothing
    pm.dispose();
  });

  it('danger still takes the body, and the walk home is not held', () => {
    const pm = new ProcessManager();
    const release = pm.own('a walk');
    const home = pm.add(new P('home', 'auto', PRIORITY.home));
    pm.tick();
    expect(pm.active).toBe(home);
    const flee = pm.add(new P('flee', 'auto', PRIORITY.flee));
    pm.tick();
    expect(pm.active).toBe(flee);
    release();
    pm.dispose();
  });

  it('the timed gap is gone from the manager and the trip (FR3: TRIP_STEP_GAP_MS, bridge)', () => {
    expect((ProcessManager.prototype as unknown as { bridge?: unknown }).bridge).toBeUndefined();
    const fly = readFileSync(new URL('../../src/chat/commands-fly.ts', import.meta.url), 'utf8');
    expect(fly).not.toMatch(/TRIP_STEP_GAP_MS|\.bridge\(/);
    expect(fly).toMatch(/owned\(/);
  });
});

describe('W2: a junk throw lands away from where the bot walks next; the walks keep off it', () => {
  it('nextWalk: the running job first, then the paused one by rank', () => {
    const pm = new ProcessManager();
    const mine = pm.add(new P('mine', 'user', PRIORITY.user, { x: 40, y: 12, z: -7 }));
    pm.tick();
    expect(pm.nextWalk()).toEqual({ x: 40, y: 12, z: -7 });
    // a chore that takes the body while the job waits throws its junk away from the job's walk
    mine.want = false;
    const room = pm.add(new P('room', 'auto', PRIORITY.chore));
    pm.tick();
    expect(pm.active).toBe(room);
    expect(pm.nextWalk()).toEqual({ x: 40, y: 12, z: -7 });
    pm.dispose();
  });

  it('every throw asks for it, and the avoidance knows the throws from the start', () => {
    const home = readFileSync(new URL('../../src/chat/commands-home.ts', import.meta.url), 'utf8');
    expect(home.match(/goesTo: \(\) => processes\.nextWalk\?\.\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    const get = readFileSync(new URL('../../src/chat/commands-get.ts', import.meta.url), 'utf8');
    expect(get).toMatch(/goesTo: \(\) => processes\.nextWalk\?\.\(\)/);
    const surv = readFileSync(new URL('../../src/skills/survival/index.ts', import.meta.url), 'utf8');
    expect(surv).toMatch(/throws: \(\) => throwSpots\(/);
  });
});

describe('W2 (Realm round 10, F4): a home throw keeps off the cells where the chores stand to read the chests', () => {
  // a row of chests (x -1..5, z -1) with the aisle south of it; the bot reads the chest at x 0 standing in the aisle.
  // Before: the chests near the feet were not judged and the throw went west along the aisle, beside the row's end,
  // where the next chest reading stands (the Realm: 9 rotten flesh carried again 42 s after the unload)
  const chests = [-1, 0, 1, 2, 3, 4, 5].map((x) => ({ x, y: 0, z: -1 }));
  const solidAt = (p: Vec3): boolean => p.y === -1 || (p.y === 0 && p.z === -1 && p.x >= -1 && p.x <= 5);
  const feet = { x: 0.5, y: 0, z: 0.5 };

  it('the cells a body reads them from: beside each chest, room for the body, a floor under it', () => {
    const cells = (thrown.standCells?.(solidAt, feet, chests) ?? []).map((c) => `${c.x} ${c.z}`);
    expect(cells).toEqual(expect.arrayContaining(['0 0', '-1 0', '5 0', '-2 -1', '6 -1', '0 -2']));
    expect(cells).not.toContain('0 -1'); // a chest
    expect(cells).not.toContain('0 1'); // beside no chest
  });

  it('the throw lands out of the aisle (south), not along it (before: west, beside the end of the row)', async () => {
    const looks: Vec3[] = [];
    const deps: thrown.ThrowAwayDeps = {
      position: () => feet,
      solidAt,
      lookAt: (p) => {
        looks.push(p);
        return Promise.resolve();
      },
      waitTicks: () => Promise.resolve(),
      drop: () => Promise.resolve({ ok: true, dropped: 0 }),
      thrown: () => ({ list: () => [], markAway: () => undefined }) as never,
      entities: () => new Map(),
      goto: () => Promise.resolve({ ok: true }),
      clearOf: () => chests,
    };
    await thrown.throwAway(deps);
    expect(looks).toHaveLength(1);
    expect(Math.round(looks[0]!.x - feet.x)).toBe(0);
    expect(looks[0]!.z - feet.z).toBeGreaterThan(3);
  });
});

describe('W3: a furnace the bot did not fill is no `!mend` source', () => {
  const base: MendSourceState = { points: 100, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 0, home: new Map(), tried: new Set() };
  it('another\'s furnace is never opened (Track RF8 took it last)', () => {
    expect(chooseMendSource({ ...base, theirs: [{ x: 1, y: 2, z: 3 }] })).toMatchObject({ kind: 'none' });
  });
});

describe('W4: `!get <kind>_log` counts that kind and fells its trees; `!get log` any kind', () => {
  it('the catalog: a kind names its gather; a plain log keeps any kind', () => {
    expect(lookup('oak_log', 20)).toMatchObject({ strategy: 'gather', command: 'gather 20 more oak' });
    expect(lookup('birch', 5)).toMatchObject({ command: 'gather 5 more birch' });
    expect(entryFor('spruce_logs')?.item).toBe('spruce_log');
    expect(entryFor('oak_log')?.note).toBeUndefined();
    expect(lookup('log', 8)).toMatchObject({ command: 'gather 8 more' });
    expect(entryFor('log')?.note).toBe('any log kind counts');
  });

  it('the count: only that kind, any kind without one', () => {
    const s = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });
    const slots = [s('oak_log', 10), s('birch_log', 7), s('spruce_log', 2), null];
    expect(logsIn(slots)).toBe(19);
    expect(logsIn(slots, 'oak')).toBe(10);
    expect(logsIn(slots, 'birch')).toBe(7);
  });

  it('a forest of another kind is not walked to', () => {
    const logs = [{ x: 0, y: 64, z: 0 }, { x: 0, y: 65, z: 0 }];
    const birch = (): { name: string } => ({ name: 'birch_log' });
    expect(gw.forestHasKind({ logs }, 'oak', birch)).toBe(false);
    expect(gw.forestHasKind({ logs }, 'birch', birch)).toBe(true);
    expect(gw.forestHasKind({ logs }, undefined, birch)).toBe(true);
    expect(gw.forestHasKind({ logs }, 'oak', () => undefined)).toBe(true); // not loaded: it may be
  });

  it('the gather fells only that kind and says how to take any', async () => {
    const tree = (x: number, kind: string): Tree => {
      const logs = [0, 1, 2].map((i) => ({ x, y: -60 + i, z: 0 }));
      return { kind, logs, base: logs[0]!, top: -58, leaves: 30, partial: false, grounded: true };
    };
    const felled: number[] = [];
    let trees = [tree(3, 'birch'), tree(8, 'birch')];
    const inv = new Inventory(() => null, () => 1n);
    const skills = {
      findTrees: () => [...trees],
      fellTree: (t: Tree) => {
        felled.push(t.base.x);
        trees = trees.filter((x) => x !== t);
        return Promise.resolve({ ok: true, broken: t.logs, left: [], repaths: 0, digFailures: 0, corrections: 0, ticksDigging: 0 });
      },
      collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
      goto: () => Promise.resolve({ ok: true }),
      cancel: () => undefined,
      status: () => ({ running: undefined }),
    } as unknown as GatherDeps['skills'];
    const g = new GatherWoodTask({ skills, inventory: inv, position: () => ({ x: 0.5, y: -60, z: 0.5 }), ready: () => true, waitTicks: () => new Promise((r) => setTimeout(r, 0)), corrections: () => 0 });
    expect(await g.start({ target: 4, kind: 'oak', noTreeRounds: 1 })).toBe('failed');
    expect(felled).toEqual([]);
    expect(g.lastError).toMatch(/no oak trees within \d+ blocks \(only oak logs count; !get log takes any kind\)/);
    expect(noTreesLine(32, { base: 0, baseRadius: 48 }, 'oak')).toBe('no oak trees within 32 blocks (only oak logs count; !get log takes any kind)');
  });

  it('`!gather <n> more <kind>` passes the kind; a word that is no kind says so', () => {
    const defs: CommandDef[] = [];
    const chat = { register: (d: CommandDef) => defs.push(d) } as unknown as Chat;
    const calls: unknown[] = [];
    registerGatherCommands(chat, {
      start: (...a: unknown[]) => {
        calls.push(a);
        return 'started';
      },
      stop: () => 'stopped',
      status: () => 'status line',
    });
    const run = (args: string[]) => {
      let out = '';
      defs[0]!.run({ args, reply: (m) => (out = m), sender: { kind: 'console' }, line: {} as never });
      return out;
    };
    expect(run(['20', 'more', 'oak'])).toBe('started');
    expect(run(['5', 'birch'])).toBe('started');
    expect(calls).toEqual([
      [20, undefined, true, 'oak'],
      [5, undefined, false, 'birch'],
    ]);
    expect(run(['5', 'plastic'])).toMatch(/^gather: no wood kind "plastic"/);
  });
});

describe('W5: plain bows of one kind join in the crafting grid; an enchanted one never does', () => {
  const bow = (slot: number, damage: number, enchanted = false): JunkItem => ({ slot, name: 'bow', count: 1, damage, ...(enchanted ? { enchants: [{ id: 19, lvl: 1 }] } : {}) });

  it('combinedDamage: both bows\' uses left and the bonus, at most new', () => {
    expect(tools.combinedDamage('bow', 300, 250)).toBe(384 - (84 + 134 + 19));
    expect(tools.combinedDamage('bow', 10, 20)).toBe(0);
    expect(tools.combinedDamage('bow', 383, 383)).toBe(384 - (1 + 1 + 19));
  });

  it('the kept plain bow takes the spare plain ones while it is worn; the rest is thrown', () => {
    // kept: slot 2 (the least worn plain bow that is no spare); spares 7, 5, 9 (most uses left first): 300 worn, then
    // 97, 44 and 21 (each join adds the bonus), so all three join
    const items = [bow(2, 300), bow(5, 350), bow(7, 200), bow(9, 380)];
    expect(junk.bowJoins(items, [5, 7, 9])).toEqual([
      { keep: 2, spare: 7 },
      { keep: 2, spare: 5 },
      { keep: 2, spare: 9 },
    ]);
    // once the kept one is new, the rest is thrown: 350 + a 10-worn spare is new
    expect(junk.bowJoins([bow(2, 350), bow(5, 10), bow(7, 20)], [5, 7])).toEqual([{ keep: 2, spare: 5 }]);
    // (Track RF22: a kept bow that is not worn takes no spare whose join loses more than a tenth of a new bow: 300 + a
    // 10-worn spare would lose 93 uses)
    expect(junk.bowJoins([bow(2, 300), bow(5, 10), bow(7, 20)], [5, 7])).toEqual([]);
    // a new kept bow takes none
    expect(junk.bowJoins([bow(2, 0), bow(5, 100)], [5])).toEqual([]);
  });

  it('an enchanted bow is never joined, as the kept one or a spare', () => {
    expect(junk.bowJoins([bow(2, 300, true), bow(5, 100)], [5])).toEqual([]);
    expect(junk.bowJoins([bow(2, 300), bow(5, 100, true)], [5])).toEqual([]);
  });

  it('a plain bow on the ground is picked up while the kept one is worn', () => {
    // (a more worn one too: the join adds its uses; before, it was left as junk)
    expect(junk.junkPickup({ name: 'bow', count: 1, damage: 350 }, [bow(2, 300)])).toBe(false);
    expect(junk.junkPickup({ name: 'bow', count: 1, damage: 350 }, [bow(2, 0)])).toBe(true);
  });

  it('the multi recipe that joins them is kept by its id', async () => {
    const { RecipeIndex, REPAIR_ITEM_UUID } = await import('../../src/skills/craft/recipes.ts');
    const r = new RecipeIndex(() => undefined);
    r.handle({ multi_recipes: [{ uuid: REPAIR_ITEM_UUID, network_id: 4321 }, { uuid: '00000000-0000-0000-0000-000000000002', network_id: 9 }] });
    expect(r.repairId()).toBe(4321);
  });
});
