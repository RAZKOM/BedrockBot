/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// The ender vault on fakes (Track EV1, ev1.test.ts; Track RF47, rf47.test.ts): the bot at 0 0 0, an ender chest at
// 2 0 0 through the real EnderOps, a shulker box set down, filled or emptied and picked up as a fake BoxOps, the chests
// at home as lists of stacks.
import { shulkerContents } from '../../src/skills/container/chest.ts';
import { ENDER_CHEST, EnderMemory, EnderOps, type EnderDeps } from '../../src/skills/home/ender.ts';
import { parseVaultKit } from '../../src/skills/home/vault-kit.ts';
import { VaultOps, type VaultOpsDeps } from '../../src/skills/home/vault-ops.ts';
import type { BoxOps } from '../../src/skills/supply/boxes.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../src/world/types.ts';

export const item = (name: string, count = 64, enchants?: { id: number; lvl: number }[], damage?: number): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...(enchants ? { enchants } : {}), ...(damage !== undefined ? { damage } : {}) });
export const boxRaw = (items: [string, number][]): unknown => ({ extra: { has_nbt: true, nbt: { version: 1, nbt: { type: 'compound', name: '', value: { Items: { type: 'list', value: { type: 'compound', value: items.map(([n, c], i) => ({ Count: { value: c }, Name: { value: `minecraft:${n}` }, Slot: { value: i } })) } } } } } } });
export const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
export const STONE: BlockInfo = { name: 'stone', stateId: 1, states: {}, hardness: 1.5, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] };
export const ENDER: BlockInfo = { name: 'ender_chest', stateId: 2, states: {}, hardness: 22.5, solid: true, boxes: [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]] };
export const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/** The bot at 0 0 0, an ender chest standing at 2 0 0 (home's); the inventory with its wire items; a box set down is a fake. */
export function vaultWorld(o: { make?: VaultOpsDeps['make']; slots?: (ItemStack | null)[]; raws?: unknown[]; window?: (ItemStack | null)[]; wraws?: unknown[]; home?: Record<string, ItemStack[]>; kit?: string; mendingElytra?: boolean } = {}) {
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, (_, i) => o.slots?.[i] ?? null);
  const praw: unknown[] = Array.from({ length: 36 }, (_, i) => o.raws?.[i]);
  const window: (ItemStack | null)[] = Array.from({ length: 27 }, (_, i) => o.window?.[i] ?? null);
  const wraw: unknown[] = Array.from({ length: 27 }, (_, i) => o.wraws?.[i]);
  const view: ContainerView = { id: 7, slots: window };
  const blocks: Record<string, BlockInfo> = { '2,0,0': ENDER };
  const blockAt = (p: Vec3): BlockInfo => blocks[key(p)] ?? (p.y < 0 ? STONE : AIR);
  const calls: string[] = [];
  const free = (): number[] => slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0);
  const freeFirst = (prefer?: readonly number[]): number => [...(prefer ?? []), ...free()].find((i) => !slots[i]) ?? -1;
  const skills = {
    depositSlots: async (_v: ContainerView, moves: readonly { slot: number; count: number; name?: string }[]) => {
      const moved: Record<string, number> = {};
      let total = 0;
      for (const m of moves) {
        const s = slots[m.slot];
        if (!s) continue;
        const to = window.findIndex((x) => !x);
        if (to < 0) return { ok: false as const, reason: 'container_full', moved, total, requests: 0, errors: 0 };
        window[to] = { ...s, count: m.count };
        wraw[to] = praw[m.slot];
        moved[s.name] = (moved[s.name] ?? 0) + m.count;
        total += m.count;
        if (s.count > m.count) slots[m.slot] = { ...s, count: s.count - m.count };
        else {
          slots[m.slot] = null;
          praw[m.slot] = undefined;
        }
      }
      calls.push(`ender in ${JSON.stringify(moved)}`);
      return { ok: true as const, moved, total, requests: moves.length, errors: 0 };
    },
    take: async (_v: ContainerView, slot: number, count?: number, prefer?: readonly number[]) => {
      const s = window[slot];
      if (!s) return { ok: false, reason: 'empty', moved: 0 };
      const n = Math.min(count ?? s.count, s.count);
      const to = freeFirst(prefer);
      if (to < 0) return { ok: false, reason: 'inventory_full', moved: 0 };
      slots[to] = { ...s, count: n };
      praw[to] = wraw[slot];
      if (s.count > n) window[slot] = { ...s, count: s.count - n };
      else {
        window[slot] = null;
        wraw[slot] = undefined;
      }
      calls.push(`ender out ${n} ${s.name}`);
      return { ok: true, moved: n, to };
    },
  };
  const inventory = { slots, rawItem: (w: number, i: number): unknown => (w === 0 ? praw[i] : w === 7 ? wraw[i] : undefined), freeSlots: free, window: (id: number) => (id === 7 ? view : undefined) };
  const mem = new EnderMemory();
  const d: EnderDeps = {
    skills: {
      ...skills,
      goto: async () => ({ ok: true }),
      open: async (p) => {
        calls.push(`open ${key(p)}`);
        return blockAt(p).name === ENDER_CHEST ? { ok: true, view, open: { id: 7, type: 'container', pos: p, openedAt: 0 }, block: 'ender_chest' } : { ok: false, reason: 'not_a_container:air' };
      },
      closeContainer: async () => true,
      place: async () => ({ ok: false, reason: 'rejected' }),
      dig: async () => ({ ok: false, reason: 'no' }),
      collect: async () => ({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 1, corrections: 0 }),
    },
    inventory,
    blockAt,
    find: (origin, r) => Object.entries(blocks).filter(([, b]) => b.name === ENDER_CHEST).map(([k]) => { const [x, y, z] = k.split(',').map(Number); return { x: x!, y: y!, z: z! }; }).filter((p) => Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z) <= r),
    position: () => ({ x: 0.5, y: 0, z: 0.5 }),
    dimension: () => 0,
    home: () => ({ x: 0, y: 0, z: 0 }),
    homeRadius: () => 16,
    memory: () => mem,
    spots: () => [{ x: 1, y: 0, z: 0 }],
  };
  const ender = new EnderOps(d);
  // a box set down beside the bot, filled or emptied, picked up again into its slot (boxes.ts on fakes)
  const boxes: Pick<BoxOps, 'putIn' | 'takeOut'> = {
    putIn: async (slot, moves, tally, _c, opts = {}) => {
      const inside: [string, number][] = Object.entries(shulkerContents(praw[slot])).flatMap(([n, c]) => { const out: [string, number][] = []; for (let left = c; left > 0; left -= 64) out.push([n, Math.min(64, left)]); return out; });
      const ms = moves({ id: 9, slots: [] });
      const moved: Record<string, number> = {};
      let total = 0;
      for (const m of ms) {
        const s = slots[m.slot];
        if (!s || inside.length >= 27) continue;
        inside.push([s.name, m.count]);
        moved[s.name] = (moved[s.name] ?? 0) + m.count;
        total += m.count;
        slots[m.slot] = s.count > m.count ? { ...s, count: s.count - m.count } : null;
      }
      praw[slot] = boxRaw(inside);
      tally.requests++;
      calls.push(`box in ${JSON.stringify(moved)}`);
      opts.onMoved?.({ ok: true, moved, total, requests: 1, errors: 0 });
      return { moved: total, back: slot };
    },
    takeOut: async (slot, _t, _c, only, out) => {
      const inside = Object.entries(shulkerContents(praw[slot]));
      const keep: [string, number][] = [];
      let got = 0;
      for (const [n, c] of inside) {
        const want = only ? (typeof only.item === 'string' ? n === only.item : only.item(n)) : true;
        const take = want ? Math.min(c, only ? only.want - got : c) : 0;
        if (take > 0) {
          const to = slots.findIndex((x, i) => !x && i !== slot);
          slots[to] = item(n, take);
          got += take;
        }
        if (c - take > 0) keep.push([n, c - take]);
      }
      praw[slot] = boxRaw(keep);
      if (out) out.slot = slot;
      calls.push(`box out ${got}`);
      return keep.length ? 'emptied partly' : 'emptied';
    },
  };
  const settings = { kit: o.kit ?? 'default' };
  const home = o.home ?? {};
  const deps: VaultOpsDeps = {
    ender,
    skills,
    memory: () => mem,
    boxes,
    inventory,
    kit: () => parseVaultKit(settings.kit),
    keepName: () => 'bot_loot',
    mendingElytra: () => o.mendingElytra ?? false,
    atHome: (name) => (home[name] ?? []).reduce((a, s) => a + s.count, 0),
    fromHome: async (name, n, accept) => {
      const list = home[name] ?? [];
      let got = 0;
      for (const s of [...list]) {
        if (got >= n || !accept(s)) continue;
        const take = Math.min(s.count, n - got);
        const to = slots.findIndex((x) => !x);
        slots[to] = { ...s, count: take };
        got += take;
        if (take >= s.count) list.splice(list.indexOf(s), 1);
        else s.count -= take;
      }
      calls.push(`home ${name} ${got}`);
      return { got, ...(got === 0 ? { why: 'the chests at home gave none' } : {}) };
    },
  };
  if (o.make) deps.make = o.make; // Track RF47: rockets made for the box
  deps.holdArmour = () => {
    calls.push('armour held');
    return () => calls.push('armour free');
  };
  const ops = new VaultOps(deps);
  return { ops, ender, slots, praw, window, wraw, mem, calls, settings, home };
}
