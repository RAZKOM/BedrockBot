// Track BK2 (decision 0172 addendum, docs/dev/pve.md "The bow"): the bow's faults from Realm check 20, with `mobBow` and
// the bow kit from home live. F1: the unload threw 72 arrows away as junk (the only bow carried was spent). F2: the kit's
// first take was a Power II bow with 15 of 384 uses over about 49 plain ones with 200 to 380, and a worn enchanted bow is
// never swapped for a plain one. F3: the field junk rule kept that worn bow and threw a 356-use plain one away. F4: the
// kit ran only within 8 of the home point (the bot rests by the chests 10 to 13 off). F5: the mend watcher took the hand
// from the bow 3 times in 0.3 s (`no bow to hold (the hand was taken 3 times)`), and said `no walk to the orbs ...` every
// 13.5 s for 2.5 minutes. F8: 8 of 11 phantom episodes ended `it dives into reach before the release` 0.25 to 0.8 s in.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GetController, type GetStock } from '../../src/chat/commands-get.ts';
import type { ChatLine } from '../../src/chat/text.ts';
import { bowGearSlots, bowScore, bowTarget, DIVE_SPEED, ENCH_INFINITY, ENCH_POWER, phantomShot, type BowView } from '../../src/skills/combat/bow.ts';
import type { UnloadReport } from '../../src/skills/home/logistics.ts';
import { planUnload, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import { bowJoins, junkCandidate, junkOf, junkPickup, type JunkItem } from '../../src/skills/inventory/junk.ts';
import { BowKit, bowPick, bowWorn, stockBows, type BowKitDeps } from '../../src/skills/supply/bow.ts';
import { ENCH_MENDING, maxDurability } from '../../src/skills/survival/tools.ts';
import { MendHand, type MendHandDeps } from '../../src/tasks/mend-hand.ts';
import { BaseProcess, PRIORITY, ProcessManager, type Process } from '../../src/tasks/process/manager.ts';
import { HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';
import { PveController } from '../../src/tasks/pve.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeLoop, FakeMover, FakeSource } from './skills/pve-fakes.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

const bow = (damage = 0, ench: { id: number; lvl: number }[] = []): ItemStack => ({ name: 'bow', count: 1, networkId: 1, metadata: 0, damage, ...(ench.length ? { enchants: ench } : {}) });
const arrows = (n: number): ItemStack => ({ name: 'arrow', count: n, networkId: 2, metadata: 0 });
const POW2 = [{ id: ENCH_POWER, lvl: 2 }];
const INF = [{ id: ENCH_INFINITY, lvl: 1 }];
/** RC20's bows: the Power II one the kit took (15 of 384 uses left), the plain one the field junk threw away (356). */
const WORN_POWER = (): ItemStack => bow(384 - 15, POW2);
const PLAIN_356 = (): ItemStack => bow(384 - 356);

function pveRig() {
  const src = new FakeSource();
  const loop = new FakeLoop();
  const inv = new Inventory(() => null, () => 1n);
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  const pve = new PveController({ source: src, world: { entities: new Map(), inventory: inv, self: { runtimeId: 1n, health: 20 } }, loop, skills: mover, home: () => undefined, shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health: 20 });
  pve.settings.set('mobReflex', false);
  loop.pos = { x: 0.5, y: -60, z: 0.5 };
  return { inv, pve };
}

describe('F1: no arrow is junk while mobBow is on (RC20: the unload threw 72 away, the only bow carried spent)', () => {
  const spent: UnloadSlot[] = [
    { slot: 0, name: 'netherite_sword', count: 1 },
    { slot: 8, name: 'bow', count: 1, damage: 384 }, // 1 use left: its next shot breaks it
    { slot: 20, name: 'arrow', count: 64 },
    { slot: 21, name: 'arrow', count: 8 },
    { slot: 22, name: 'rotten_flesh', count: 2 },
  ];
  const chest = { key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 20, contents: { bow: 49, arrow: 900 }, room: {}, boxes: { empty: 0, full: 0 } };

  it('a spent bow is no gear: the unload throws no arrow and stores them like loot (before: `threw away ... 72 arrow (junk)`)', () => {
    expect(bowScore(bow(384))).toBe(0);
    expect(bowGearSlots(spent.map((s) => ({ ...s, networkId: 1, metadata: 0 }) as ItemStack)).size).toBe(0);
    const p = planUnload(spent, [chest], { bowGear: true, keepGear: bowGearSlots(spent.map((s) => ({ ...s, networkId: 1, metadata: 0 }) as ItemStack)) });
    expect(p.junk.filter((j) => j.name === 'arrow')).toEqual([]);
    expect(p.junk.map((j) => j.name)).toContain('rotten_flesh');
    expect(p.moves.filter((m) => m.name === 'arrow').reduce((a, m) => a + m.count, 0)).toBe(72);
    // mobBow off: as before (no bow kept by the rule: every arrow is junk)
    expect(planUnload(spent, [chest], {}).junk.filter((j) => j.name === 'arrow').reduce((a, j) => a + j.count, 0)).toBe(72);
  });

  it('nor beyond ARROW_KEEP with a bow carried, nor named on the junk list: the bow keeps a stack, the rest goes to the chests', () => {
    const items: JunkItem[] = [{ slot: 0, name: 'bow', count: 1 }, { slot: 5, name: 'arrow', count: 64 }, { slot: 6, name: 'arrow', count: 36 }];
    expect(junkOf(items, { stored: { arrow: 1064 }, bowGear: true }).filter((p) => p.name === 'arrow')).toEqual([]); // before: 36 surplus
    expect(junkOf(items, { junk: ['arrow', 'rotten_flesh'], bowGear: true }).filter((p) => p.name === 'arrow')).toEqual([]);
    expect(junkCandidate('arrow', { bowGear: true })).toBe(false); // `!unload junk` leaves the chests' arrows
    expect(junkCandidate('arrow', {})).toBe(true);
    // the bow's gear keeps arrow stacks while fewer than 64 are kept, the biggest first (before: every stack)
    const slots = [bow(0), arrows(64), arrows(10), null, arrows(64)];
    expect([...bowGearSlots(slots)].sort()).toEqual([0, 1]);
    expect([...bowGearSlots([bow(0), arrows(40), arrows(30), arrows(5)])].sort()).toEqual([0, 1, 2]);
  });

  it('the collect after a fight tops the arrows up to 64 with the only bow spent (before: left on the ground, 900 at home)', () => {
    const r = pveRig();
    r.inv.setItem(0, 8, bow(384));
    r.inv.setItem(0, 21, arrows(8));
    r.pve.junkHave = () => ({ stored: { bow: 49, arrow: 900 }, boxed: {} });
    r.pve.settings.set('mobBow', true);
    expect(r.pve.pickupFilter().filter(arrows(6))).toBe(true);
    r.inv.setItem(0, 21, arrows(64));
    expect(r.pve.pickupFilter().filter(arrows(6))).toBe(false); // 64 carried: left where it lies (not junk)
    expect(junkPickup(arrows(6), [{ slot: 21, name: 'arrow', count: 8 }], { bowGear: true })).toBe(false);
    r.pve.dispose();
  });
});

describe('F2: the kit and `!get bow` take a bow that is not worn', () => {
  it('every bow that is not worn ranks above every worn one (before: Power II at 15 uses over a fresh plain bow)', () => {
    expect(bowWorn(WORN_POWER())).toBe(true);
    expect(bowScore(PLAIN_356())).toBeGreaterThan(bowScore(WORN_POWER()));
    expect(bowScore(bow(384 - 39))).toBeGreaterThan(bowScore(bow(370, INF))); // 39 uses, plain, over a worn Infinity
    // between bows that are not worn, or both worn: Infinity, then Power, then the uses, as before
    expect(bowScore(bow(300, INF))).toBeGreaterThan(bowScore(bow(0, POW2)));
    expect(bowScore(bow(100, POW2))).toBeGreaterThan(bowScore(bow(0)));
    expect(bowScore(bow(370, INF))).toBeGreaterThan(bowScore(WORN_POWER()));
    expect(bowPick(0).rank(PLAIN_356())).toBeGreaterThan(bowPick(0).rank(WORN_POWER()));
  });

  /** The Supply's home route over chests in the order it opens them: per chest the pick's best, a chest with none skipped. */
  function chests(carried: (ItemStack | null)[], byChest: ItemStack[][]) {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, (_, i) => carried[i] ?? null);
    const logs: string[] = [];
    const parked: ItemStack[] = [];
    const count = (n: string): number => slots.reduce((a, s) => a + (s?.name === n ? s.count : 0), 0);
    const d: BowKitDeps = {
      slots: () => slots,
      home: () => ({ bows: byChest.flat().filter((s) => s.name === 'bow').length, arrows: byChest.flat().reduce((a, s) => a + (s.name === 'arrow' ? s.count : 0), 0) }),
      ensure: (name, n, o) => {
        for (const c of byChest) {
          const cands = c.filter((s) => s.name === name && (o.pick.accept?.(s) ?? true)).sort((a, b) => (o.pick.rank?.(b) ?? 0) - (o.pick.rank?.(a) ?? 0));
          for (const s of cands) {
            if (count(name) >= n) break;
            const take = Math.min(n - count(name), s.count);
            slots[slots.findIndex((x) => x === null)] = { ...s, count: take };
            s.count -= take;
            if (s.count === 0) c.splice(c.indexOf(s), 1);
          }
          if (count(name) >= n) break;
        }
        return Promise.resolve({ loose: count(name), ...(count(name) < n ? { reason: 'the chests at home gave none' } : {}) });
      },
      join: () => Promise.resolve([]),
      park: (_c, ss) => {
        for (const i of ss) {
          parked.push(slots[i]!);
          slots[i] = null;
        }
        return Promise.resolve({ moved: [{ name: 'bow', count: 1, to: 'chest 1 2 3' }] });
      },
      log: { debug: () => undefined, info: (m: string) => logs.push(m), warn: () => undefined, error: () => undefined },
    };
    return { d, slots, logs, parked };
  }

  it('none carried: a bow that is not worn from any chest first, though the nearest holds only the worn Power II (RC20)', async () => {
    const w = chests([null, arrows(64)], [[WORN_POWER()], [bow(184), bow(4), bow(100)]]);
    const r = await new BowKit().pass(w.d, () => false);
    expect(r?.took).toBe(true);
    expect(w.slots.filter((s) => s?.name === 'bow').map((s) => [s!.damage, s!.enchants ?? null])).toEqual([[4, null]]);
    expect(w.logs).toEqual(['bow kit: took a bow (380/384 uses)']);
    // only worn bows at home: one of them, as before (the best of the first chest that holds one)
    const worn = chests([null, arrows(64)], [[WORN_POWER()], [bow(370)]]);
    await new BowKit().pass(worn.d, () => false);
    expect(worn.slots.filter((s) => s?.name === 'bow').map((s) => s!.enchants ?? null)).toEqual([POW2]);
  });

  it('a worn enchanted bow carried is swapped for one that is not worn, ranked lower on enchantments, and parked (before: kept)', async () => {
    const w = chests([WORN_POWER(), arrows(64)], [[PLAIN_356()]]);
    const r = await new BowKit().pass(w.d, () => false);
    expect(r?.took).toBe(true);
    expect(w.slots.filter((s) => s?.name === 'bow').map((s) => s!.damage)).toEqual([28]);
    expect(w.parked).toEqual([expect.objectContaining({ damage: 369, enchants: POW2 })]);
    expect(w.logs).toEqual(['bow kit: took a bow (356/384 uses); the worn one (Power II, 15/384 uses) into chest 1 2 3']);
    // a worn Infinity bow too, for a fresh plain one (it is parked for an anvil)
    const inf = chests([bow(370, INF), arrows(64)], [[bow(0)]]);
    await new BowKit().pass(inf.d, () => false);
    expect(inf.parked).toEqual([expect.objectContaining({ damage: 370, enchants: INF })]);
  });

  it('`!get bow`: one that is not worn from the home chests first, then the carried boxes and the chests (before: a box first, any bow)', async () => {
    const calls: string[] = [];
    let loose = 0;
    const ensure = (o: { boxes: boolean; pick: ReturnType<typeof bowPick> }) => {
      calls.push(`${o.boxes ? 'boxes+home' : 'home'} ${o.pick.accept(WORN_POWER()) ? 'any' : 'fresh'}`);
      if (!o.boxes) loose = 1;
      return Promise.resolve({ loose });
    };
    await stockBows(ensure, 51, () => false);
    expect(calls).toEqual(['home fresh', 'boxes+home any']); // (the second asks for nothing more: one is loose)
    calls.length = 0;
    loose = 0;
    await stockBows(ensure, 0, () => false); // none at home: the boxes, as before
    expect(calls).toEqual(['boxes+home any']);
    // the reply names the home chests first
    const c = new GetController({ dispatch: () => undefined, processes: { userProcesses: () => [], find: () => [], stop: () => true } });
    const p = { name: 'get', kind: 'user', priority: 40, done: false } as unknown as Process;
    const stock: GetStock = { have: () => ({ loose: 0, boxes: 1, home: 51 }), take: () => ({ process: p, done: new Promise(() => undefined) }) };
    c.stock = stock;
    const replies: string[] = [];
    const line: ChatLine = { type: 'whisper', source: 'Server', message: '!get bow', body: '!get bow', xuid: '', truth: false };
    c.run(line, ['bow', '1'], (m) => replies.push(m));
    expect(replies).toEqual(['getting 1 bow: from the chests at home (51 there), then a carried box']);
  });
});

describe('F3: the field junk keeps the best bow that is not worn (RC20: kept the worn Power II, threw the 356-use plain one)', () => {
  it('the bow kept is the plain one that is not worn; only the skeleton\'s bow is junk', () => {
    const inv: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    inv[3] = WORN_POWER();
    inv[19] = PLAIN_356();
    inv[20] = bow(200); // the skeleton's
    inv[21] = arrows(40);
    const keep = bowGearSlots(inv);
    expect([...keep].sort((a, b) => a - b)).toEqual([19, 21]);
    const items: JunkItem[] = inv.flatMap((s, i) => (s ? [{ slot: i, name: s.name, count: s.count, damage: s.damage, enchants: s.enchants }] : []));
    const picks = junkOf(items, { keep, bowGear: true, stored: { bow: 49, arrow: 900 } });
    expect(picks.map((p) => p.slot)).toEqual([20]); // the worn Power II is enchanted: never junk, stored at home
    // (Track RF22: no join: the 356 and the skeleton's 184 would lose 175 uses past a new bow; the 184 is under half a new
    // bow's uses, so no join stock either: junk)
    expect(bowJoins(items, [20])).toEqual([]);
  });
});

describe('F4: the kit runs where the chests at home are in reach (RC20: 2 or 3 `!home go` a pass)', () => {
  function chore(o: { atHome: boolean; reach?: boolean; stacks?: number }) {
    const calls: string[] = [];
    let release: (() => void) | undefined;
    const unloadRep = (): UnloadReport => ({ ok: true, moved: [{ name: 'coal', count: 64, to: 'chest 1 2 3' }], kept: [], left: [], boxes: 0, emptied: 0, chests: 1, requests: 1, shared: 1, ms: 1 });
    const runner: HomeRunner = {
      unload: () => {
        calls.push('unload');
        return new Promise((r) => (release = () => r(unloadRep())));
      },
      scan: () => {
        calls.push('scan');
        return new Promise(() => undefined);
      },
      bowKit: () => {
        calls.push('bow');
        return new Promise((r) => (release = () => r({ took: true, line: 'bow kit: took a bow' })));
      },
      cancel: () => undefined,
    };
    let t = 0;
    const state = { atHome: o.atHome, reach: o.reach };
    // (Track RF23: BK2's reach of the chests is the home area every job of the chore starts in: `atHome`)
    const c = new HomeChore({
      runner,
      atHome: () => state.atHome || state.reach === true,
      homeSeen: () => ({ seen: true }),
      idle: () => true,
      autoUnload: () => true,
      load: () => ({ stacks: o.stacks ?? 0, fullBoxes: 0 }),
      known: () => 3,
      bowKitDue: () => true,
      now: () => t,
    });
    c.sessionScan = false;
    const pm = new ProcessManager();
    pm.add(c);
    return { c, pm, calls, state, release: () => release?.(), advance: (ms: number) => (t += ms) };
  }

  it('20 off home with the chests in reach: the bow job (its take walks to the chests); Track RF23: the unload due there first, as at home', () => {
    const h = chore({ atHome: false, reach: true });
    h.advance(2000);
    h.pm.tick();
    expect(h.calls).toEqual(['bow']);
    expect(h.c.status().line).toBe("home chore: taking the bow's kit from the chests");
    // (Track RF23: one home area for every job: before, no unload there)
    const due = chore({ atHome: false, reach: true, stacks: 20 });
    due.advance(2000);
    due.pm.tick();
    expect(due.calls).toEqual(['unload']);
    // out of reach (or not wired): nothing
    const far = chore({ atHome: false, reach: false });
    far.advance(2000);
    far.pm.tick();
    expect(far.calls).toEqual([]);
    const old = chore({ atHome: false });
    old.advance(2000);
    old.pm.tick();
    expect(old.calls).toEqual([]);
    // at home: the unload due first, as before
    const home = chore({ atHome: true, reach: true, stacks: 20 });
    home.advance(2000);
    home.pm.tick();
    expect(home.calls).toEqual(['unload']);
  });

  /** guard's fight: takes the body while `on`. */
  class Fight extends BaseProcess {
    readonly kind = 'auto' as const;
    readonly priority = PRIORITY.guard;
    readonly name = 'guard';
    on = true;
    protected override persistent = true;
    override wants(): boolean {
      return this.on;
    }
    protected run(): void {}
    protected halt(): void {}
    status() {
      return { line: 'guard' };
    }
  }

  it('a bow job cut away from home goes on when the body is free again, while the chests are in reach', () => {
    const h = chore({ atHome: false, reach: true });
    h.advance(2000);
    h.pm.tick();
    expect(h.calls).toEqual(['bow']);
    const fight = new Fight();
    h.pm.add(fight);
    h.pm.tick();
    fight.on = false;
    h.advance(100);
    h.pm.tick();
    expect(h.calls).toEqual(['bow', 'bow']); // (before: dropped, the bot not within 8 of home)
    // out of reach meanwhile: not taken up
    const g = chore({ atHome: false, reach: true });
    g.advance(2000);
    g.pm.tick();
    const f2 = new Fight();
    g.pm.add(f2);
    g.pm.tick();
    g.state.reach = false;
    f2.on = false;
    g.advance(2000);
    g.pm.tick();
    expect(g.calls).toEqual(['bow']);
  });
});

describe('F5: the mend watcher keeps off the bow\'s hand, and says a refused walk to the orbs once', () => {
  it('the bow\'s episode holds the body for the watcher (chat/commands-mend.ts bodyTaken: no hold starts, a hold ends)', () => {
    const r = pveRig();
    expect(r.pve.survivalHolds()).toBeUndefined();
    vi.spyOn(r.pve.bow, 'busy', 'get').mockReturnValue(true);
    expect(r.pve.survivalHolds()).toBe('the bow');
    r.pve.dispose();
  });

  const tool = (name: string, left: number): ItemStack => ({ name, count: 1, networkId: 1, metadata: 0, damage: maxDurability(name)! - left, enchants: [{ id: ENCH_MENDING, lvl: 1 }] });
  function handRig(throws: Vec3[]) {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[0] = { name: 'netherite_sword', count: 1, networkId: 1, metadata: 0 };
    slots[1] = tool('netherite_pickaxe', 1500);
    const inv = { slots, selected: 0, window: () => undefined };
    const ents = new Map<bigint, EntityInfo>();
    const info: string[] = [];
    const debug: string[] = [];
    const d: MendHandDeps = {
      inventory: inv,
      select: (s) => void (inv.selected = s),
      swap: () => Promise.resolve({ ok: true }),
      entities: () => ents,
      position: () => ({ x: 0, y: 0, z: 0 }),
      walkTo: () => Promise.resolve(true),
      throws: () => throws,
      threat: () => undefined,
      handFree: () => true,
      settings: () => ({ on: true, toolWearLimit: 10, mendAt: 10 }),
      waitTicks: () => Promise.resolve(),
      log: { info: (m: string) => info.push(m), warn: () => undefined, error: () => undefined, debug: (m: string) => debug.push(m) },
    };
    return { hand: new MendHand(d), ents, info, debug };
  }
  const orb = (id: number, x: number): EntityInfo => ({ runtimeId: BigInt(id), type: 'minecraft:xp_orb', pos: { x, y: 0, z: 0 } }) as EntityInfo;
  const LINE = 'mend: no walk to the orbs 5.0 blocks off: they lie by what I threw away (the walk would pick it back up)';

  it('the same orbs by a throw: the line once, later holds at debug (before: every hold, 13.5 s apart for 2.5 min)', async () => {
    const r = handRig([{ x: 5.5, y: 0, z: 1 }]);
    r.ents.set(1n, orb(1, 5));
    for (let i = 0; i < 3; i++) await r.hand.hold((await r.hand.prepare())!, 'orbs');
    expect(r.info.filter((l) => l === LINE)).toHaveLength(1);
    expect(r.debug.filter((l) => l.startsWith('mend: no walk to the orbs'))).toHaveLength(2);
    expect(r.hand.refusal).toBe(LINE.slice('mend: '.length)); // still the refusal `!mend` names
    // a new orb there: said again
    r.ents.delete(1n);
    r.ents.set(2n, orb(2, 5));
    await r.hand.hold((await r.hand.prepare())!, 'orbs');
    expect(r.info.filter((l) => l === LINE)).toHaveLength(2);
  });
});

describe('F8: a dive taken up only when the release can come before it (RC20: 8 of 11 ended `it dives into reach before the release`)', () => {
  const ME = { x: 0.5, y: 0, z: 0.5 };
  /** a phantom `out` blocks off and `up` over the bot, coming straight at its body at `speed` a tick */
  const dive = (out: number, up: number, speed: number) => {
    const e = { runtimeId: 20n, uniqueId: 20n, type: 'minecraft:phantom', pos: { x: 0.5, y: up, z: 0.5 + out }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: false, updatedAt: 0 } as EntityInfo;
    const to = { x: 0, y: 0.9 - (up + 0.25), z: -out };
    const d = Math.hypot(to.y, to.z);
    const v: Pick<BowView, 'me' | 'motion' | 'health' | 'arrows' | 'hurtWithin'> = { me: ME, motion: () => ({ x: 0, y: (to.y / d) * speed, z: (to.z / d) * speed }), health: () => 20, arrows: 64 };
    return { e, v, d };
  };

  it('a slow dive 12 off (the Realm\'s take-ups were 10.7 to 13.8 off): not taken up; from 15.3: taken up', () => {
    const near = dive(10.5, 6.3, 0.16);
    expect(near.d).toBeCloseTo(12, 0);
    expect(phantomShot(near.v, near.e)).toBeUndefined(); // before: 'dive' ((12 - 5) / 0.16 = 44 ticks over the slack's 33)
    const far = dive(13.5, 8, 0.16);
    expect(far.d).toBeCloseTo(15.3, 0);
    expect(phantomShot(far.v, far.e)).toBe('dive');
    // a slow dive is taken as at least DIVE_SPEED: from 5 + 24 x 0.4 = 14.6 off
    expect(DIVE_SPEED).toBe(0.4);
    const edge = dive(13.2, 7, 0.16);
    expect(edge.d).toBeGreaterThan(14.6);
    expect(phantomShot(edge.v, edge.e)).toBe('dive');
    const inside = dive(12.8, 7, 0.16);
    expect(inside.d).toBeLessThan(14.6);
    expect(phantomShot(inside.v, inside.e)).toBeUndefined();
    // under fire the release's own margin, as before: the dive at 12 off with 14 ticks drawn is still the bow's
    expect(phantomShot(near.v, near.e, 14)).toBe('dive');
    // the shooter's view: not picked
    const view: BowView = { entities: [near.e], self: 1n, threat: () => true, unreachable: () => false, ignored: () => false, vel: () => ({ x: 0, y: 0, z: 0 }), grid: { stand: () => NaN, cls: () => ({ boxes: [] }) as never }, range: 32, blade: true, ...near.v };
    expect(bowTarget(view)).toBeUndefined();
    expect(bowTarget({ ...view, entities: [far.e], ...far.v })?.phantom).toBe('dive');
  });
});
