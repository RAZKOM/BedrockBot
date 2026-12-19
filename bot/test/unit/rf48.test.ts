// Track RF48 (Realm check 44): the idle walk home after a job too short for the 20-tick poll (tasks/pve.ts jobHomeSee,
// ProcessManager.onAdded). On the Realm an owner's `!unload` 22.5 off home that took 0.5 s (the chest at hand) left the
// bot there 5 min: the job started and ended between two looks of jobHomeStep, which never saw it. docs/dev/pve.md
// "after a job". The farm's refused plantings: skills/farm.test.ts, skills/place-skill.test.ts. The first bite click after
// a click on a block or a break (skills/survival/eat.ts primeBite, Connection.lastClick): docs/movement.md "Using an item".
import { describe, expect, it, vi } from 'vitest';
import { clickBlockTransaction } from '../../src/skills/container/chest.ts';
import { EatController, primeBite, releaseItemTransaction, useItemTransaction } from '../../src/skills/survival/eat.ts';
import type { HandClick, ItemStack } from '../../src/world/types.ts';
import { setup as connSetup } from './connection-fakes.ts';
import { JOB_HOME_IDLE_MS, PveController } from '../../src/tasks/pve.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { EntityInfo, Vec3 } from '../../src/world/types.ts';
import { FakeLoop, FakeMover, FakeSource } from './skills/pve-fakes.ts';

const F = -60;
const HOME: Vec3 = { x: 0, y: F, z: 0 };

function controller() {
  const src = new FakeSource();
  const loop = new FakeLoop();
  const ents = new Map<bigint, EntityInfo>();
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  const self = { runtimeId: 1n, health: 20, food: 20 };
  const pve = new PveController({ source: src, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self }, loop, skills: mover, home: () => HOME, shelter: () => undefined, inactive: () => false, options: { guard: { on: false, radius: 16 } } });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health: 20 });
  pve.settings.set('mobReflex', false);
  return { src, loop, ents, pve, mover };
}

const homeWalks = (m: FakeMover): number => m.gotos.filter((g) => (g.goal.type as string) === 'block' && (g.goal as unknown as { p: Vec3 }).p.x === 0 && (g.goal as unknown as { p: Vec3 }).p.z === 0).length;

/** A user job that ends when told (`!unload` with the chest at hand: started and done within a tick or two). */
class QuickJob extends BaseProcess {
  readonly kind = 'user' as const;
  readonly priority = PRIORITY.user;
  readonly name: string;
  private readonly at: (() => void) | undefined;
  constructor(name: string, at?: () => void) {
    super();
    this.name = name;
    this.at = at;
  }
  protected run(): void {
    this.at?.();
  }
  protected halt(): void {}
  status() {
    return { line: this.name };
  }
  end(): void {
    this.finish();
  }
}

/** The loop run past the idle time with nothing going on. */
function idlePast(s: ReturnType<typeof controller>): void {
  s.loop.step(40);
  const t = performance.now();
  const spy = vi.spyOn(performance, 'now').mockReturnValue(t + JOB_HOME_IDLE_MS + 1000);
  s.loop.step(40);
  spy.mockRestore();
}

describe('Track RF48: a job of any length that started in the home area walks the idle bot home', () => {
  it('a 0.5 s `!unload` 22.5 off home, between two looks of the poll, walks it home after the idle time (before: it stood there)', () => {
    const s = controller();
    s.loop.pos = { x: 22.5, y: F, z: 0.5 }; // within guardRadius 8 + CHASE_EXTRA 16 of home, more than JOB_HOME_AT
    s.loop.step(25); // between two looks (every 20 ticks)
    const job = s.pve.processes.add(new QuickJob('unload'));
    s.loop.step(3);
    job.end(); // done before the next look
    expect(s.pve.processes.userProcesses()).toEqual([]);
    expect(s.pve.jobHomeArmed?.names).toEqual(['unload']);
    idlePast(s);
    expect(homeWalks(s.mover)).toBe(1);
    expect(s.pve.behaviour()).toBe('returning home');
    s.pve.dispose();
  });

  it('a job that ends in its own start (no tick between) arms it too; one started 45 off home does not', () => {
    for (const [x, walks] of [[22.5, 1], [45.5, 0]] as const) {
      const s = controller();
      s.loop.pos = { x, y: F, z: 0.5 };
      s.loop.step(5);
      const job: QuickJob = new QuickJob('unload', () => job.end());
      s.pve.processes.add(job);
      expect(s.pve.processes.userProcesses()).toEqual([]);
      idlePast(s);
      expect(homeWalks(s.mover), `started ${x} off`).toBe(walks);
      s.pve.dispose();
    }
  });

  it('where the job starts counts, not where the poll first sees it: a job from home that walked out before the first look arms it', () => {
    const s = controller();
    s.loop.pos = { x: 2.5, y: F, z: 0.5 };
    s.loop.step(5);
    const job = s.pve.processes.add(new QuickJob('get'));
    s.loop.pos = { x: 40.5, y: F, z: 0.5 }; // (a teleport in the test: out of the home area before the next look)
    s.loop.step(30);
    job.end();
    idlePast(s);
    expect(homeWalks(s.mover)).toBe(1);
    s.pve.dispose();
  });

  it('a short placing command (a `!goto` done between two looks) disarms an armed walk home, as a long one does', () => {
    const s = controller();
    s.loop.pos = { x: 2.5, y: F, z: 0.5 };
    const long = s.pve.processes.add(new QuickJob('mend'));
    s.loop.step(40);
    s.loop.pos = { x: 22.5, y: F, z: 0.5 };
    long.end();
    s.loop.step(25);
    expect(s.pve.jobHomeArmed?.names).toEqual(['mend']);
    const goto = s.pve.processes.add(new QuickJob('goto'));
    s.loop.step(2);
    goto.end();
    expect(s.pve.jobHomeArmed).toBeUndefined();
    idlePast(s);
    expect(homeWalks(s.mover)).toBe(0);
    s.pve.dispose();
  });

  it('ProcessManager.onAdded: told of every process added before it starts; unsubscribed, not any more', () => {
    const m = new ProcessManager();
    const seen: string[] = [];
    const started: string[] = [];
    const off = m.onAdded((p) => seen.push(`${p.name} ${started.includes(p.name) ? 'started' : 'new'}`));
    m.add(new QuickJob('a', () => started.push('a')));
    off();
    m.add(new QuickJob('b'));
    expect(seen).toEqual(['a new']);
    expect(started).toEqual(['a']);
  });
});

describe('Track RF48: the first bite click after a click on a block', () => {
  /**
   * An eater against a fake server that drops the first click into the air after a click on a block (BDS 1.26.60, the
   * rf44-farm-eat probe: such clicks got no answer; the next click into the air started). `known`: the source says
   * what the hand last did (Connection.lastClick).
   */
  function bite(last: HandClick | undefined, known: boolean) {
    let tick = 0;
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[1] = { name: 'carrot', networkId: 1, count: 64, metadata: 0 };
    const self = { food: 14, health: 20 };
    let state: 'idle' | 'pending' | 'using' | 'refused' | 'ended' = 'idle';
    let server: HandClick | undefined = last;
    let started: number | undefined;
    let clickAt = -1;
    const clicks: number[] = [];
    const lines: string[] = [];
    const loop = {
      state: { pos: { x: 0, y: 0, z: 0 }, ready: true, get tick() { return BigInt(tick); } },
      waitTicks: (n: number) => {
        for (let i = 0; i < n; i++) {
          tick++;
          if (state === 'pending' && started !== undefined && tick - started >= 1) state = 'using';
          else if (state === 'pending' && tick - clickAt >= 12) state = 'refused'; // (no answer in USE_CONFIRM_TICKS)
          if (state === 'using' && started !== undefined && tick - started >= 32) {
            self.food = 17;
            state = 'ended';
          }
        }
        return Promise.resolve();
      },
      setItemUse: (on: boolean) => {
        if (on) {
          clickAt = tick;
          state = 'pending';
        }
      },
      get itemUseState() {
        return state;
      },
    };
    const source = {
      queue: (name: string, p: Record<string, unknown>) => {
        if (name !== 'inventory_transaction') return;
        const a = (p.transaction as { transaction_data: { action_type: string } }).transaction_data.action_type;
        if (a !== 'click_air') return;
        clicks.push(tick);
        if (server !== 'block') started ??= tick; // (after a use on a block: dropped, no answer)
        server = 'air';
      },
      ...(known ? { lastClick: () => server } : {}),
    };
    const e = new EatController({
      loop,
      inventory: { slots, selected: 1, rawItem: () => undefined },
      self,
      hotbar: { select: () => true, rawItem: () => undefined },
      source,
      logger: { info: (l: string) => lines.push(l), warn: () => undefined, debug: () => undefined, error: () => undefined },
    });
    return { e, clicks, lines };
  }

  it('after a planting the bite sends a throwaway click with its own and is eaten at the first try (before: dropped, eaten 14 ticks later at the retry)', async () => {
    const after = bite('block', true);
    const r = await after.e.eat({ force: true });
    expect(r).toMatchObject({ ok: true, primed: true });
    expect(r.retries).toBeUndefined();
    expect(after.clicks).toEqual([0, 0]); // the two in one batch: no tick lost
    expect(after.lines[0]).toContain('a click first (the last click was on a block)');
    // a source that does not know its last click: as before, the retry eats it
    const blind = bite('block', false);
    const b = await blind.e.eat({ force: true });
    expect(b).toMatchObject({ ok: true, retries: 1 });
    expect(b.primed).toBeUndefined();
  });

  it('after a click into the air, or none this session: one click, as before', async () => {
    for (const last of ['air', undefined] as const) {
      const s = bite(last, true);
      const r = await s.e.eat({ force: true });
      expect(r.ok, String(last)).toBe(true);
      expect(r.primed).toBeUndefined();
      expect(s.clicks).toEqual([0]);
    }
    expect(primeBite('block')).toBe(true);
    expect(primeBite('air')).toBe(false);
    expect(primeBite(undefined)).toBe(false);
  });

  it('Connection.lastClick: a click on a block or an input with block actions is `block`, a click into the air `air` (a release, another transaction, a plain input change nothing)', () => {
    const { conn } = connSetup();
    expect(conn.lastClick()).toBeUndefined();
    const held = { network_id: 1, count: 64, metadata: 0, has_stack_id: true, stack_id: 5, block_runtime_id: 0 };
    const eye = { x: 0.5, y: 1.62, z: 0.5 };
    conn.queue('inventory_transaction', clickBlockTransaction({ pos: { x: 1, y: -1, z: 0 }, face: 1, hotbarSlot: 1, held, eye, blockRuntimeId: 7 }) as never);
    expect(conn.lastClick()).toBe('block');
    conn.queue('inventory_transaction', releaseItemTransaction({ hotbarSlot: 1, held, eye }) as never);
    conn.queue('inventory_transaction', { transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'normal', actions: [] } } as never);
    conn.queue('player_auth_input', { tick: 1n, input_data: [] } as never);
    expect(conn.lastClick()).toBe('block');
    conn.queue('inventory_transaction', useItemTransaction({ hotbarSlot: 1, held, eye }) as never);
    expect(conn.lastClick()).toBe('air');
    // a break (the digger's actions in the input)
    conn.queue('player_auth_input', { tick: 2n, input_data: ['block_action'], block_action: [{ action: 'start_break', position: { x: 1, y: 0, z: 0 }, face: 1 }] } as never);
    expect(conn.lastClick()).toBe('block');
  });
});
