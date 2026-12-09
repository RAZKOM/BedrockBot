// Track FR7 (the Realm check, round 11), outside the flight: the mend watcher gives the body to a trip that takes it (W2:
// a hold's walk to orbs ran on through a `!fly` takeoff) and a health drop no mob is guessed for names what the body was
// doing (W11: `pve: took 0.5 damage` at a takeoff and nothing more). On fakes.
import { describe, expect, it } from 'vitest';
import { bodyHitNote, MobTracker } from '../../src/skills/combat/hostiles.ts';
import type { GearInventory } from '../../src/skills/survival/mend.ts';
import { ENCH_MENDING, maxDurability } from '../../src/skills/survival/tools.ts';
import { MendHand, type MendHandDeps } from '../../src/tasks/mend-hand.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeSource } from './skills/pve-fakes.ts';

const tool = (name: string, left: number): ItemStack => ({ name, count: 1, damage: maxDurability(name)! - left, enchants: [{ id: ENCH_MENDING, lvl: 1 }] }) as ItemStack;
const orb = (id: number, x: number): EntityInfo => ({ runtimeId: BigInt(id), type: 'minecraft:xp_orb', pos: { x, y: 0, z: 0 } }) as EntityInfo;

/** A watcher's hand over a fake inventory: orbs lie 5 off and never come; `taken(tick)`: who took the body at that tick. */
function handRig(taken?: (tick: number) => string | undefined) {
  const inv: GearInventory & { slots: (ItemStack | null)[]; selected: number } = { slots: Array.from({ length: 36 }, (_, i) => (i === 1 ? tool('elytra', 100) : null)), selected: 0, window: () => undefined };
  const ents = new Map<bigint, EntityInfo>();
  for (let i = 0; i < 3; i++) ents.set(BigInt(i), orb(i, 5));
  const log: string[] = [];
  const walks: Vec3[] = [];
  let ticks = 0;
  const d: MendHandDeps = {
    inventory: inv,
    select: (s) => {
      inv.selected = s;
    },
    swap: () => Promise.resolve({ ok: true }),
    entities: () => ents,
    position: () => ({ x: 0, y: 0, z: 0 }),
    walkTo: (p) => {
      walks.push(p);
      return Promise.resolve(true);
    },
    threat: () => undefined,
    handFree: () => true,
    ...(taken ? { taken: () => taken(ticks) } : {}),
    settings: () => ({ on: true, toolWearLimit: 10, mendAt: 10 }),
    waitTicks: (n) => {
      ticks += n;
      return Promise.resolve();
    },
    log: { info: (m: string) => log.push(m), warn: (m: string) => log.push(m), error: (m: string) => log.push(m), debug: () => undefined },
  };
  return { hand: new MendHand(d), walks, log, ticks: () => ticks };
}

describe('W2: a trip that takes the body ends the watcher\'s hold before its walk to the orbs (tasks/mend-hand.ts)', () => {
  it('`!fly` 3 ticks into a hold: the hold ends then, no walk to the orbs (base: the hold ran on, walked to the orbs at tick 20)', async () => {
    const r = handRig((t) => (t >= 3 ? 'a trip took the body (flying to 900 80 -420)' : undefined));
    const res = await r.hand.catchOrbs('orbs');
    expect(r.walks).toEqual([]);
    expect(r.ticks()).toBeLessThan(10);
    expect(res.why).toBe('taken');
    expect(r.log.some((l) => l.includes('ended: the hand was taken: a trip took the body (flying to 900 80 -420)'))).toBe(true);
  });

  it('nobody takes it: the hold walks to the orbs as before', async () => {
    const r = handRig(() => undefined);
    await r.hand.catchOrbs('orbs');
    expect(r.walks).toHaveLength(1);
  });
});

describe('W11: a drop no mob is guessed for names what the body was doing (skills/combat/hostiles.ts)', () => {
  it('bodyHitNote: lava, a fall, a glide, else said as not seen', () => {
    expect(bodyHitNote({ inLava: true, gliding: true })).toBe('in lava');
    expect(bodyHitNote({ fall: 4.24 })).toBe('a fall of 4.2 blocks');
    expect(bodyHitNote({ gliding: true })).toBe('gliding: flying into a block');
    expect(bodyHitNote({})).toBe('no mob in reach, the cause not seen');
  });

  it('the tracker passes the note to its listeners when it guesses no mob, and none when it does (base: no note)', () => {
    const src = new FakeSource();
    const ents = new Map<bigint, EntityInfo>();
    let gliding = true;
    const mobs = new MobTracker(src, { entities: () => ents, selfRuntimeId: () => 1n, selfPos: () => ({ x: 0, y: 64, z: 0 }), bodyCause: () => bodyHitNote({ gliding }) });
    const notes: (string | undefined)[] = [];
    mobs.onHit((_g, _d, _c, note) => notes.push(note));
    src.emit('start_game', { entity_id: -42n });
    src.emit('set_health', { health: 20 });
    src.emit('set_health', { health: 19.5 }); // the Realm's takeoff, 21:53:23
    expect(notes).toEqual(['gliding: flying into a block']);
    gliding = false;
    ents.set(7n, { runtimeId: 7n, type: 'minecraft:zombie', pos: { x: 1, y: 64, z: 0 } } as EntityInfo);
    src.emit('set_health', { health: 18 });
    expect(notes).toEqual(['gliding: flying into a block', undefined]);
  });
});
