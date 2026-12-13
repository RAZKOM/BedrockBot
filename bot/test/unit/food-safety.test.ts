// docs/dev/food.md "A job's food stock" and "When a hunt may start", docs/dev/survival.md "Rotten flesh" and
// "Phantoms", docs/dev/pve.md "Healing at home after a flee" and "The elytra flee keeps near home", decision 0139: each rule on fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { Logger } from '../../src/log.ts';
import { FLEE_FLY, FLEE_LEASH, FLEE_SHORT, fleeBearings, fleeToward } from '../../src/skills/fly/flee.ts';
import { DAWN, FOOD_STOCK_DEFAULT, HUNT_BACK_BY, HUNT_HOME_RADIUS, HUNT_HOME_START, herdTripOk, huntRefusal, huntWindow, LONG_JOB_MS, STOCK_FILL, stockTakes } from '../../src/skills/food/stock.ts';
import { BAD_FOOD_BELOW, chooseFood, effectiveFood, HUNGER_EFFECT, hungerLoss, HungerWatch, wantsToEat } from '../../src/skills/survival/eat.ts';
import type { SleepController, SleepEvent, SleepResult } from '../../src/skills/survival/sleep.ts';
import { atDest, HEAL_FAR, HEAL_HOLD_MS, HealHomeProcess, healDest, type HealHost, type HealView } from '../../src/tasks/heal-home.ts';
import { NightSafety } from '../../src/tasks/night.ts';
import { FoodStockProcess, NEVER_PAUSES } from '../../src/tasks/process/food-stock.ts';
import { goalTest } from '../../src/skills/nav/goals.ts';
import { FLEE_TETHER } from '../../src/tasks/pve.ts';
import type { FoodDeps } from '../../src/tasks/process/food.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessStatus } from '../../src/tasks/process/manager.ts';
import { NightProcess, PHANTOM_WARN_NIGHTS } from '../../src/tasks/process/night.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeMover } from './skills/pve-fakes.ts';
import { loadedView, SEEN_SETTLE_MS } from '../../src/world/seen.ts';

const item = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });
const flush = async (n = 10): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
function captureLog(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const put = (m: string): void => {
    lines.push(m);
  };
  const log = { info: put, warn: put, error: put, debug: put, child: () => log } as unknown as Logger;
  return { log, lines };
}

class UserProc extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: string;
  constructor(name = 'build-hold') {
    super();
    this.name = name;
  }
  get priority(): number {
    return PRIORITY.user;
  }
  protected run(): void {}
  protected halt(): void {}
  status(): ProcessStatus {
    return { line: this.name };
  }
}

describe('Track K8: rotten flesh is a last resort, its Hunger counted', () => {
  it('with real food carried rotten flesh is never chosen; it is eaten only under BAD_FOOD_BELOW with nothing else', () => {
    const both = [item('rotten_flesh', 10), item('bread', 2)];
    expect(chooseFood(both, { food: 4, health: 20 })?.name).toBe('bread');
    const flesh = [item('rotten_flesh', 10)];
    expect(chooseFood(flesh, { food: 9, health: 20 })).toBeUndefined(); // food 9: no rotten flesh, it would not hold
    expect(chooseFood(flesh, { food: BAD_FOOD_BELOW - 1, health: 20 })?.name).toBe('rotten_flesh'); // only to stay alive
  });

  it('the Hunger effect counts: food 9 with Hunger left reads lower, and the eater wants food earlier', () => {
    expect(effectiveFood({ food: 9, health: 20 })).toBe(9);
    expect(effectiveFood({ food: 9, health: 20, hunger: 4 })).toBe(5);
    expect(wantsToEat({ food: 18, health: 20 })).toBe(false);
    expect(wantsToEat({ food: 18, health: 20, hunger: 1 })).toBe(true);
    // food 9 that the effect will drain to 5 counts as 5: rotten flesh again only below BAD_FOOD_BELOW
    expect(chooseFood([item('rotten_flesh', 3)], { food: 9, health: 20, hunger: 4 })?.name).toBe('rotten_flesh');
  });

  it('HungerWatch follows the mob_effect packets for the bot (effect 17), the remove and a respawn', () => {
    const handlers = new Map<string, (p: Record<string, unknown>) => void>();
    const source = { on: (name: string, fn: (p: Record<string, unknown>) => void) => (handlers.set(name, fn), () => handlers.delete(name)) };
    let now = 0;
    const w = new HungerWatch(source, () => 7n, () => now);
    expect(w.loss()).toBe(0);
    handlers.get('mob_effect')!({ runtime_entity_id: 99n, effect_id: HUNGER_EFFECT, event_id: 'add', amplifier: 0, duration: 600 });
    expect(w.loss()).toBe(0); // another entity
    handlers.get('mob_effect')!({ runtime_entity_id: 7n, effect_id: 19, event_id: 'add', amplifier: 0, duration: 600 });
    expect(w.loss()).toBe(0); // poison is not hunger
    handlers.get('mob_effect')!({ runtime_entity_id: 7n, effect_id: HUNGER_EFFECT, event_id: 'add', amplifier: 0, duration: 600 });
    const full = w.loss();
    expect(full).toBeGreaterThan(0);
    expect(full).toBeCloseTo(hungerLoss({ amplifier: 0, until: 30_000 }, 0));
    now = 15_000;
    expect(w.loss()).toBeCloseTo(full / 2);
    handlers.get('mob_effect')!({ runtime_entity_id: 7n, effect_id: HUNGER_EFFECT, event_id: 'remove' });
    expect(w.loss()).toBe(0);
    handlers.get('mob_effect')!({ runtime_entity_id: 7n, effect_id: HUNGER_EFFECT, event_id: 1, amplifier: 1, duration: 200 });
    expect(w.loss()).toBeGreaterThan(0);
    handlers.get('respawn')!({ state: 1 });
    expect(w.loss()).toBe(0);
    w.dispose();
    expect(handlers.size).toBe(0);
  });
});

describe('Track K8: when a hunt may start', () => {
  it('by day with time to come back: a minute at the herd and the walk both ways done by HUNT_BACK_BY', () => {
    expect(huntWindow(undefined)).toBe(true); // an unknown clock counts as day (as the chore always did)
    expect(huntWindow(DAWN + 100)).toBe(true);
    expect(huntWindow(1000)).toBe(true);
    expect(huntWindow(HUNT_BACK_BY - 1300)).toBe(true);
    expect(huntWindow(HUNT_BACK_BY - 1100)).toBe(false); // no minute left
    expect(huntWindow(12500)).toBe(false); // dusk
    expect(huntWindow(18000)).toBe(false); // night
    expect(huntWindow(24000 + 1000)).toBe(true); // the clock past one day
    expect(huntWindow(8000, 50)).toBe(true);
    expect(huntWindow(8000, 200)).toBe(false); // 200 blocks out and back do not fit before 11000
  });

  it('near home only: the start within HUNT_HOME_START, herds within HUNT_HOME_RADIUS of home', () => {
    const home = { x: 0, y: 64, z: 0 };
    expect(huntRefusal({ time: 3000, home, at: { x: 10, y: 64, z: 0 } })).toBeUndefined();
    expect(huntRefusal({ time: 3000, home, at: { x: HUNT_HOME_START + 10, y: 64, z: 0 } })).toMatch(/blocks from home/);
    expect(huntRefusal({ time: 13000, home, at: { x: 0, y: 64, z: 0 } })).toMatch(/no hunt at time of day 13000/);
    expect(huntRefusal({ time: 3000, home: undefined, at: { x: 500, y: 64, z: 0 } })).toBeUndefined(); // no home: anywhere
    expect(herdTripOk({ x: 100, z: 0 }, { x: 0, z: 0 }, home, 3000)).toBe(true);
    expect(herdTripOk({ x: HUNT_HOME_RADIUS + 20, z: 0 }, { x: 0, z: 0 }, home, 3000)).toBe(false);
    expect(herdTripOk({ x: 100, z: 0 }, { x: 0, z: 0 }, home, 9500)).toBe(false); // not back by 11000
  });
});

describe("Track K8: a job's food stock", () => {
  it('the chest take: the most nutritious kinds first up to STOCK_FILL x the stock, never the bad or precious foods', () => {
    const home = new Map([
      ['bread', 64],
      ['cooked_beef', 3],
      ['rotten_flesh', 64],
      ['golden_apple', 5],
      ['spider_eye', 10],
    ]);
    const t = stockTakes(10, FOOD_STOCK_DEFAULT, home);
    expect(t[0]).toEqual({ name: 'cooked_beef', n: 3 }); // 24 points
    expect(t[1]?.name).toBe('bread');
    const points = 10 + 3 * 8 + (t[1]?.n ?? 0) * 5;
    expect(points).toBeGreaterThanOrEqual(FOOD_STOCK_DEFAULT * STOCK_FILL);
    expect(t.map((x) => x.name)).not.toContain('rotten_flesh');
    expect(t.map((x) => x.name)).not.toContain('golden_apple');
    expect(stockTakes(FOOD_STOCK_DEFAULT, FOOD_STOCK_DEFAULT, home)).toEqual([]); // the stock is met
    expect(stockTakes(5, FOOD_STOCK_DEFAULT, new Map([['rotten_flesh', 64]]))).toEqual([]);
  });

  function stockRig(o: { points?: number; homeFood?: Map<string, number>; time?: number; home?: Vec3 | null; activeName?: string } = {}) {
    const settings = new RuntimeSettings();
    const pm = new ProcessManager();
    let now = 0;
    let points = o.points ?? 4;
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const pos = { x: 2, y: 64, z: 2 };
    const home = o.home === null ? undefined : (o.home ?? { x: 0, y: 64, z: 0 });
    const homeFood = o.homeFood ?? new Map([['cooked_beef', 20]]);
    const asked: string[] = [];
    let release: (() => void) | undefined;
    const food = {
      processes: pm,
      settings,
      hunter: { peek: () => undefined } as unknown as FoodDeps['hunter'],
      cooker: { furnaces: () => [], cook: () => Promise.resolve({ ok: false, reason: 'no_furnace', cooked: {}, fuel: {}, ticks: 0 }) } as unknown as FoodDeps['cooker'],
      position: () => pos,
      view: loadedView(() => pos),
      inventory: { slots },
      isDay: () => true,
      cancel: () => undefined,
      now: () => now,
      timeOfDay: () => o.time ?? 3000,
      home: () => home,
    } satisfies FoodDeps;
    const { log, lines } = captureLog();
    const stock = pm.add(
      new FoodStockProcess({
        food,
        points: () => points,
        homeFood: () => homeFood,
        fromHome: (name, n) => {
          asked.push(`${n} ${name}`);
          return new Promise((r) => {
            release = () => {
              points += n * 8;
              r({ got: n });
            };
          });
        },
        bodyBusy: () => undefined,
        log,
      }),
    );
    return {
      pm,
      stock,
      asked,
      lines,
      settings,
      advance: (ms: number) => {
        now += ms;
      },
      release: () => release?.(),
      setPoints: (n: number) => {
        points = n;
      },
    };
  }

  it('a job that has run a minute with the food under foodStock pauses while the bot takes food from the chests at home, then goes on', async () => {
    const r = stockRig({ points: 4 });
    const job = r.pm.add(new UserProc());
    r.pm.tick();
    expect(r.pm.active).toBe(job); // a short command is never held up
    r.advance(LONG_JOB_MS + 1000);
    r.pm.tick();
    expect(r.pm.active).toBe(r.stock);
    expect(r.pm.stack().map((e) => `${e.name}:${e.state}`)).toEqual(['food-stock:active', 'build-hold:paused']);
    expect(r.asked).toEqual(['10 cooked_beef']); // to STOCK_FILL x 40 = 80 points: (80 - 4) / 8 rounded up
    r.release();
    await flush();
    r.pm.tick();
    expect(r.pm.active).toBe(job);
    expect(r.stock.last).toMatchObject({ before: 4, after: 84 });
    expect(r.lines.some((l) => l.includes('food stock: 4 -> 84 food points'))).toBe(true);
  });

  it('nothing to refill from (no food at home, night, nothing to hunt): says why once and waits STOCK_RETRY_MS; the job goes on', () => {
    const r = stockRig({ points: 4, homeFood: new Map(), time: 15000 });
    const job = r.pm.add(new UserProc());
    r.advance(LONG_JOB_MS + 1000);
    r.pm.tick();
    expect(r.pm.active).toBe(job);
    expect(r.stock.stats.short).toBe(1);
    expect(r.lines.filter((l) => l.includes('nothing to refill from')).length).toBe(1);
    expect(r.stock.lastWhy).toMatch(/the chests at home hold no food.*no hunt at time of day 15000/);
    r.advance(5000);
    r.pm.tick();
    expect(r.stock.stats.short).toBe(1); // not again before the retry
  });

  it('"nothing to hunt near home" only for a home area the bot has seen: at work 50 blocks out it looks again, at home it waits STOCK_RETRY_MS', () => {
    const away = stockRig({ points: 4, homeFood: new Map(), home: { x: 52, y: 64, z: 2 } });
    away.pm.add(new UserProc());
    away.advance(LONG_JOB_MS + 1000);
    for (let i = 0; i < 5; i++) {
      away.advance(1000);
      away.pm.tick();
    }
    expect(away.stock.stats.short).toBe(0);
    expect(away.stock.lastWhy).toMatch(/home not seen yet for a hunt \(it is 50 blocks away/);
    const home = stockRig({ points: 4, homeFood: new Map() });
    home.pm.add(new UserProc());
    home.advance(LONG_JOB_MS + 1000);
    home.pm.tick();
    expect(home.stock.stats.short).toBe(0); // home's area has just come into view
    for (let i = 0; i < SEEN_SETTLE_MS / 1000; i++) {
      home.advance(1000);
      home.pm.tick();
    }
    expect(home.stock.stats.short).toBe(1);
    expect(home.stock.lastWhy).toMatch(/nothing to hunt within 48 of home/);
  });

  it('never with the food over the stock, never with foodStock 0, never under a flight or a follow', () => {
    const full = stockRig({ points: 60 });
    full.pm.add(new UserProc());
    full.advance(LONG_JOB_MS + 1000);
    full.pm.tick();
    expect(full.pm.active?.name).toBe('build-hold');
    const off = stockRig({ points: 4 });
    off.settings.set('foodStock', 0);
    off.pm.add(new UserProc());
    off.advance(LONG_JOB_MS + 1000);
    off.pm.tick();
    expect(off.pm.active?.name).toBe('build-hold');
    expect(NEVER_PAUSES).toContain('follow');
    const fly = stockRig({ points: 4 });
    fly.pm.add(new UserProc('follow'));
    fly.advance(LONG_JOB_MS + 1000);
    fly.pm.tick();
    expect(fly.pm.active?.name).toBe('follow');
  });

  it('far from home the chests are not walked to (nothing else: the stock waits)', () => {
    const r = stockRig({ points: 4, home: { x: 500, y: 64, z: 0 } });
    r.pm.add(new UserProc());
    r.advance(LONG_JOB_MS + 1000);
    r.pm.tick();
    expect(r.pm.active?.name).toBe('build-hold');
    expect(r.stock.lastWhy).toMatch(/home is farther than 64/);
  });

  it('a hunt that ends away from the furnace: back home, the raw food cooked there', async () => {
    const settings = new RuntimeSettings();
    const pm = new ProcessManager();
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const pos = { x: 30, y: 64, z: 0 };
    const walks: Vec3[] = [];
    const cooks: string[] = [];
    let clock = 100_000;
    const food = {
      processes: pm,
      settings,
      hunter: {
        peek: () => ({ kind: 'cow' }),
        hunt: () => {
          slots[5] = item('beef', 6);
          return Promise.resolve({ ok: true, reason: 'none_left', gained: 6, killed: 2, kinds: { cow: 2 }, fights: [] });
        },
        walkTo: (p: Vec3) => {
          walks.push(p);
          pos.x = p.x;
          return Promise.resolve({ ok: true });
        },
      } as unknown as FoodDeps['hunter'],
      cooker: {
        canCook: () => false, // the hunt's own cook finds no furnace near the bot
        furnaces: () => [],
        phase: 'idle',
        cook: () => {
          cooks.push(`at ${pos.x}`);
          slots[5] = item('cooked_beef', 6);
          return Promise.resolve({ ok: true, reason: 'done', cooked: { cooked_beef: 6 }, fuel: {}, ticks: 100 });
        },
      } as unknown as FoodDeps['cooker'],
      position: () => pos,
      view: loadedView(() => pos),
      inventory: { slots },
      isDay: () => true,
      cancel: () => undefined,
      now: () => clock,
      timeOfDay: () => 2000,
      home: () => ({ x: 0, y: 64, z: 0 }),
    } satisfies FoodDeps;
    let points = 4;
    const stock = pm.add(new FoodStockProcess({ food, points: () => points + (slots[5]?.name === 'cooked_beef' ? 48 : 0), homeFood: () => new Map(), fromHome: () => Promise.resolve({ got: 0 }), bodyBusy: () => undefined, now: () => clock }));
    pm.add(new UserProc());
    (stock as unknown as { jobSince: number }).jobSince = 0;
    clock += 2000;
    pm.tick();
    expect(pm.active).toBe(stock);
    await flush(30);
    expect(walks).toEqual([{ x: 0, y: 64, z: 0 }]);
    expect(cooks).toEqual(['at 0']);
    expect(stock.last?.steps.join('; ')).toMatch(/hunted 6 items \(none_left\); cooked at home 6 cooked_beef/);
    points = 0;
  });

  it('the job ends during the refill: the refill ends with it', () => {
    const r = stockRig({ points: 4 });
    const job = r.pm.add(new UserProc());
    r.advance(LONG_JOB_MS + 1000);
    r.pm.tick();
    expect(r.pm.active).toBe(r.stock);
    r.pm.stop(job);
    r.pm.tick();
    expect(r.stock.running).toBe(false);
    expect(r.pm.active).toBeUndefined();
  });
});

describe('Track K8 (`healHome`): after a flee, home to heal', () => {
  function healRig(o: { health?: number; me?: Vec3; home?: Vec3; shelter?: Vec3; blocked?: string } = {}) {
    let now = 0;
    const view: HealView = { me: o.me ?? { x: 100.5, y: 64, z: 0.5 }, health: o.health ?? 4, mark: 14, shelter: o.shelter, home: o.home ?? { x: 0, y: 64, z: 0 } };
    const gotos: Vec3[] = [];
    const pending: ((r: { ok: boolean; reason?: string }) => void)[] = [];
    let blocked = o.blocked;
    let fleeing = false;
    const pm = new ProcessManager();
    const host: HealHost = {
      on: () => true,
      view: () => view,
      blocked: () => blocked,
      fleeing: () => fleeing,
      userIds: () => pm.userProcesses(),
      goto: (p) => {
        gotos.push(p);
        return new Promise((r) => pending.push(r));
      },
      cancel: () => undefined,
      now: () => now,
    };
    const heal = pm.add(new HealHomeProcess(host));
    return {
      pm,
      heal,
      view,
      gotos,
      arrive: () => {
        view.me = { x: view.home!.x + 0.5, y: view.home!.y, z: view.home!.z + 0.5 };
        pending.shift()?.({ ok: true });
      },
      advance: (ms: number) => {
        now += ms;
      },
      setBlocked: (b: string | undefined) => {
        blocked = b;
      },
      setFleeing: (f: boolean) => {
        fleeing = f;
      },
    };
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the place: the nearer of the shelter and home within HEAL_FAR', () => {
    expect(healDest({ me: { x: 0, y: 64, z: 0 }, home: { x: 100, y: 64, z: 0 }, shelter: { x: 30, y: 64, z: 0 } })?.kind).toBe('shelter');
    expect(healDest({ me: { x: 0, y: 64, z: 0 }, home: { x: 100, y: 64, z: 0 }, shelter: undefined })?.kind).toBe('home');
    expect(healDest({ me: { x: 0, y: 64, z: 0 }, home: { x: HEAL_FAR + 50, y: 64, z: 0 }, shelter: undefined })).toBeUndefined();
    expect(atDest({ x: 0.5, y: 64, z: 1.5 }, { x: 0, y: 64, z: 0 })).toBe(true);
  });

  it('a job paused under it: the body walks home, holds there until the health is over the mark, and the job goes on', async () => {
    const r = healRig();
    const job = r.pm.add(new UserProc());
    r.pm.tick();
    expect(r.pm.active).toBe(job);
    r.heal.arm();
    r.pm.tick();
    expect(r.pm.active).toBe(r.heal);
    expect(r.gotos).toEqual([{ x: 0, y: 64, z: 0 }]);
    r.arrive();
    await flush();
    r.pm.tick();
    expect(r.heal.stats.reached).toBe(1);
    r.pm.tick();
    expect(r.pm.active).toBe(r.heal); // holds at home, health 4 < 14
    r.view.health = 15;
    r.pm.tick();
    expect(r.pm.active).toBe(job);
    expect(r.heal.armed).toBeUndefined();
    expect(r.heal.stats.healed).toBe(1);
  });

  it('a hostile on the way: stands where it is (no walk) until the way is clear', () => {
    const r = healRig({ blocked: 'a hostile within 24' });
    r.heal.arm();
    r.pm.tick();
    expect(r.pm.active).toBe(r.heal);
    expect(r.gotos).toEqual([]);
    r.setBlocked(undefined);
    r.pm.tick();
    expect(r.gotos.length).toBe(1);
  });

  it('a command after the flee, or a follow, disarms it; the flee itself goes first; health over the mark: nothing', () => {
    const r = healRig();
    r.heal.arm();
    r.setFleeing(true);
    r.pm.tick();
    expect(r.pm.active).toBeUndefined();
    r.setFleeing(false);
    r.pm.add(new UserProc('goto'));
    r.pm.tick();
    expect(r.heal.armed).toBeUndefined();
    expect(r.pm.active?.name).toBe('goto');
    const f = healRig();
    f.pm.add(new UserProc('follow'));
    f.heal.arm();
    f.pm.tick();
    expect(f.pm.active?.name).toBe('follow');
    const ok = healRig({ health: 18 });
    ok.heal.arm();
    ok.pm.tick();
    expect(ok.pm.active).toBeUndefined();
  });

  it('holds at most HEAL_HOLD_MS at home', () => {
    const r = healRig({ me: { x: 0.5, y: 64, z: 0.5 } });
    r.heal.arm();
    r.pm.tick();
    expect(r.pm.active).toBe(r.heal);
    r.pm.tick();
    r.advance(HEAL_HOLD_MS + 1000);
    r.pm.tick();
    expect(r.pm.active).toBeUndefined();
    expect(r.heal.stats.timedOut).toBe(1);
  });
});

describe('Track K8: the elytra flee keeps near home', () => {
  const ok = (): boolean => true;
  const dHome = (p: { x: number; z: number }): number => Math.hypot(p.x + 0.5, p.z + 0.5);

  it('out from home, a bearing that lands nearer home is taken (the old rule took the first, straight away)', () => {
    const from = { x: 100, z: 0 };
    const away = 0; // +z
    const t = fleeToward(from, away, { x: 0, z: 0 }, ok)!;
    expect(t.yaw).not.toBe(fleeBearings(away)[0]);
    expect(dHome(t)).toBeLessThan(100);
    expect(t.why).toMatch(/nearer home/);
  });

  // the yaw that points from `p` to home (x = -sin(yaw), z = cos(yaw))
  const toHome = (p: { x: number; z: number }): number => (Math.atan2(p.x, -p.z) * 180) / Math.PI;

  it('the hostiles behind: each landing of a chain nearer home than the last until home is near', () => {
    let at = { x: 300, z: 40 };
    for (let i = 0; i < 4; i++) {
      if (dHome(at) <= FLEE_FLY.homeMin) break;
      const t = fleeToward(at, toHome(at) + 40, { x: 0, z: 0 }, ok)!; // away from hostiles roughly on the far side
      expect(dHome(t)).toBeLessThan(dHome(at));
      at = { x: t.x, z: t.z };
    }
  });

  it('the worst case, the hostiles always between the bot and home: 8 flees stay within about FLEE_LEASH + 40 of home (straight away: 8 x 96)', () => {
    let at = { x: 0, z: 0 };
    let most = 0;
    for (let i = 0; i < 8; i++) {
      const away = dHome(at) < 1 ? 45 * i : toHome(at) + 180;
      const t = fleeToward(at, away, { x: 0, z: 0 }, ok)!;
      most = Math.max(most, dHome(t));
      at = { x: t.x, z: t.z };
    }
    expect(most).toBeLessThanOrEqual(FLEE_LEASH + 40);
  });

  it('far out with the hostiles on the home side: shorter, to stay within the leash; else the landing nearest home; no home: the old rule', () => {
    const t = fleeToward({ x: 150, z: 0 }, -90, { x: 0, z: 0 }, ok)!; // away = +x
    expect(dHome(t)).toBeLessThanOrEqual(FLEE_LEASH);
    expect(t.far).toBeLessThan(FLEE_FLY.far);
    expect(t.far).toBeGreaterThanOrEqual(FLEE_SHORT);
    const far = fleeToward({ x: 300, z: 0 }, -90, { x: 0, z: 0 }, ok)!;
    expect(far.why).toMatch(/nearest home/);
    expect(fleeToward({ x: 0, z: 0 }, 0, undefined, ok)).toBeUndefined();
    // water under a landing: that bearing is not taken
    const dry = fleeToward({ x: 100, z: 0 }, 0, { x: 0, z: 0 }, (x) => x > 60)!;
    expect(dry.x).toBeGreaterThan(60);
  });
});

describe('Track K8: the flight on foot keeps near home (the runAway tether)', () => {
  it('a tethered runAway ends only within the tether, and its heuristic leads back inside', () => {
    const threat = { x: 0.5, y: 0, z: 0.5 };
    const free = goalTest({ type: 'runAway', from: threat, r: 20 });
    const held = goalTest({ type: 'runAway', from: threat, r: 20, tether: { x: -10, z: 0, r: 64 } });
    expect(free.done(100, 0, 0, 0)).toBe(true);
    expect(held.done(100, 0, 0, 0)).toBe(false); // 110 from home
    expect(held.done(30, 0, 0, 0)).toBe(true); // 30 from the threat, 40 from home
    expect(held.h(100, 0, 0)).toBeGreaterThan(held.h(40, 0, 0));
    expect(FLEE_TETHER).toBe(64);
  });
});

describe('Track K8: phantoms, the nights without sleep', () => {
  const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts the nights that end without sleep and warns once a night from PHANTOM_WARN_NIGHTS on when no bed is where the rule looks', () => {
    const clock = { time: 6000 as number | undefined, known: true };
    const pos = { x: 0.5, y: -60, z: 0.5 };
    const mover = new FakeMover();
    const ref: { np?: NightProcess } = {};
    const night = new NightSafety({ clock, mover, position: () => pos, canMove: (): boolean => ref.np?.hasControl ?? false });
    const np = new NightProcess(night, { mover, position: () => pos });
    ref.np = np;
    const { log, lines } = captureLog();
    const fns = new Set<(e: SleepEvent) => void>();
    np.attachBed({
      sleeper: { sleeping: false, sleep: (): Promise<SleepResult> => Promise.resolve({ ok: false, reason: 'x' }), onEvent: (fn: (e: SleepEvent) => void) => (fns.add(fn), () => fns.delete(fn)), cancel: () => undefined } as unknown as SleepController,
      world: { blockAt: () => AIR },
      mover,
      position: () => pos,
      centres: () => [{ x: 0, y: -60, z: 0 }],
      waypoint: () => undefined,
      log,
    });
    const nightAndDay = (): void => {
      clock.time = 18000;
      vi.advanceTimersByTime(6000); // the bed cache
      np.wants();
      np.wants();
      clock.time = 1000;
      np.wants();
    };
    for (let i = 0; i < PHANTOM_WARN_NIGHTS; i++) nightAndDay();
    expect(np.nightsAwake).toBe(PHANTOM_WARN_NIGHTS);
    expect(lines.filter((l) => l.includes('nights without sleep')).length).toBe(0);
    nightAndDay();
    expect(lines.filter((l) => l.includes('nights without sleep'))).toEqual([`night: ${PHANTOM_WARN_NIGHTS} nights without sleep that I saw (phantoms come once the server counts 3, and it counts nights before my start too): no bed within 8 of the shelter or home and no bed waypoint (put a bed by home, or give me one: !bed sets it down)`]); // Track RF7 (W14): the waypoint read
    expect(np.sleepStatus().nightsAwake).toBe(PHANTOM_WARN_NIGHTS + 1);
  });

  it('the doInsomnia game rule false: no phantoms come, no warning; true or not said: the warning as before', () => {
    // the Realm (2026-12-03): `night: N nights without sleep (phantoms come after 3)` in a world with doinsomnia false
    for (const insomnia of [false, true, undefined]) {
      const clock = { time: 6000 as number | undefined, known: true };
      const pos = { x: 0.5, y: -60, z: 0.5 };
      const mover = new FakeMover();
      const ref: { np?: NightProcess } = {};
      const night = new NightSafety({ clock, mover, position: () => pos, canMove: (): boolean => ref.np?.hasControl ?? false });
      const np = new NightProcess(night, { mover, position: () => pos });
      ref.np = np;
      const { log, lines } = captureLog();
      np.attachBed({
        sleeper: { sleeping: false, sleep: (): Promise<SleepResult> => Promise.resolve({ ok: false, reason: 'x' }), onEvent: () => () => undefined, cancel: () => undefined } as unknown as SleepController,
        world: { blockAt: () => AIR },
        mover,
        position: () => pos,
        centres: () => [{ x: 0, y: -60, z: 0 }],
        waypoint: () => undefined,
        insomnia: () => insomnia,
        log,
      });
      for (let i = 0; i < PHANTOM_WARN_NIGHTS + 2; i++) {
        clock.time = 18000;
        vi.advanceTimersByTime(6000);
        np.wants();
        clock.time = 1000;
        np.wants();
      }
      expect(np.nightsAwake, String(insomnia)).toBe(PHANTOM_WARN_NIGHTS + 2); // still counted (`!sleep status`)
      expect(lines.filter((l) => l.includes('nights without sleep')).length, String(insomnia)).toBe(insomnia === false ? 0 : 2);
    }
  });
});
