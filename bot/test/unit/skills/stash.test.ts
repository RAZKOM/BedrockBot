/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// the stash step (skills/container/stash.ts) on fakes: chest, shulker box, drop
// junk, still full, interrupted, the free-cell choice, the slot-type switch, the stashChest setting.
import { describe, expect, it } from 'vitest';
import { parseSettingValue, RuntimeSettings, describeSetting } from '../../../src/config/settings.ts';
import { CONTAINER_BLOCKS } from '../../../src/skills/container/chest.ts';
import { boxSpots, carveSpots, depositable, lidOpen, isShulkerBox, MIN_FREE_SLOTS, parseChest, Stash, stepLine, withSlotType, type StashSkills, isStashJunk, junkDropCount, shulkerSlotsUsed } from '../../../src/skills/container/stash.ts';
import { DEFAULT_JUNK, pickHotbarVictim } from '../../../src/skills/survival/keeper.ts';
import { ThrownItems, THROWN_BACK_MS } from '../../../src/skills/inventory/thrown.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';
import { nearWay } from '../../../src/skills/nav/nearway.ts';
import type { GotoOptions } from '../../../src/skills/types.ts';

const item =(name: string, count = 64): ItemStack => ({ name, count, networkId: 1, metadata: 0 });
const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
const STONE: BlockInfo = { name: 'stone', stateId: 1, states: {}, hardness: 1.5, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] };
const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;

/** Flat world: stone at y < 0, air above; `extra` overrides. */
function world(extra: Record<string, BlockInfo> = {}) {
  return (p: Vec3): BlockInfo => extra[key(p)] ?? (p.y < 0 ? STONE : AIR);
}

interface Opts {
  slots: (ItemStack | null)[];
  /** Stacks the chest / box take. */
  room?: number;
  settings?: Partial<{ stashChest: string; stashShulker: boolean }>;
  drop?: boolean;
  placeFails?: number;
  /** The skill call (by name) that answers 'interrupted' (a pre-emption). */
  interruptAt?: string;
  blocks?: Record<string, BlockInfo>;
  /** raw wire items of the inventory slots (box names and contents). */
  raws?: unknown[];
  /** Give the stash a toHotbar (SurvivalKit.hotbar): swaps the slot with hotbar slot 8. */
  toHotbar?: boolean;
  /** Give the stash the break rules (a dig turns the cell into air); undefined from it: may dig. */
  breakBlocker?: (p: Vec3) => string | undefined;
  /** why the stash is held (a !test inv save waits). */
  held?: () => string | undefined;
  /** StashDeps.throwAway (logged as `throw` / `walked away` around the drops). */
  throwAway?: boolean;
  /** StashDeps.cameBack. */
  cameBack?: (name: string) => boolean;
  /** Called after each drop with the kind and count (a pickup model). */
  onDrop?: (name: string, n: number, slots: (ItemStack | null)[]) => void;
  /** the walk to a chest answers this failure (a goto reason). */
  chestWalk?: string;
  /** Track RF9 (F4): this many opens answer `timeout` (no container_open) first. */
  openFails?: number;
}

function harness(o: Opts) {
  const slots: (ItemStack | null)[] = [...o.slots, ...Array.from({ length: 36 - o.slots.length }, () => null)];
  const inventory = {
    slots,
    freeSlots: () => slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0),
    rawItem: (_w: number, i: number) => o.raws?.[i],
  };
  let selected = -1;
  const calls: string[] = [];
  const containers = { stats: { requests: 0 }, opts: { chestSlotType: 'container' } };
  const slotTypes: string[] = [];
  let placeFails = o.placeFails ?? 0;
  let openFails = o.openFails ?? 0;
  let box: string | undefined;
  const settings = new RuntimeSettings();
  if (o.settings?.stashChest) settings.applyStartup('stashChest', o.settings.stashChest);
  if (o.settings?.stashShulker !== undefined) settings.applyStartup('stashShulker', o.settings.stashShulker);
  const said: string[] = [];
  let pos: Vec3 = { x: 0.5, y: 0, z: 0.5 };
  const intr = (name: string) => o.interruptAt === name;
  const blocks: Record<string, BlockInfo> = { ...o.blocks };
  const gotoOpts: (GotoOptions | undefined)[] = [];
  const skills: StashSkills = {
    goto: async (g, opts) => {
      calls.push(`goto ${JSON.stringify((g as { p?: Vec3 }).p)}`);
      gotoOpts.push(opts);
      if (intr('goto')) return { ok: false, reason: 'interrupted' };
      if (o.chestWalk && g.type === 'getToBlock') return { ok: false, reason: o.chestWalk };
      const p = (g as { p: Vec3 }).p;
      pos = { x: Math.floor(p.x) + 0.5, y: p.y, z: Math.floor(p.z) + 0.5 };
      return { ok: true };
    },
    open: async (p) => {
      calls.push(`open ${key(p)}`);
      if (openFails > 0) {
        openFails--;
        return { ok: false, reason: 'timeout' };
      }
      return { ok: true, view: { id: 1, slots: [] }, open: { id: 1, type: 'container', pos: p, openedAt: 0 } };
    },
    deposit: async (_view, filter) => {
      calls.push('deposit');
      slotTypes.push(containers.opts.chestSlotType);
      if (intr('deposit')) return { ok: false, reason: 'interrupted', moved: {}, total: 0, requests: 0, errors: 0 };
      const moved: Record<string, number> = {};
      let total = 0;
      let requests = 0;
      let room = o.room ?? 27;
      for (let i = 0; i < 36; i++) {
        const s = slots[i];
        if (!s || !filter(s)) continue;
        if (room === 0) return { ok: false, reason: 'container_full', moved, total, requests, errors: 0 };
        room--;
        requests++;
        containers.stats.requests++;
        moved[s.name] = (moved[s.name] ?? 0) + s.count;
        total += s.count;
        slots[i] = null;
      }
      return { ok: true, moved, total, requests, errors: 0 };
    },
    closeContainer: async () => {
      calls.push('close');
      return true;
    },
    place: async (p, po) => {
      calls.push(`place ${key(p)} ${String(po?.face)} ${String(po?.item)}`);
      if (intr('place')) return { ok: false, reason: 'interrupted' };
      if (placeFails > 0) {
        placeFails--;
        return { ok: false, reason: 'rejected' };
      }
      // like the place skill (selectItem): the held box (selectHotbar), else the lowest hotbar slot of that
      // name, else the first main slot of it, which is fetched into an EMPTY hotbar slot (none: move_failed)
      const wanted = po?.item;
      const fits = (s: ItemStack | null | undefined): boolean => !!s && isShulkerBox(s.name) && (typeof wanted !== 'string' || s.name === wanted);
      let i = selected >= 0 && fits(slots[selected]) ? selected : slots.findIndex((s, k) => k < 9 && fits(s));
      if (i < 0) {
        i = slots.findIndex((s) => fits(s));
        if (i >= 9 && !slots.slice(0, 9).some((s) => !s)) return { ok: false, reason: 'move_failed' };
      }
      calls.push(`placed slot ${i}`);
      box = slots[i]!.name;
      slots[i] = null;
      return { ok: true };
    },
    dig: async (p) => {
      calls.push(`dig ${key(p)}`);
      if (intr('dig')) return { ok: false, reason: 'interrupted' };
      blocks[key(p)] = AIR;
      return { ok: true };
    },
    collect: async () => {
      calls.push('collect');
      if (box) {
        slots[slots.findIndex((s) => !s)] = item(box, 1);
        box = undefined;
      }
      return { ok: true, gained: {}, pickedUp: 1, skipped: 0, ticks: 10, corrections: 0 };
    },
    cancel: () => calls.push('cancel'),
  };
  const dropped: string[] = [];
  const stash = new Stash({
    skills,
    inventory,
    blockAt: world(blocks),
    position: () => pos,
    settings,
    containers,
    ...(o.drop === false
      ? {}
      : {
          drop: async (name: string) => {
            dropped.push(name);
            let n = 0;
            for (let i = 0; i < 36; i++) {
              if (slots[i]?.name === name) {
                n += slots[i]!.count;
                slots[i] = null;
              }
            }
            if (n > 0) o.onDrop?.(name, n, slots);
            return { ok: n > 0, dropped: n, ...(n > 0 ? {} : { reason: 'none' }) };
          },
        }),
    ...(o.throwAway
      ? {
          throwAway: async (drops: () => Promise<{ ok: boolean; dropped: number; reason?: string }>) => {
            calls.push('throw');
            const r = await drops();
            calls.push('walked away');
            return r;
          },
        }
      : {}),
    ...(o.cameBack ? { cameBack: o.cameBack } : {}),
    say: (m) => said.push(m),
    selectHotbar: (slot: number) => {
      selected = slot;
    },
    ...(o.breakBlocker ? { breakBlocker: o.breakBlocker } : {}),
    ...(o.held ? { held: o.held } : {}),
    ...(o.toHotbar
      ? {
          // SurvivalKit.toHotbar: an empty hotbar slot, else the slot pickHotbarVictim names
          toHotbar: async (slot: number) => {
            calls.push(`toHotbar ${slot}`);
            let dst = slots.slice(0, 9).findIndex((s) => !s);
            if (dst < 0) dst = pickHotbarVictim(slots, selected, DEFAULT_JUNK);
            if (dst < 0) return undefined;
            [slots[dst], slots[slot]] = [slots[slot]!, slots[dst]!];
            if (o.raws) [o.raws[dst], o.raws[slot]] = [o.raws[slot], o.raws[dst]];
            return dst;
          },
        }
      : {}),
  });
  return { stash, slots, calls, containers, slotTypes, dropped, said, settings, gotoOpts };
}

const full = (extra: (ItemStack | null)[] = [], fill = 'cobblestone') => [...extra, ...Array.from({ length: 36 - extra.length }, () => item(fill))];

describe('stash step', () => {
  it('Track T3 follow-up: held while a !test inv save waits: nothing placed, deposited or dropped, the job is told full; free again after', async () => {
    let held: string | undefined = 'a !test inv full save from 09:30:31 UTC waits for its restore';
    const h = harness({ slots: full([item('netherite_pickaxe', 1), item('green_shulker_box', 1)]), settings: { stashChest: '5 0 5' }, held: () => held });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.dropped).toEqual([]);
    expect(h.stash.attempts).toHaveLength(0);
    held = undefined;
    await h.stash.ifFull({ label: 'mine' });
    expect(h.calls.length).toBeGreaterThan(0);
  });

  it('a 1-wide mine shaft: digs a cell beside the feet for the box (break rules allow it), fills it, picks it up', async () => {
    const shaft: Record<string, BlockInfo> = {};
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) for (const y of [0, 1]) shaft[`${dx},${y},${dz}`] = STONE;
    const h = harness({ slots: full([item('netherite_pickaxe', 1), item('green_shulker_box', 1)]), blocks: shaft, breakBlocker: () => undefined });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls.slice(0, 3)).toEqual(['dig 1,1,0', 'dig 1,0,0', 'place 1,0,0 up green_shulker_box']);
    expect(h.stash.attempts[0]?.steps.find((x) => x.kind === 'shulker')?.ok).toBe(true);
    // without the break rules (or every side refused) the step still ends 'no free cell'
    const refused = harness({ slots: full([item('netherite_pickaxe', 1), item('green_shulker_box', 1)]), blocks: shaft, breakBlocker: () => 'next_to_liquid', drop: false });
    expect(await refused.stash.ifFull({ label: 'mine' })).toBe(false);
    expect(refused.calls.filter((c) => c.startsWith('dig'))).toEqual([]);
    expect(refused.stash.attempts[0]?.steps[0]?.reason).toBe('no free cell next to the bot (and none it may dig)');
  });

  it('does nothing while 2 or more slots are free', async () => {
    const h = harness({ slots: [item('stone_pickaxe', 1), item('cobblestone')] });
    expect(MIN_FREE_SLOTS).toBe(2);
    expect(h.stash.needed()).toBe(false);
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls).toEqual([]);
    expect(h.stash.stats.attempts).toBe(0);
  });

  it('shulker box: place on a free cell, deposit as `shulker` slots, close, break, pick up, walk back', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]) });
    expect(h.stash.needed()).toBe(true);
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls).toEqual(['place 1,0,0 up undyed_shulker_box', 'placed slot 1', 'open 1,0,0', 'deposit', 'close', 'dig 1,0,0', 'collect']);
    expect(h.slotTypes).toEqual(['container']); // no switch any more; the chest skill sets `shulker` per window (container.test.ts)
    expect(h.containers.opts.chestSlotType).toBe('container');
    const a = h.stash.attempts[0]!;
    expect(a).toMatchObject({ job: 'mine', freeBefore: 0, freeAfter: 27, ok: true, interrupted: false });
    expect(a.steps[0]).toMatchObject({ kind: 'shulker', ok: true, moved: { cobblestone: 27 * 64 }, requests: 27, shared: 27, pickedUp: true, where: { x: 1, y: 0, z: 0 } });
    expect(h.slots.filter((s) => s?.name === 'undyed_shulker_box')).toHaveLength(1);
    expect(stepLine(a.steps[0]!)).toBe('shulker box at 1 0 0: moved 1728 cobblestone in 27 requests (27 on the shared Containers), picked up again, box full');
  });

  it('chest: the stashChest setting wins over the shulker box; the bot walks there and back', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]), settings: { stashChest: '10 0 0' } });
    expect(await h.stash.ifFull({ label: 'mine', chest: { x: 99, y: 0, z: 0 } })).toBe(true);
    expect(h.calls).toEqual(['goto {"x":10,"y":0,"z":0}', 'open 10,0,0', 'deposit', 'close', 'goto {"x":0,"y":0,"z":0}']); // getToBlock on the chest cell (within reach from any height)
    expect(h.slotTypes).toEqual(['container']);
    expect(h.stash.attempts[0]!.steps.map((s) => s.kind)).toEqual(['chest']);
  });

  it('chest: a chest near the body is walked to by a near way only; one far off with no bound; no short way says so plainly', async () => {
    // (nav/nearway.ts nearBlockBound: a chest no short way reaches is no way at once, not after a search of the loaded world)
    const near = harness({ slots: full([item('stone_pickaxe', 1)]), settings: { stashChest: '10 0 0', stashShulker: false } });
    await near.stash.ifFull({ label: 'mine' });
    expect(near.gotoOpts[0]?.maxWay).toBe(nearWay({ x: 0.5, y: 0, z: 0.5 }, { x: 10.5, y: 0.5, z: 0.5 }));
    const far = harness({ slots: full([item('stone_pickaxe', 1)]), settings: { stashChest: '99 0 0', stashShulker: false } });
    await far.stash.ifFull({ label: 'mine' });
    expect(far.gotoOpts[0]?.maxWay).toBeUndefined();
    const shut = harness({ slots: full([item('stone_pickaxe', 1)]), settings: { stashChest: '10 0 0', stashShulker: false }, chestWalk: 'unreachable' });
    await shut.stash.ifFull({ label: 'mine' });
    expect(shut.stash.attempts[0]!.steps[0]!.reason).toBe(`goto: no way of ${nearWay({ x: 0.5, y: 0, z: 0.5 }, { x: 10.5, y: 0.5, z: 0.5 })} blocks or less gets there: clear a way to it, or bring me closer`);
  });

  it("chest: the job's own chest when stashChest is none", async () => {
    const h = harness({ slots: full([item('iron_axe', 1)], 'stick'), settings: { stashShulker: false } });
    expect(await h.stash.ifFull({ label: 'gather', chest: { x: 5, y: 0, z: 5 } })).toBe(true);
    expect(h.calls[1]).toBe('open 5,0,5');
  });

  it('keeps what keepOnDropItems keeps (tools, food, armour, shulker boxes)', () => {
    for (const n of ['stone_pickaxe', 'bread', 'iron_helmet', 'undyed_shulker_box']) expect(depositable(n), n).toBe(false);
    for (const n of ['cobblestone', 'coal', 'oak_log', 'dirt', 'rotten_flesh']) expect(depositable(n), n).toBe(true);
  });

  it('no box and no chest: drops the junk, never what the job is getting', async () => {
    const slots = [item('stone_pickaxe', 1), item('coal', 10), ...Array.from({ length: 30 }, () => item('cobblestone')), ...Array.from({ length: 4 }, () => item('dirt'))];
    const h = harness({ slots });
    expect(await h.stash.ifFull({ label: 'mine', wanted: (n) => n === 'coal' })).toBe(true);
    expect(h.dropped).toEqual(['cobblestone', 'dirt']);
    expect(h.slots.filter((s) => s?.name === 'coal')).toHaveLength(1);
  });

  it('the junk is thrown in one throw away from the job and walked away from, not dropped at the feet', async () => {
    const slots = [item('stone_pickaxe', 1), item('raw_iron', 3), ...Array.from({ length: 31 }, () => item('cobblestone')), item('dirt', 3), item('wheat_seeds', 1)];
    const h = harness({ slots, throwAway: true });
    expect(await h.stash.ifFull({ label: 'mine', wanted: (n) => n === 'raw_iron' })).toBe(true);
    expect(h.calls).toEqual(['throw', 'walked away']);
    expect(h.dropped).toEqual(['cobblestone', 'wheat_seeds']); // the 3 dirt are under the throwaway reserve
  });

  it('the junk loop cannot happen: what came back after a throw here is not thrown again; the job is told full (its trip or its end)', async () => {
    // the Realm 2026-12-01: `dropped junk: 3 dirt, 1 wheat_seeds`, picked back up, dropped again, 18 times in 48 s
    let t = 0;
    const feet = { x: 0.5, y: 0, z: 0.5 };
    const th = new ThrownItems({ position: () => feet, now: () => t });
    let id = 100n;
    const ids: bigint[] = [];
    const h = harness({
      slots: [item('stone_pickaxe', 1), item('raw_iron', 3), ...Array.from({ length: 32 }, () => item('cobblestone')), item('wheat_seeds', 1), item('wheat_seeds', 1)],
      settings: { stashShulker: false },
      cameBack: (n) => th.cameBack(n),
      onDrop: (name, n) => {
        th.expect(name, n);
        const e = { runtimeId: ++id, uniqueId: id, type: 'minecraft:item', item: { name, networkId: 1, count: n, metadata: 0 }, pos: { x: 1, y: 0.2, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 };
        th.added(e);
        ids.push(e.runtimeId);
      },
    });
    // the cobblestone is the produce here, so the junk is the two seed stacks
    const wanted = (n: string) => n === 'raw_iron' || n === 'cobblestone';
    let throws = 0;
    for (let round = 0; round < 20; round++) {
      const before = h.dropped.length;
      const ok = await h.stash.ifFull({ label: 'mine', wanted });
      throws += h.dropped.length - before;
      // the pickup delay ends with the bot in reach: the server hands every thrown stack back
      for (const rid of ids.splice(0)) th.taken(rid, true);
      while (h.slots.some((s) => !s)) h.slots[h.slots.findIndex((s) => !s)] = item('wheat_seeds', 1);
      t += 2500;
      if (!ok) break;
    }
    expect(throws).toBe(1); // thrown once, never again here
    expect(h.stash.stats.full).toBe(1);
    expect(h.said.at(-1)).toContain('wheat_seeds came back after the last throw');
    // far from there (or THROWN_BACK_MS later) it is junk again
    t += THROWN_BACK_MS;
    expect(th.cameBack('wheat_seeds')).toBe(false);
  });

  it('still full afterwards: false, the owner is told', async () => {
    const h = harness({ slots: Array.from({ length: 36 }, () => item('bread')) });
    expect(await h.stash.ifFull({ label: 'food' })).toBe(false);
    expect(h.stash.stats.full).toBe(1);
    expect(h.said).toEqual(['stash: inventory full (dropped junk: nothing (no junk))']);
  });

  it('a box that cannot take everything: the rest is dropped as junk', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]), room: 0 });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.stash.attempts[0]!.steps.map((s) => s.kind)).toEqual(['shulker', 'drop']);
    expect(h.slots.filter((s) => s?.name === 'undyed_shulker_box')).toHaveLength(1);
  });

  it('a rejected place tries the next free cell', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]), placeFails: 1 });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls.slice(0, 2)).toEqual(['place 1,0,0 up undyed_shulker_box', 'place -1,0,0 up undyed_shulker_box']);
  });

  it('Track RF9 (F4): a box that did not answer the click is clicked again: the stash boxes the filler instead of dropping it', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]), openFails: 1 });
    expect(await h.stash.ifFull({ label: 'gather' })).toBe(true);
    expect(h.calls.filter((c) => c.startsWith('open'))).toEqual(['open 1,0,0', 'open 1,0,0']);
    expect(h.dropped).toEqual([]);
    const a = h.stash.attempts[0]!;
    expect(a.steps.map((s) => s.kind)).toEqual(['shulker']);
    expect(a.steps[0]).toMatchObject({ ok: true, pickedUp: true, moved: { cobblestone: 27 * 64 } });
  });

  it('Track RF9 (F4): a box that never opens says so in its line (not `moved nothing in 0 requests`), is picked up, then the junk goes', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]), openFails: 5 });
    expect(await h.stash.ifFull({ label: 'gather' })).toBe(true);
    expect(h.calls.filter((c) => c.startsWith('open'))).toHaveLength(2);
    const a = h.stash.attempts[0]!;
    expect(a.steps.map((s) => s.kind)).toEqual(['shulker', 'drop']);
    expect(stepLine(a.steps[0]!)).toBe('shulker box at 1 0 0: did not open (no answer to the click, 2 tries), picked up again');
    expect(h.slots.filter((s) => s?.name === 'undyed_shulker_box')).toHaveLength(1);
  });

  it('interrupted (a pre-emption cancels the skills): true, nothing else runs', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]), interruptAt: 'place' });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls).toEqual(['place 1,0,0 up undyed_shulker_box']);
    expect(h.stash.attempts[0]).toMatchObject({ interrupted: true });
    expect(h.stash.stats.interrupted).toBe(1);
  });

  it('cancel() during the step ends it (and cancels the skills)', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]) });
    const p = h.stash.ifFull({ label: 'mine' });
    expect(h.stash.busy).toBe(true);
    h.stash.cancel();
    expect(await p).toBe(true);
    expect(h.calls).toContain('cancel');
    expect(h.stash.busy).toBe(false);
  });

  it('one attempt at a time: a second caller shares the running one', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]) });
    const [a, b] = await Promise.all([h.stash.ifFull({ label: 'mine' }), h.stash.ifFull({ label: 'mine' })]);
    expect([a, b]).toEqual([true, true]);
    expect(h.stash.stats.attempts).toBe(1);
  });

  it('Track AV: a bot_loot box is filled before an unnamed spare (selected in the hotbar); a full one is skipped', async () => {
    const name = (n: string, used = 0) => ({ extra: { nbt: { nbt: { value: { ...(used ? { Items: { value: { value: Array.from({ length: used }, () => ({ Name: { value: 'minecraft:sand' }, Count: { value: 64 } })) } } } : {}), display: { value: { Name: { value: n } } } } } } } });
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1), item('undyed_shulker_box', 1), item('undyed_shulker_box', 1)]), raws: [undefined, undefined, name('bot_loot', 27), name('§6BOT_LOOT')] });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls.filter((c) => c.startsWith('placed'))).toEqual(['placed slot 3']);
  });

  it('same-coloured bot_loot boxes: the empty one in the main inventory is moved into the hotbar, not the full one in the hotbar refilled', async () => {
    const name = (n: string, used = 0) => ({ extra: { nbt: { nbt: { value: { ...(used ? { Items: { value: { value: Array.from({ length: used }, () => ({ Name: { value: 'minecraft:sand' }, Count: { value: 64 } })) } } } : {}), display: { value: { Name: { value: n } } } } } } } });
    const slots = () => full([item('stone_pickaxe', 1), item('green_shulker_box', 1), ...Array.from({ length: 7 }, () => item('sand')), item('green_shulker_box', 1)], 'sand');
    const raws = () => [undefined, name('bot_loot', 27), ...Array.from({ length: 7 }, () => undefined), name('bot_loot')];
    // without the move the place skill takes the full box of slot 1 (the bug: "inventory still full")
    const old = harness({ slots: slots(), raws: raws() });
    await old.stash.ifFull({ label: 'mine' });
    expect(old.calls.filter((c) => c.startsWith('placed'))).toEqual(['placed slot 1']);
    const h = harness({ slots: slots(), raws: raws(), toHotbar: true });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls.filter((c) => c.startsWith('toHotbar') || c.startsWith('placed'))).toEqual(['toHotbar 9', 'placed slot 8']);
  });

  it('a full hotbar (tools, rockets, the fireworks box): a bot_loot box in the main inventory is swapped in, not left to a place that cannot fetch it', async () => {
    const named = (n: string, extra: Record<string, unknown> = {}) => ({ extra: { nbt: { nbt: { value: { ...extra, display: { value: { Name: { value: n } } } } } } } });
    const rocketItems = { Items: { value: { value: [{ Name: { value: 'minecraft:firework_rocket' }, Count: { value: 64 } }] } } };
    const slots = () => [
      item('netherite_pickaxe', 1), item('netherite_axe', 1), item('netherite_sword', 1), item('netherite_shovel', 1), // hotbar 0-3
      item('firework_rocket', 50), item('cooked_beef', 8), item('cobblestone', 16), item('wheat_seeds', 2), item('red_shulker_box', 1), // hotbar 4-8
      ...Array.from({ length: 9 }, () => item('undyed_shulker_box', 1)), // 9-17: nine empty bot_loot boxes
      ...Array.from({ length: 18 }, () => item('sand')),
    ];
    const raws = () => [...Array.from({ length: 8 }, () => undefined), named('bot_fireworks', rocketItems), ...Array.from({ length: 9 }, () => named('bot_loot'))];
    // nothing makes room (no toHotbar): the place skill finds no empty hotbar slot -> move_failed (the "inventory still full" bug)
    const old = harness({ slots: slots(), raws: raws() });
    await old.stash.ifFull({ label: 'mine' });
    expect(old.stash.attempts[0]?.steps.find((s) => s.kind === 'shulker')?.reason).toBe('place: move_failed');
    // with the swap: a slot is freed (the seeds, not the rockets or the fireworks box), the box placed from the hotbar
    const h = harness({ slots: slots(), raws: raws(), toHotbar: true });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.calls.filter((c) => c.startsWith('toHotbar') || c.startsWith('placed'))).toEqual(['toHotbar 9', 'placed slot 7']);
    expect(h.slots[8]?.name).toBe('red_shulker_box');
    expect(h.slots[4]?.name).toBe('firework_rocket');
    expect(h.stash.attempts[0]?.steps.find((s) => s.kind === 'shulker')?.ok).toBe(true);
  });

  it('stashShulker off skips the box', async () => {
    const h = harness({ slots: full([item('stone_pickaxe', 1), item('undyed_shulker_box', 1)]), settings: { stashShulker: false } });
    expect(await h.stash.ifFull({ label: 'mine' })).toBe(true);
    expect(h.stash.attempts[0]!.steps.map((s) => s.kind)).toEqual(['drop']);
  });
});

describe('stash junk rule', () => {
  it('drops filler and keeper junk, never ore, ingots or the produce; throwaway blocks keep 16', () => {
    for (const n of ['cobblestone', 'minecraft:dirt', 'gravel', 'rotten_flesh', 'wheat_seeds', 'tuff', 'deepslate']) expect(isStashJunk(n), n).toBe(true);
    for (const n of ['coal', 'raw_iron', 'iron_ingot', 'diamond', 'redstone', 'lapis_lazuli', 'gold_ore', 'oak_log', 'bread', 'iron_pickaxe', 'torch']) expect(isStashJunk(n), n).toBe(false);
    expect(junkDropCount('cobblestone', 70)).toBe(54);
    expect(junkDropCount('cobblestone', 10)).toBe(0);
    expect(junkDropCount('gravel', 10)).toBe(10);
  });
});

describe('stash box choice', () => {
  it('shulkerSlotsUsed reads the box NBT; unknown or empty is 0', () => {
    expect(shulkerSlotsUsed(undefined)).toBe(0);
    expect(shulkerSlotsUsed({ extra: { nbt: { nbt: { value: { Items: { value: { value: [{}, {}, {}] } } } } } } })).toBe(3);
  });
});

describe('stash helpers', () => {
  it('free cells for the box: empty, empty above, full top below, not in the body, nearest first', () => {
    const at = { x: 0.5, y: 0, z: 0.5 };
    expect(boxSpots(world(), at).slice(0, 4)).toEqual([
      { x: 1, y: 0, z: 0 },
      { x: -1, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 0, y: 0, z: -1 },
    ]);
    const blocked = world({ '1,0,0': STONE, '-1,1,0': STONE, '0,-1,1': AIR, '0,0,-1': { ...AIR, name: 'water' } });
    expect(boxSpots(blocked, at)[0]).toEqual({ x: 1, y: 0, z: 1 });
    // standing on the edge of a cell: the body reaches into the neighbour
    const edge = boxSpots(world(), { x: 0.85, y: 0, z: 0.5 });
    expect(edge).not.toContainEqual({ x: 1, y: 0, z: 0 });
    expect(edge[0]).toEqual({ x: 0, y: 0, z: 1 });
    // a chest below is no support (a click on it opens it)
    expect(boxSpots(world({ '1,-1,0': { ...STONE, name: 'chest' } }), at)[0]).toEqual({ x: -1, y: 0, z: 0 });
  });

  it('Track V1c: the lid cell as BDS measured it: shut under any collision box (a carpet, a slab), open under a plant; never a snow layer, a torch or fire', () => {
    const at = { x: 0.5, y: 0, z: 0.5 };
    const plant = (name: string): BlockInfo => ({ ...AIR, name });
    const thin = (name: string, top: number): BlockInfo => ({ ...STONE, name, solid: false, boxes: [[0, 0, 0, 1, top, 1]] });
    for (const lid of [plant('snow_layer'), plant('torch'), plant('fire'), thin('white_carpet', 0.0625), thin('oak_slab', 0.5), { ...STONE, name: 'glass' }]) {
      const w = world({ '1,1,0': lid });
      expect(boxSpots(w, at), lid.name).not.toContainEqual({ x: 1, y: 0, z: 0 });
      expect(boxSpots(w, at)[0], lid.name).toEqual({ x: -1, y: 0, z: 0 });
      expect(lidOpen(lid), lid.name).toBe(false);
    }
    for (const lid of ['air', 'cave_air', 'short_grass', 'fern', 'vine']) {
      expect(lidOpen(plant(lid)), lid).toBe(true);
      expect(boxSpots(world({ '1,1,0': plant(lid) }), at)[0], lid).toEqual({ x: 1, y: 0, z: 0 });
    }
    expect(lidOpen(undefined)).toBe(false);
    expect(lidOpen({ ...AIR, name: 'water' })).toBe(false);
    // a grass plant in the cell itself is still fine (the box replaces it)
    expect(boxSpots(world({ '1,0,0': plant('short_grass') }), at)[0]).toEqual({ x: 1, y: 0, z: 0 });
    // a shaft side whose lid cell holds a plant: the plant is dug first
    const shaft: Record<string, BlockInfo> = {};
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) for (const y of [0, 1]) shaft[`${dx},${y},${dz}`] = STONE;
    shaft['1,0,0'] = AIR;
    shaft['1,1,0'] = plant('snow_layer');
    expect(carveSpots(world(shaft), at, () => undefined)[0]).toEqual({ p: { x: 1, y: 0, z: 0 }, dig: [{ x: 1, y: 1, z: 0 }] });
  });

  it('carve cells for the box in a 1-wide shaft: the 4 sides, lid cell first, the break rules refuse', () => {
    // a shaft: stone all round the feet and the head (the bot at 0,0,0 in a dug column)
    const shaft: Record<string, BlockInfo> = {};
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) for (const y of [0, 1]) shaft[`${dx},${y},${dz}`] = STONE;
    const at = { x: 0.5, y: 0, z: 0.5 };
    expect(boxSpots(world(shaft), at)).toEqual([]);
    expect(carveSpots(world(shaft), at, () => undefined)[0]).toEqual({ p: { x: 1, y: 0, z: 0 }, dig: [{ x: 1, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }] });
    // the break rules refuse the east side (lava behind it): the next side
    const west = carveSpots(world(shaft), at, (p) => (p.x === 1 ? 'next_to_liquid' : undefined));
    expect(west[0]?.p).toEqual({ x: -1, y: 0, z: 0 });
    expect(west).toHaveLength(3);
    // a side with the lid cell open already needs one dig
    expect(carveSpots(world({ ...shaft, '0,1,1': AIR }), at, (p) => (p.x === 0 ? undefined : 'protected'))[0]).toEqual({ p: { x: 0, y: 0, z: 1 }, dig: [{ x: 0, y: 0, z: 1 }] });
    expect(carveSpots(world(shaft), at, () => 'protected_area')).toEqual([]);
  });

  it('shulker boxes open like chests (all 17 names)', () => {
    for (const n of ['undyed_shulker_box', 'red_shulker_box', 'light_blue_shulker_box']) {
      expect(isShulkerBox(n)).toBe(true);
      expect(CONTAINER_BLOCKS.has(n)).toBe(true);
    }
    expect(isShulkerBox('minecraft:white_shulker_box')).toBe(true);
    expect(isShulkerBox('chest')).toBe(false);
  });

  it('withSlotType switches the Containers slot type and restores it, also on a throw', async () => {
    const c = { opts: { chestSlotType: 'container' } };
    await withSlotType(c, 'shulker', async () => {
      expect(c.opts.chestSlotType).toBe('shulker');
    });
    expect(c.opts.chestSlotType).toBe('container');
    await expect(
      withSlotType(c, 'shulker', async () => {
        throw new Error('x');
      }),
    ).rejects.toThrow('x');
    expect(c.opts.chestSlotType).toBe('container');
  });

  it('the stashChest setting: x y z, x,y,z or none', () => {
    expect(parseSettingValue('stashChest', '10 -60 3')).toBe('10 -60 3');
    expect(parseSettingValue('stashChest', ' 10,-60,3 ')).toBe('10 -60 3');
    expect(parseSettingValue('stashChest', 'NONE')).toBe('none');
    expect(() => parseSettingValue('stashChest', '10 -60')).toThrow('stashChest must be x y z or none, got "10 -60"');
    expect(parseSettingValue('stashChest', '1.5 2 3')).toBe('1 2 3'); // a block position: decimals floor (as chorePen)
    expect(parseChest('10 -60 3')).toEqual({ x: 10, y: -60, z: 3 });
    expect(parseChest('none')).toBeUndefined();
    const s = new RuntimeSettings();
    expect(s.get('stashChest')).toBe('none');
    expect(s.get('stashShulker')).toBe(true);
    expect(describeSetting('stashChest', 'none')).toMatch(/^stashChest none \(x y z\|none, default none\): stash step: /);
    s.set('stashChest', '1 2 3');
    expect(s.get('stashChest')).toBe('1 2 3');
  });
});
