// Track RF7: round 6's faults on the Realm (2026-12-09): a `!goto` sent while the home chore read the chests was lost
// without a word (the chore's window close cancelled the new walk), a teleport during the chore walked the bot home, the
// unload's counts and names, the doubled `unload:` prefix, a cut list with no `+n more`, `1 tree` for two, `1 ticks`, a
// `/testfor` with no match called refused, the bed waypoint's gone bed, and a log house taken for a forest. (F2 and W12,
// the walk home with an archer at home and after a chest job, are in skills/m10-rules.test.ts.)
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CUT_LINE, cutShort } from '../../src/chat/commands-nav.ts';
import { resumeChanges } from '../../src/chat/commands-build.ts';
import { moreList } from '../../src/chat/style.ts';
import { BotSkills, type Tree } from '../../src/skills/index.ts';
import { goneMeanwhile, MOVED_FAR, unloadLine, type UnloadReport } from '../../src/skills/home/logistics.ts';
import { CommandRunner, matchedNothing, resultText } from '../../src/skills/test/command.ts';
import { builtForest, forestAnchor, GatherWoodTask, type GatherDeps } from '../../src/tasks/gatherWood.ts';
import { CUT_OUTSIDE, GotoProcess, type ProcessMover } from '../../src/tasks/process/goto.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { noBedWhy } from '../../src/tasks/process/night.ts';
import type { Goal } from '../../src/skills/nav/goals.ts';
import type { SkillResult } from '../../src/skills/types.ts';
import type { LogCluster } from '../../src/world/find.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { silentLogger } from '../../src/log.ts';
import { fakeHome, item } from './skills/home-fakes.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen } from './skills/genworld.ts';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const never = (): boolean => false;

describe('F1: a `!goto` sent while the home chore reads the chests walks', () => {
  it('a window close stops no other skill: a walk that started before the close arrives (before: `interrupted after 1 tick`)', async () => {
    const g = flatGen();
    const h = harness({ x: 0.5, y: -60, z: 0.5 });
    let closed: ((id: number) => void) | undefined;
    const containers = {
      onClose: (fn: (id: number) => void) => {
        closed = fn;
        return () => undefined;
      },
      close: (id: number) => closed?.(id),
    };
    const world = { ...fakeWorld(g), blockAt: () => undefined, inventory: { slots: [], window: () => undefined } };
    const skills = new BotSkills({ loop: h.loop, world: world as never });
    skills.attach({ containers: containers as never, source: { queue: () => undefined } });
    h.conn.tick(3);
    let res: SkillResult | undefined;
    void skills.goto({ type: 'block', p: { x: 12, y: -60, z: 0 } }).then((r) => (res = r));
    for (let t = 0; t < 5; t++) {
      h.conn.tick();
      await tick();
    }
    expect(skills.nav.busy).toBe(true);
    // the chest job pre-empted a moment ago closes its window now (logistics.ts visit: cancelled after the open)
    let ok: boolean | undefined;
    void skills.closeContainer(41).then((r) => (ok = r));
    for (let t = 0; t < 400 && res === undefined; t++) {
      h.conn.tick();
      await tick();
    }
    expect(ok).toBe(true);
    expect(res).toEqual({ ok: true });
    expect(Math.floor(h.loop.state.pos.x)).toBe(12);
    skills.dispose();
  });

  class Job extends BaseProcess {
    readonly kind = 'user' as const;
    readonly priority = PRIORITY.user;
    readonly name: string;
    readonly log: string[];
    constructor(name: string, log: string[]) {
      super();
      this.name = name;
      this.log = log;
    }
    protected run(): void {
      this.log.push(`start ${this.name}`);
    }
    protected halt(): void {
      this.log.push(`halt ${this.name}`);
    }
    status() {
      return { line: this.name };
    }
  }

  it('onHandover runs after the old holder is paused and before the new one starts (onControl after the start)', () => {
    const log: string[] = [];
    const m = new ProcessManager();
    m.onHandover((e) => log.push(`handover ${e.from ?? '-'} -> ${e.to ?? '-'}`));
    m.onControl((e) => log.push(`control ${e.from ?? '-'} -> ${e.to ?? '-'}`));
    m.add(new Job('chore', log));
    m.add(new Job('goto', log));
    expect(log).toEqual(['handover - -> chore', 'start chore', 'control - -> chore', 'halt chore', 'handover chore -> goto', 'start goto', 'control chore -> goto']);
  });

  /** A mover whose walks wait for `finish`. */
  class Mover implements ProcessMover {
    readonly nav = { busy: false };
    private pending: ((r: SkillResult) => void) | undefined;
    goto(_g: unknown): Promise<SkillResult> {
      this.nav.busy = true;
      return new Promise((r) => (this.pending = r));
    }
    cancel(): void {
      this.finish({ ok: false, reason: 'interrupted' });
    }
    finish(r: SkillResult): void {
      const p = this.pending;
      this.pending = undefined;
      this.nav.busy = false;
      p?.(r);
    }
  }
  const goal: Goal = { type: 'block', p: { x: 30, y: -60, z: 0 } };

  it('a walk cut short while it still has control ends with the cause `outside`, and `!goto` says so; a `!stop` stays quiet', async () => {
    const m = new ProcessManager();
    const mover = new Mover();
    const p = m.add(new GotoProcess({ goal, mover, position: () => ({ x: 0.5, y: -60, z: 0.5 }) }));
    expect(m.active).toBe(p);
    mover.cancel(); // something else cancelled the walk (not the manager)
    const r = await p.result;
    expect(r).toEqual({ ok: false, reason: 'interrupted', cause: CUT_OUTSIDE });
    expect(cutShort(r)).toBe(true);
    expect(CUT_LINE).toMatch(/send it again$/);
    // stopped by the manager (a `!stop`, a new command): no cause
    const q = m.add(new GotoProcess({ goal, mover, position: () => ({ x: 0.5, y: -60, z: 0.5 }) }));
    m.stop(q, 'stopped');
    const r2 = await q.result;
    expect(r2).toEqual({ ok: false, reason: 'interrupted' });
    expect(cutShort(r2)).toBe(false);
  });
});

describe('W2: a teleport during a chest job ends it where the bot is', () => {
  it(`a teleport of more than ${MOVED_FAR} blocks during the scan: no walk back, the chest not marked, the walk stopped`, async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest' }, '-3,0,0': { kind: 'chest' }, '0,0,5': { kind: 'chest' } }, inv: [] });
    const skills = (h.logistics as unknown as { d: { skills: { open: (p: Vec3) => Promise<unknown> } } }).d.skills;
    const open = skills.open.bind(skills);
    let first = true;
    skills.open = async (p: Vec3) => {
      const r = await open(p);
      if (first) {
        first = false;
        h.logistics.teleported({ x: 4, y: 0, z: 0 }, { x: 74, y: 40, z: 0 });
      }
      return r;
    };
    const r = await h.logistics.scan(never);
    expect(r.ok).toBe(false);
    expect(h.calls.filter((c) => c.startsWith('goto'))).toHaveLength(1);
    expect(h.calls).toContain('cancel');
    expect(r.unreachable ?? []).toEqual([]);
    expect(r.failed).toEqual([]);
    // a small move (a correction) or no job: nothing happens
    const h2 = fakeHome({ containers: { '3,0,0': { kind: 'chest' }, '-3,0,0': { kind: 'chest' } }, inv: [] });
    h2.logistics.teleported({ x: 4, y: 0, z: 0 }, { x: 80, y: 0, z: 0 });
    const s2 = (h2.logistics as unknown as { d: { skills: { open: (p: Vec3) => Promise<unknown> } } }).d.skills;
    const open2 = s2.open.bind(s2);
    s2.open = async (p: Vec3) => {
      const x = await open2(p);
      h2.logistics.teleported({ x: 4, y: 0, z: 0 }, { x: 6, y: 1, z: 0 });
      return x;
    };
    const r2 = await h2.logistics.scan(never);
    expect(r2.ok).toBe(true);
    expect(r2.read).toHaveLength(2);
  });
});

describe('W5 + W4: the unload line agrees with what left the inventory', () => {
  const rep = (o: Partial<UnloadReport>): UnloadReport => ({ ok: true, moved: [], kept: [], left: [], boxes: 0, emptied: 0, chests: 1, requests: 0, shared: 0, ms: 0, ...o });

  it('a kind it meant to move that left some other way (the keeper threw it) is named: before, `5 stacks` with 6 gone and the string nowhere', () => {
    const planned = new Map([['oak_log', 18], ['stick', 2], ['string', 4]]);
    const moved = [{ name: 'oak_log', count: 18, to: 'chest 1 2 3' }, { name: 'stick', count: 2, to: 'chest 1 2 3' }];
    expect(goneMeanwhile(planned, new Map(), rep({ moved }))).toEqual([{ name: 'string', count: 4 }]);
    // thrown by the unload itself, still carried, or a kind its box steps handled: not gone
    expect(goneMeanwhile(planned, new Map([['string', 4]]), rep({ moved }))).toEqual([]);
    expect(goneMeanwhile(planned, new Map(), rep({ moved, dropped: [{ name: 'string', count: 4 }] }))).toEqual([]);
    expect(goneMeanwhile(planned, new Map(), rep({ moved, filled: [{ item: 'string', chest: 'c', from: 'c', took: 0, rounds: 1, ms: 0 }] }))).toEqual([]);
    expect(unloadLine(rep({ moved, gone: [{ name: 'string', count: 4 }] }))).toBe('unloaded: 18 oak_log -> chest 1 2 3, 2 stick -> chest 1 2 3; 4 string left the inventory meanwhile (not into a chest)');
  });

  it('the log of an unload that moved nothing says `unload:` once', async () => {
    const lines: string[] = [];
    const log = { ...silentLogger, info: (m: string) => lines.push(m) };
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('dirt', 64)] } }, inv: [item('cobblestone', 16)], log: log });
    await h.logistics.scan(never);
    await h.logistics.unload(never);
    const end = lines.filter((l) => l.startsWith('unload: '));
    expect(end.length).toBeGreaterThan(0);
    expect(lines.filter((l) => l.includes('unload: unload:'))).toEqual([]);
  });
});

describe('W6: every cut list says how many more', () => {
  it('moreList', () => {
    expect(moreList(['a', 'b', 'c'], 5)).toBe('a, b, c, +2 more');
    expect(moreList(['a', 'b'], 2)).toBe('a, b');
    expect(moreList([], 3)).toBe('+3 more');
  });

  it('the resume line: 5 air again with 3 examples ends `+2 more` (before: 3 of 5 and nothing more)', () => {
    const ex = (x: number, kind: 'air' | 'other', name: string) => ({ pos: { x, y: 66, z: 3034 }, name, kind });
    const survey = { air: 5, other: 3, low: 0, examples: [ex(1, 'air', 'air'), ex(2, 'air', 'air'), ex(3, 'air', 'air'), ex(4, 'other', 'andesite'), ex(5, 'other', 'andesite'), ex(6, 'other', 'andesite')] };
    expect(resumeChanges(survey as never, 'placed again')).toBe(', 5 air again (placed again): 1 66 3034 air, 2 66 3034 air, 3 66 3034 air, +2 more, 3 another block (left as they are): 4 66 3034 andesite, 5 66 3034 andesite, 6 66 3034 andesite');
  });
});

describe('W7: every tree felled counts', () => {
  const run = async (second: Tree): Promise<number> => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const first: Tree = { kind: 'oak', logs: [{ x: 5, y: -60, z: 0 }, { x: 5, y: -59, z: 0 }], base: { x: 5, y: -60, z: 0 }, top: -59, leaves: 0, partial: false, grounded: true };
    const fells: Tree[] = [];
    let n = 0;
    const deps: GatherDeps = {
      skills: {
        findTrees: () => [fells.length === 0 ? first : second],
        fellTree: (t: Tree) => {
          fells.push(t);
          slots[n] = { name: 'oak_log', networkId: 17, count: 1, metadata: 0 };
          n++;
          // the first felling is cut short by a guard fight after one log
          return Promise.resolve(fells.length === 1 ? { ok: false, reason: 'interrupted', broken: [t.logs[0]!], left: t.logs.slice(1), repaths: 0, digFailures: 0, corrections: 0, ticksDigging: 0 } : { ok: true, broken: t.logs, left: [], repaths: 0, digFailures: 0, corrections: 0, ticksDigging: 0 });
        },
        collect: () => Promise.resolve({ ok: true as const, gained: {}, pickedUp: 0, skipped: 0, ticks: 1, corrections: 0 }),
        goto: () => Promise.resolve({ ok: true as const }),
        open: () => Promise.resolve({ ok: false as const, reason: 'none' }),
        deposit: () => Promise.resolve({ ok: true, moved: {}, total: 0, requests: 0, errors: 0 }),
        closeContainer: () => Promise.resolve(true),
        cancel: () => undefined,
        status: () => ({}) as never,
      } as unknown as GatherDeps['skills'],
      inventory: { slots, freeSlots: () => [20, 21, 22] },
      position: () => ({ x: 0.5, y: -60, z: 0.5 }),
      ready: () => true,
      waitTicks: () => tick(),
      corrections: () => 0,
      log: silentLogger,
    };
    const g = new GatherWoodTask(deps);
    const done = g.start({ target: 2 });
    for (let i = 0; i < 50 && g.state !== 'done'; i++) await tick();
    g.stop();
    await done.catch(() => undefined);
    return g.stats.treesFelled;
  };

  it('a tree cut short by a fight and another one felled after: 2 trees (before: 1)', async () => {
    expect(await run({ kind: 'oak', logs: [{ x: 9, y: -60, z: 4 }], base: { x: 9, y: -60, z: 4 }, top: -60, leaves: 0, partial: false, grounded: true })).toBe(2);
  });

  it('the rest of the same tree felled after the fight: 1 tree', async () => {
    expect(await run({ kind: 'oak', logs: [{ x: 5, y: -59, z: 0 }], base: { x: 5, y: -59, z: 0 }, top: -59, leaves: 0, partial: false, grounded: true })).toBe(1);
  });
});

describe('W8: counts in skills/dig agree with their noun', () => {
  it('no `${n} ticks` / `blocks` / `restore(s)` without plural()', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '../../src/skills/dig');
    const bad: string[] = [];
    for (const f of readdirSync(src).filter((x) => x.endsWith('.ts'))) {
      readFileSync(join(src, f), 'utf8')
        .split('\n')
        .forEach((l, i) => {
          if (/^\s*(\/\/|\*)/.test(l)) return;
          for (const m of l.matchAll(/\$\{([^{}`]+)\} (ticks|blocks|instant blocks|restore\(s\))\b/g)) bad.push(`${f}:${i + 1}: ${m[0]}`);
        });
    }
    expect(bad).toEqual([]);
  });
});

describe('W9: a query that matched nothing is an answer, not a refusal', () => {
  it('matchedNothing: noTargetMatch and a failed /testfor; a permission refusal is still one', () => {
    expect(matchedNothing(0, 'commands.generic.noTargetMatch')).toBe(true);
    expect(matchedNothing(0, 'commands.testforblock.failed.tile')).toBe(true);
    expect(matchedNothing(0, 'commands.generic.permission.selector')).toBe(false);
    expect(matchedNothing(1, 'commands.generic.noTargetMatch')).toBe(false);
  });

  it('the runner: `/testfor` with no match logs info `no match` (before: WARN `refused`)', async () => {
    const warns: string[] = [];
    const infos: string[] = [];
    let handler: ((p: unknown) => void) | undefined;
    let sent: Record<string, unknown> | undefined;
    const conn = {
      state: 'spawned',
      on: (_n: 'command_output', fn: (p: unknown) => void) => {
        handler = fn;
        return () => undefined;
      },
      queue: (_n: 'command_request', p: Record<string, unknown>) => {
        sent = p;
      },
    };
    const runner = new CommandRunner(conn, { log: { ...silentLogger, warn: (m: string) => warns.push(m), info: (m: string) => infos.push(m) }, gapMs: 0 });
    const r = runner.run('/testfor @e[family=monster,r=24]');
    for (let i = 0; i < 5 && !sent; i++) await tick();
    const uuid = (sent!.origin as { uuid: string }).uuid;
    handler!({ origin: { uuid }, success_count: 0, output: [{ success: false, message_id: 'commands.generic.noTargetMatch', parameters: [] }] });
    const out = await r;
    expect(out).toMatchObject({ ok: false, noMatch: true });
    expect(resultText(out)).toMatch(/^no match commands\.generic\.noTargetMatch/);
    expect(warns).toEqual([]);
    expect(infos.some((l) => l.includes('no match'))).toBe(true);
  });
});

describe('W14: the night line reads the bed waypoint', () => {
  it('none set; not loaded; set and loaded with no bed: gone, with what to do', () => {
    const wp = { x: 160, y: 67, z: -86 };
    expect(noBedWhy(undefined, undefined)).toBe('no bed within 8 of the shelter or home and no bed waypoint (put a bed by home, or give me one: !bed sets it down)');
    expect(noBedWhy(wp, { blockAt: () => undefined })).toBe('no bed within 8 of the shelter or home; the bed waypoint 160 67 -86 is not loaded from here');
    expect(noBedWhy(wp, { blockAt: () => ({ name: 'air' }) as never })).toBe('no bed within 8 of the shelter or home; the bed at the bed waypoint 160 67 -86 is gone (put a bed back there, or give me one: !bed sets it down)');
  });
});

describe('W15: a log house is no forest', () => {
  const cluster = (logs: Vec3[]): LogCluster => {
    const n = logs.length;
    return { center: { x: logs.reduce((a, p) => a + p.x, 0) / n, y: logs.reduce((a, p) => a + p.y, 0) / n, z: logs.reduce((a, p) => a + p.z, 0) / n }, logs: logs.map((p) => ({ ...p })), cached: 0, distance: 30 };
  };
  /** A log house: logs at the corners of a 5 x 5 room with plank walls between, a hopper in the middle. */
  const house = cluster([0, 4].flatMap((x) => [0, 4].flatMap((z) => [0, 1, 2].map((y) => ({ x: 100 + x, y: 70 + y, z: 100 + z })))));
  const houseBlock = (p: Vec3): { name: string } => (p.x === 102 && p.z === 102 && p.y === 71 ? { name: 'hopper' } : (p.x === 100 || p.x === 104 || p.z === 100 || p.z === 104) && p.y >= 70 && p.y <= 72 && p.x >= 100 && p.x <= 104 && p.z >= 100 && p.z <= 104 ? { name: 'oak_planks' } : { name: 'air' });
  /** A grove: three trees in the open. */
  const grove = cluster([0, 6, 12].flatMap((x) => [0, 1, 2, 3].map((y) => ({ x: 200 + x, y: 70 + y, z: 200 }))));
  const open = (p: Vec3): { name: string } => (p.y < 70 ? { name: 'grass_block' } : { name: 'air' });

  it('builtForest: a built block at the centre, or logs among built blocks; a grove is none', () => {
    expect(builtForest(house, houseBlock)).toBe('hopper at its centre 102 71 102');
    expect(builtForest(house, (p) => (p.x === 102 && p.z === 102 ? { name: 'air' } : houseBlock(p)))).toBe('12 of 12 logs beside built blocks');
    expect(builtForest(grove, open)).toBeUndefined();
    expect(forestAnchor(grove)).toEqual({ x: 206, y: 71, z: 200 });
  });

  it('the gather drops the house (blacklisted) and walks to the grove', async () => {
    const walks: string[] = [];
    const black: string[] = [];
    const lines: string[] = [];
    const glog = { ...silentLogger, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
    const deps: GatherDeps = {
      skills: {
        findTrees: () => [],
        fellTree: () => Promise.resolve({ ok: false, reason: 'none', broken: [], left: [], repaths: 0, digFailures: 0, corrections: 0, ticksDigging: 0 }),
        collect: () => Promise.resolve({ ok: true as const, gained: {}, pickedUp: 0, skipped: 0, ticks: 1, corrections: 0 }),
        goto: (g: { goals: { p: Vec3 }[] }) => {
          walks.push(`${Math.floor(g.goals[0]!.p.x)} ${Math.floor(g.goals[0]!.p.z)}`);
          return Promise.resolve({ ok: true as const });
        },
        cancel: () => undefined,
        status: () => ({}) as never,
      } as unknown as GatherDeps['skills'],
      inventory: { slots: Array.from({ length: 36 }, () => null), freeSlots: () => [20, 21, 22] },
      position: () => ({ x: 150.5, y: 70, z: 150.5 }),
      ready: () => true,
      waitTicks: () => tick(),
      corrections: () => 0,
      log: glog,
    };
    const g = new GatherWoodTask(deps);
    g.useForests({
      clusters: () => [house, grove].filter((c) => !black.some((b) => c.logs.some((p) => `${p.x} ${p.y} ${p.z}` === b))),
      blacklist: (p) => black.push(`${p.x} ${p.y} ${p.z}`),
      blockAt: (p) => (p.x < 150 ? houseBlock(p) : open(p)),
    });
    void g.start({ target: 1, maxForestWalks: 1 });
    for (let i = 0; i < 20 && walks.length === 0; i++) await tick();
    g.stop();
    expect(walks[0], lines.join(' | ')).toMatch(/^20\d 200$/);
    expect(black).toHaveLength(house.logs.length);
  });
});
