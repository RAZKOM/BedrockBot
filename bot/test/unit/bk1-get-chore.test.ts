// Track BK1 (decision 0172 addendum): `!get bow` and `!get arrow` take from the carried boxes and the home chests
// before a craft (chat/commands-get.ts GetController's stock step), and the home chore runs the bow's kit job
// (tasks/process/unload.ts HomeChore `bow`). Before: `!get bow 1` answered `no way to get bow yet: it needs string, ...`
// with 51 bows in the home chests, and nothing at home took a bow when none was carried.
import { describe, expect, it } from 'vitest';
import { GetController, type GetStock } from '../../src/chat/commands-get.ts';
import type { ChatLine } from '../../src/chat/text.ts';
import type { ScanReport, UnloadReport } from '../../src/skills/home/logistics.ts';
import { ProcessManager, type Process } from '../../src/tasks/process/manager.ts';
import { BOW_BACKOFF_MS, HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';

const LINE: ChatLine = { type: 'whisper', source: 'Server', message: '!get bow', body: '!get bow', xuid: '', truth: false };
const tick = () => new Promise((r) => setTimeout(r, 0));

function proc(name: string): Process {
  return { name, kind: 'user', priority: 40, done: false, wants: () => true, start: () => undefined, resume: () => undefined, pause: () => undefined, stop: () => undefined, status: () => ({ line: `${name} line` }) } as unknown as Process;
}

function getHarness(have: { loose: number; boxes: number; home: number }, got: (n: number) => { got: number; what?: string; why?: string }) {
  const stopped: string[] = [];
  const dispatched: string[] = [];
  const takes: string[] = [];
  const obtained: string[] = [];
  const c = new GetController({
    dispatch: (_l, command) => dispatched.push(command),
    processes: { userProcesses: () => [], find: () => [], stop: (p: Process) => ((p as { done: boolean }).done = true, stopped.push(p.name), true) },
  });
  let finish: (() => void) | undefined;
  const stock: GetStock = {
    have: () => have,
    take: (item, n) => {
      takes.push(`${item} ${n}`);
      const p = proc('get');
      return { process: p, done: new Promise((r) => (finish = () => r(got(n)))) };
    },
  };
  c.stock = stock;
  c.obtain = {
    run: (_l, name, n) => {
      obtained.push(`${name} ${n ?? ''}`.trim());
      return true;
    },
    stop: () => undefined,
    status: () => undefined,
  };
  const replies: string[] = [];
  const run = (args: string) => c.run(LINE, args.split(' ').filter(Boolean), (m) => replies.push(m));
  return { c, run, replies, takes, obtained, dispatched, stopped, finish: () => finish?.() };
}

describe('Track BK1: !get bow / arrow from the stock first', () => {
  it('`!get bow 1` with 51 bows at home takes one from the chests, no craft (before: `no way to get bow yet: it needs string`)', async () => {
    const h = getHarness({ loose: 0, boxes: 0, home: 51 }, () => ({ got: 1, what: 'Infinity, 384/384 uses' }));
    h.run('bow 1');
    expect(h.takes).toEqual(['bow 1']);
    expect(h.obtained).toEqual([]);
    expect(h.replies).toEqual(['getting 1 bow: from the chests at home (51 there)']);
    h.finish();
    await tick();
    expect(h.replies.at(-1)).toBe('get bow: took 1 bow (Infinity, 384/384 uses)');
    expect(h.obtained).toEqual([]);
  });

  it('`!get arrows` with no count: up to 64 in all, a carried box first; the rest the chests lack is crafted after', async () => {
    const h = getHarness({ loose: 10, boxes: 20, home: 10 }, () => ({ got: 30, why: 'the chests at home gave 10 of 34' }));
    h.run('arrows');
    expect(h.takes).toEqual(['arrow 30']);
    expect(h.replies[0]).toBe('getting 54 arrow: from a carried box, then the chests at home (10 there); 24 more crafted after');
    h.finish();
    await tick();
    expect(h.replies.at(-1)).toBe('get arrow: took 30 arrow; 24 more to make');
    expect(h.obtained).toEqual(['arrow 24']);
  });

  it('nothing stored, or enough carried: the obtain job as before', () => {
    const h = getHarness({ loose: 0, boxes: 0, home: 0 }, () => ({ got: 0 }));
    h.run('bow');
    expect(h.takes).toEqual([]);
    expect(h.obtained).toEqual(['bow']);
    const h2 = getHarness({ loose: 1, boxes: 0, home: 5 }, () => ({ got: 0 }));
    h2.run('bow');
    expect(h2.takes).toEqual([]); // one carried, none asked for more: `already carried` is the obtain job's
    expect(h2.obtained).toEqual(['bow']);
  });

  it('`!get stop` stops the take; `!get status` names it', () => {
    const h = getHarness({ loose: 0, boxes: 0, home: 3 }, () => ({ got: 0 }));
    h.run('bow');
    h.run('status');
    expect(h.replies[1]).toMatch(/^get: 1 bow from the chests at home \(3 there\) \(running \d+ s\)$/);
    h.run('stop');
    expect(h.stopped).toEqual(['get']);
    expect(h.replies[2]).toBe('stopped get bow: from the chests at home (3 there)');
  });
});

describe('Track BK1: the home chore takes the bow kit', () => {
  function chore(due: () => boolean, took: () => boolean, over: { auto?: boolean; held?: string; stacks?: number } = {}) {
    const calls: string[] = [];
    let release: (() => void) | undefined;
    const unloadRep = (): UnloadReport => ({ ok: true, moved: [{ name: 'coal', count: 64, to: 'chest 1 2 3' }], kept: [], left: [], boxes: 0, emptied: 0, chests: 1, requests: 1, shared: 1, ms: 1 });
    const runner: HomeRunner = {
      unload: () => {
        calls.push('unload');
        return new Promise((r) => (release = () => r(unloadRep())));
      },
      scan: () => Promise.resolve({ ok: true, found: 1, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 1 } as ScanReport),
      bowKit: () => {
        calls.push('bow');
        return new Promise((r) => (release = () => r({ took: took(), line: took() ? 'bow kit: took a bow' : 'bow kit: no bow taken' })));
      },
      cancel: () => undefined,
    };
    let t = 0;
    const state = { stacks: over.stacks ?? 0 };
    const c = new HomeChore({
      runner,
      atHome: () => true,
      homeSeen: () => ({ seen: true }),
      idle: () => true,
      autoUnload: () => over.auto ?? true,
      load: () => ({ stacks: state.stacks, fullBoxes: 0 }),
      known: () => 3,
      bowKitDue: due,
      held: () => over.held,
      now: () => t,
    });
    c.sessionScan = false;
    const pm = new ProcessManager();
    pm.add(c);
    return { c, pm, calls, state, release: () => release?.(), advance: (ms: number) => (t += ms) };
  }

  it('at home with the kit lacking: a `bow` job, after an unload that is due; also with autoUnload off; never while a save is held', async () => {
    let due = true;
    const h = chore(() => due, () => true, { stacks: 20 });
    h.advance(2000);
    h.pm.tick();
    expect(h.calls).toEqual(['unload']);
    h.state.stacks = 0;
    h.release();
    await tick();
    h.advance(2000);
    h.pm.tick();
    expect(h.calls).toEqual(['unload', 'bow']);
    expect(h.c.status().line).toBe("home chore: taking the bow's kit from the chests");
    due = false;
    h.release();
    await tick();
    expect(h.c.stats.bows).toBe(1);
    expect(h.c.last?.kind).toBe('bow');
    h.advance(2000);
    h.pm.tick();
    expect(h.calls).toEqual(['unload', 'bow']);
    const off = chore(() => true, () => true, { auto: false });
    off.advance(2000);
    off.pm.tick();
    expect(off.calls).toEqual(['bow']);
    const held = chore(() => true, () => true, { held: 'a !test inv save' });
    held.advance(2000);
    held.pm.tick();
    expect(held.calls).toEqual([]);
  });

  it('a pass that took nothing waits BOW_BACKOFF_MS', async () => {
    const h = chore(() => true, () => false);
    h.advance(2000);
    h.pm.tick();
    h.release();
    await tick();
    h.advance(2000);
    h.pm.tick();
    expect(h.calls).toEqual(['bow']);
    h.advance(BOW_BACKOFF_MS);
    h.pm.tick();
    expect(h.calls).toEqual(['bow', 'bow']);
  });
});
