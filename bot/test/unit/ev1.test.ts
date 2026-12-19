/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track EV1 (decision 0176, docs/dev/home.md "The ender vault"): the bot's ender chest as its vault, on fakes. The kit
// setting, the ledger (boxes by their NBT and the vault's labels, kept in ender.json), the kit's difference, the chore's
// choice, the vault's moves (a theme box made, topped up, taken from; the bulk boxes; the stash step's swap) through the
// real EnderOps, the re-kit's rule, the Silk Touch pickaxe's job, the Silk Touch tool ranked last for digging, the chore,
// `!get silk_touch_pickaxe`, and the panel's card. None can run on 41e5e836 (no vault module).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GetController } from '../../src/chat/commands-get.ts';
import { RuntimeSettings, SettingError } from '../../src/config/settings.ts';
import { shulkerContents, shulkerSlotsUsed } from '../../src/skills/container/chest.ts';
import { digToolScore } from '../../src/skills/container/hotbar-moves.ts';
import { Stash, type StashSkills } from '../../src/skills/container/stash.ts';
import { chooseTool } from '../../src/skills/dig/tools.ts';
import { ENDER_CHEST, EnderMemory, EnderOps, ledgerSlots, type EnderDeps, type EnderSlot } from '../../src/skills/home/ender.ts';
import { DEFAULT_VAULT_KIT, parseVaultKit, VAULT_KIT_DEFAULT_TEXT, vaultKitText, VaultKitError } from '../../src/skills/home/vault-kit.ts';
import { nextVaultStep, readLedger, rekitWhy, themeNeeds, themeOf, vaultCard, vaultComplete, vaultDiff, vaultLine, type VaultAvail } from '../../src/skills/home/vault.ts';
import { VaultOps, type VaultOpsDeps } from '../../src/skills/home/vault-ops.ts';
import type { BoxOps } from '../../src/skills/supply/boxes.ts';
import { isSilkBook, makeSilkPickaxe, noSilkThere, silkBaseOk, silkLine, silkPrecheck, silkStock, type SilkDeps } from '../../src/tasks/process/silk.ts';
import { passWords, runVault, VaultChore, type VaultWork } from '../../src/tasks/process/vault.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../src/world/types.ts';

const item = (name: string, count = 64, enchants?: { id: number; lvl: number }[], damage?: number): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...(enchants ? { enchants } : {}), ...(damage !== undefined ? { damage } : {}) });
const SILK = [{ id: 16, lvl: 1 }];
const MENDING = [{ id: 26, lvl: 1 }];
const UNBREAKING = [{ id: 17, lvl: 3 }];
const FORTUNE = [{ id: 18, lvl: 3 }];
const BOX = 'undyed_shulker_box';
const boxRaw = (items: [string, number][]): unknown => ({ extra: { has_nbt: true, nbt: { version: 1, nbt: { type: 'compound', name: '', value: { Items: { type: 'list', value: { type: 'compound', value: items.map(([n, c], i) => ({ Count: { value: c }, Name: { value: `minecraft:${n}` }, Slot: { value: i } })) } } } } } } });
const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
const STONE: BlockInfo = { name: 'stone', stateId: 1, states: {}, hardness: 1.5, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] };
const ENDER: BlockInfo = { name: 'ender_chest', stateId: 2, states: {}, hardness: 22.5, solid: true, boxes: [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]] };
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const rec = (x: number, contents: Record<string, number>, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });
/** 27 stacks of 64 (a full box). */
const full = (name: string): [string, number][] => Array.from({ length: 27 }, () => [name, 64] as [string, number]);

describe('the vaultKit setting', () => {
  it('parses the default, overrides keys, and says what is wrong in the owner\'s words', () => {
    expect(parseVaultKit('')).toEqual(DEFAULT_VAULT_KIT);
    expect(parseVaultKit('default')).toEqual(DEFAULT_VAULT_KIT);
    expect(VAULT_KIT_DEFAULT_TEXT).toBe('rockets 256, elytras 1, emergency on, food 32, blocks 64, torches 32, bulk 3');
    expect(parseVaultKit('rockets 128, bulk off, emergency off')).toEqual({ ...DEFAULT_VAULT_KIT, rockets: 128, bulk: 0, emergency: false });
    expect(vaultKitText(parseVaultKit('rockets=640; elytras: 2'))).toBe('rockets 640, elytras 2, emergency on, food 32, blocks 64, torches 32, bulk 3');
    expect(() => parseVaultKit('gold 5')).toThrow(VaultKitError);
    expect(() => parseVaultKit('rockets')).toThrow(/pairs of a name and a count/);
    expect(() => parseVaultKit('rockets 2000')).toThrow(/0 to 1728/);
    expect(() => parseVaultKit('food 640, blocks 640')).toThrow(/18 stacks of 64 together \(now 21\)/);
    expect(parseVaultKit('food 640, blocks 640, emergency off').food).toBe(640); // no emergency box: no limit of its stacks
  });
  it('is a setting, off by default with autoVault, and its parse is the setting\'s', () => {
    const s = new RuntimeSettings();
    expect(s.get('autoVault')).toBe(false);
    expect(s.get('vaultMendingElytra')).toBe(false);
    expect(s.get('vaultKit')).toBe(VAULT_KIT_DEFAULT_TEXT);
    s.set('vaultKit', 'rockets 64');
    expect(s.get('vaultKit')).toBe('rockets 64, elytras 1, emergency on, food 32, blocks 64, torches 32, bulk 3');
    expect(() => s.set('vaultKit', 'rockets lots')).toThrow(SettingError);
  });
});

describe('the ledger and the kit', () => {
  const kit = DEFAULT_VAULT_KIT;
  it('a box takes its label, else the theme its contents say; one box a theme, the rest bulk; loose stacks apart', () => {
    expect(themeOf({ firework_rocket: 128 })).toBe('rockets');
    expect(themeOf({ elytra: 2 })).toBe('elytras');
    expect(themeOf({ iron_helmet: 1, bread: 32, cobblestone: 64 })).toBe('emergency');
    expect(themeOf({ diamond: 64 })).toBe('bulk');
    expect(themeOf({ bread: 32 })).toBe('bulk'); // no gear: not the emergency box
    const slots: (EnderSlot | null)[] = [
      { name: BOX, count: 1, box: { contents: { firework_rocket: 192 }, used: 3 } },
      { name: BOX, count: 1, box: { contents: { firework_rocket: 64 }, used: 1 } },
      { name: BOX, count: 1, box: { contents: {}, used: 0 } },
      { name: 'diamond', count: 5 },
      { name: BOX, count: 1, box: { contents: { cobblestone: 64 }, used: 1 } },
      null,
    ];
    const l = readLedger(slots, new Map([[4, 'emergency']]), 1000);
    expect(l.boxes.map((b) => [b.slot, b.theme, b.labelled])).toEqual([[0, 'rockets', false], [1, 'bulk', false], [2, 'bulk', false], [4, 'emergency', true]]);
    expect(l.loose).toEqual([{ slot: 3, name: 'diamond', count: 5 }]);
    expect(l.free).toBe(22);
    const d = vaultDiff(l, kit);
    expect(d.themes.map((t) => [t.theme, t.slot, t.short])).toEqual([['emergency', 4, 4 + 4 + 32 + 1 + 32], ['rockets', 0, 64], ['elytras', undefined, 1]]);
    expect(d.bulk).toEqual({ want: 3, empty: 1, full: 1, short: 2 });
    expect(vaultComplete(d)).toBe(false);
    expect(vaultLine(d, 1000 + 180_000)).toBe('vault: emergency 1/12 (no helmet, no chestplate, no leggings, ...), rockets 192/256, elytras missing, bulk 1/3 empty, 1 full; 22 slots of 27 free; 1 loose stack (read 3 min ago)');
    expect(vaultLine(vaultDiff(readLedger([], new Map(), 0), kit))).toBe('vault: my ender chest was never opened yet (it is read whenever I open one)');
  });
  it('the emergency box\'s needs: plain armour and tools by tier, filling food, throwaway blocks, a water bucket, torches', () => {
    const n = themeNeeds('emergency', kit);
    expect(n.map((x) => `${x.key} ${x.count}`)).toEqual(['helmet 1', 'chestplate 1', 'leggings 1', 'boots 1', 'sword 1', 'pickaxe 1', 'axe 1', 'shovel 1', 'food 32', 'blocks 64', 'water 1', 'torches 32']);
    expect(n[0]!.names[0]).toBe('netherite_helmet');
    expect(n[0]!.plain).toBe(true);
    const food = n.find((x) => x.key === 'food')!.names;
    expect(food).toContain('bread');
    expect(food).toContain('cooked_beef');
    expect(food).not.toContain('rotten_flesh');
    expect(food).not.toContain('golden_apple');
    expect(food).not.toContain('mushroom_stew');
    expect(themeNeeds('emergency', { ...kit, emergency: false })).toEqual([]);
  });
  it('the chore\'s next step: the emergency box first, a new box only with a free slot and a spare box, the bulk keeps a slot for each missing theme', () => {
    const empty = vaultDiff(readLedger(Array.from({ length: 27 }, () => null), new Map(), 1), kit);
    const all: VaultAvail = { have: () => 1000, spareBox: true };
    expect(nextVaultStep(empty, all).step).toEqual({ kind: 'make', theme: 'emergency' });
    // nothing of the emergency kit at home: the rockets
    const noGear: VaultAvail = { have: (names) => (names.includes('firework_rocket') ? 500 : 0), spareBox: true };
    expect(nextVaultStep(empty, noGear).step).toEqual({ kind: 'make', theme: 'rockets' });
    expect(nextVaultStep(empty, { ...all, spareBox: false })).toEqual({ why: 'no empty shulker box with no name to hand for the emergency box' });
    // 25 slots taken by loose stacks: two free, three theme boxes missing: the bulk waits
    const crowded = vaultDiff(readLedger([...Array.from({ length: 25 }, () => ({ name: 'stone', count: 64 })), null, null], new Map(), 1), kit);
    const none: VaultAvail = { have: () => 0, spareBox: true };
    expect(nextVaultStep(crowded, none).why).toBe('emergency: helmet, chestplate, leggings, boots, sword, pickaxe, axe, shovel, food, throwaway blocks, water bucket, torches not at home; rockets: not at home; elytras: spare elytras not at home; bulk: the free slots are kept for the 3 theme boxes still missing');
    // the theme boxes there and topped: bulk, at most the free slots
    const boxes = vaultDiff(readLedger([{ name: BOX, count: 1, box: { contents: { firework_rocket: 256 }, used: 4 } }, { name: BOX, count: 1, box: { contents: { elytra: 1 }, used: 1 } }], new Map(), 1), { ...kit, emergency: false });
    expect(nextVaultStep(boxes, all).step).toEqual({ kind: 'bulk', n: 3 });
    // a box there and short: topped up from its slot
    const short = vaultDiff(readLedger([{ name: BOX, count: 1, box: { contents: { firework_rocket: 64 }, used: 1 } }], new Map(), 1), { ...kit, emergency: false, elytras: 0, bulk: 0 });
    expect(nextVaultStep(short, all).step).toEqual({ kind: 'top', theme: 'rockets', slot: 0 });
    expect(nextVaultStep(vaultDiff(readLedger([{ name: BOX, count: 1, box: { contents: { firework_rocket: 256 }, used: 4 } }], new Map(), 1), { ...kit, emergency: false, elytras: 0, bulk: 0 }), all)).toEqual({ why: 'the vault holds the whole kit' });
  });
  it('the re-kit after a death: only with an emergency box holding something and the gear gone', () => {
    const l = readLedger([{ name: BOX, count: 1, box: { contents: { iron_helmet: 1, bread: 32 }, used: 2 } }], new Map([[0, 'emergency']]), 1);
    expect(rekitWhy(kit, l, [null, null, null, null], [])).toBeUndefined();
    expect(rekitWhy(kit, l, [item('iron_helmet', 1), null, null, null], [])).toBe('I still have my gear');
    expect(rekitWhy(kit, l, [null, null, null, null], [item('netherite_pickaxe', 1)])).toBe('I still have my gear');
    expect(rekitWhy({ emergency: false }, l, [], [])).toBe('no emergency box in the kit (vaultKit)');
    expect(rekitWhy(kit, readLedger([], new Map(), 1), [], [])).toBe('no emergency box in my ender vault');
    expect(rekitWhy(kit, readLedger([{ name: BOX, count: 1, box: { contents: {}, used: 0 } }], new Map([[0, 'emergency']]), 1), [], [])).toBe('the emergency box is empty');
  });
});

describe('the ledger in the ender memory', () => {
  it('every box with its contents from the NBT, the vault\'s labels kept in ender.json and dropped with the box', async () => {
    const slots = [item(BOX, 1), item('diamond', 5), item(BOX, 1)];
    const raws: unknown[] = [boxRaw([['firework_rocket', 64], ['firework_rocket', 64]]), undefined, boxRaw([])];
    const input = ledgerSlots(slots, (i) => raws[i]);
    expect(input[0]).toMatchObject({ name: BOX, count: 1, box: { contents: { firework_rocket: 128 }, used: 2 } });
    expect(input[1]!.box).toBeUndefined();
    expect(input[2]!.box).toEqual({ contents: {}, used: 0 });
    const dir = mkdtempSync(join(tmpdir(), 'vault-'));
    try {
      const m = new EnderMemory({ dir });
      m.setSlots(input, 1000);
      m.label(0, 'rockets');
      m.label(2, 'bulk');
      await m.flush();
      const again = new EnderMemory({ dir });
      expect(again.slots()[0]?.box).toEqual({ contents: { firework_rocket: 128 }, used: 2 });
      expect([...again.labels()]).toEqual([[0, 'rockets'], [2, 'bulk']]);
      again.setSlots([null, item('diamond', 5), item(BOX, 1)], 2000); // the rocket box taken out
      expect(again.labelOf(0)).toBeUndefined();
      expect(again.labelOf(2)).toBe('bulk');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- the vault's moves through the real EnderOps ---------------------------------------------------------------------

/** The bot at 0 0 0, an ender chest standing at 2 0 0 (home's); the inventory with its wire items; a box set down is a fake. */
function vaultWorld(o: { slots?: (ItemStack | null)[]; raws?: unknown[]; window?: (ItemStack | null)[]; wraws?: unknown[]; home?: Record<string, ItemStack[]>; kit?: string; mendingElytra?: boolean } = {}) {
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
  deps.holdArmour = () => {
    calls.push('armour held');
    return () => calls.push('armour free');
  };
  const ops = new VaultOps(deps);
  return { ops, ender, slots, praw, window, wraw, mem, calls, settings, home };
}

describe('the vault\'s moves', () => {
  it('the emergency box made: plain gear only (an enchanted helmet stays home), each kind gathered, the box filled, put in and labelled', async () => {
    const w = vaultWorld({
      slots: [item('netherite_pickaxe', 1, MENDING), null, item(BOX, 1)],
      raws: [undefined, undefined, boxRaw([])],
      home: {
        diamond_helmet: [item('diamond_helmet', 1, UNBREAKING)],
        iron_helmet: [item('iron_helmet', 1)],
        iron_chestplate: [item('iron_chestplate', 1)],
        iron_leggings: [item('iron_leggings', 1)],
        iron_boots: [item('iron_boots', 1)],
        iron_sword: [item('iron_sword', 1)],
        iron_pickaxe: [item('iron_pickaxe', 1)],
        iron_axe: [item('iron_axe', 1)],
        stone_shovel: [item('stone_shovel', 1)],
        bread: [item('bread', 64)],
        cobblestone: [item('cobblestone', 64), item('cobblestone', 64)],
        water_bucket: [item('water_bucket', 1)],
        torch: [item('torch', 64)],
      },
    });
    const d = w.ops.diff();
    expect(d.readAt).toBe(0);
    const step = nextVaultStep(d, { have: () => 1, spareBox: true }).step!;
    expect(step).toEqual({ kind: 'make', theme: 'emergency' });
    const p = await w.ops.fill(step, () => false);
    expect(p.why).toBeUndefined();
    expect(p.ok).toBe(true);
    expect(p.moved).toEqual({ iron_helmet: 1, iron_chestplate: 1, iron_leggings: 1, iron_boots: 1, iron_sword: 1, iron_pickaxe: 1, iron_axe: 1, stone_shovel: 1, bread: 32, cobblestone: 64, water_bucket: 1, torch: 32 });
    expect(w.calls).toContain('home diamond_helmet 0'); // read at the chest and refused (Unbreaking)
    expect(w.home.diamond_helmet).toHaveLength(1);
    const l = w.ops.ledger();
    expect(l.boxes).toHaveLength(1);
    expect(l.boxes[0]).toMatchObject({ theme: 'emergency', labelled: true });
    expect(w.mem.labelOf(l.boxes[0]!.slot)).toBe('emergency');
    expect(w.slots[0]?.name).toBe('netherite_pickaxe'); // the bot's own pickaxe never goes in
    // only what the box takes is gathered: nothing is left carried
    expect(p.left).toBeUndefined();
    expect(w.calls).toContain('home bread 32');
    expect(w.ops.diff().themes.find((t) => t.theme === 'emergency')!.short).toBe(0);
    // the automatic armour step is held from the first take to the end (worn on the way, the armour never reached the
    // box on bds-home), and only for the emergency box
    expect(w.calls[0]).toBe('armour held');
    expect(w.calls.at(-1)).toBe('armour free');
    expect(passWords(p)).toBe('made the emergency box (137 items)');
    expect(passWords({ ok: true, step: { kind: 'bulk', n: 2 }, moved: { 'empty shulker box': 2 } })).toBe('put in 2 empty boxes');
    expect(passWords({ ok: false, step: { kind: 'top', theme: 'rockets', slot: 3 }, moved: {}, why: 'no room' })).toBe('topping up the rockets box failed: no room');
  });
  it('the rocket box topped up: taken out of the ender chest, filled from home, back in with its label', async () => {
    const w = vaultWorld({ window: [item(BOX, 1)], wraws: [boxRaw([['firework_rocket', 64]])], home: { firework_rocket: [item('firework_rocket', 64), item('firework_rocket', 64), item('firework_rocket', 64), item('firework_rocket', 64)] }, kit: 'emergency off, elytras 0, bulk 0' });
    await w.ender.session(() => false, async () => true); // read once
    w.mem.label(0, 'rockets');
    const step = nextVaultStep(w.ops.diff(), { have: () => 256, spareBox: false }).step!;
    expect(step).toEqual({ kind: 'top', theme: 'rockets', slot: 0 });
    const p = await w.ops.fill(step, () => false);
    expect(p.ok).toBe(true);
    expect(p.moved).toEqual({ firework_rocket: 192 });
    expect(w.calls.filter((c) => c.startsWith('ender') || c.startsWith('box'))).toEqual(['ender out 1 undyed_shulker_box', 'box in {"firework_rocket":192}', 'ender in {"undyed_shulker_box":1}']);
    expect(w.ops.diff().themes[0]).toMatchObject({ theme: 'rockets', short: 0 });
    expect(vaultComplete(w.ops.diff())).toBe(true);
  });
  it('the bulk theme: the carried empty boxes with no name go in (never a named one, never the flight kit\'s)', async () => {
    const named = { ...item(BOX, 1), customName: 'ores' };
    const w = vaultWorld({ slots: [item(BOX, 1), item(BOX, 1), named], raws: [boxRaw([]), boxRaw([]), boxRaw([])], kit: 'emergency off, elytras 0, rockets 0, bulk 3' });
    const p = await w.ops.fill({ kind: 'bulk', n: 3 }, () => false);
    expect(p.ok).toBe(true);
    expect(p.moved).toEqual({ 'empty shulker box': 2 });
    expect(w.slots[2]).toMatchObject({ customName: 'ores' });
    expect(w.ops.diff().bulk).toEqual({ want: 3, empty: 2, full: 0, short: 1 });
  });
  it('takeFrom: rockets out of the rocket box for a flight, the box back in with its label', async () => {
    const w = vaultWorld({ window: [null, item(BOX, 1)], wraws: [undefined, boxRaw([['firework_rocket', 64], ['firework_rocket', 64], ['firework_rocket', 64]])] });
    await w.ender.session(() => false, async () => true);
    w.mem.label(1, 'rockets');
    const r = await w.ops.takeFrom('rockets', { names: ['firework_rocket'], want: 64 }, () => false);
    expect(r).toMatchObject({ ok: true, taken: { firework_rocket: 64 }, back: true });
    const b = w.ops.ledger().boxes.find((x) => x.theme === 'rockets')!;
    expect(b.contents).toEqual({ firework_rocket: 128 });
    expect(b.labelled).toBe(true);
  });
  it('takeFrom: the whole emergency box after a death; the empty box keeps its label for the next fill', async () => {
    const w = vaultWorld({ window: [item(BOX, 1)], wraws: [boxRaw([['iron_helmet', 1], ['iron_sword', 1], ['bread', 32]])] });
    await w.ender.session(() => false, async () => true);
    w.mem.label(0, 'emergency');
    const r = await w.ops.takeFrom('emergency', undefined, () => false, { needSilk: true });
    expect(r).toMatchObject({ ok: true, taken: { iron_helmet: 1, iron_sword: 1, bread: 32 }, back: true });
    const l = w.ops.ledger();
    expect(l.boxes[0]).toMatchObject({ theme: 'emergency', labelled: true, used: 0 });
  });
  it('swap: the full carried boxes in as bulk, one empty bulk box out, in one open', async () => {
    const w = vaultWorld({ slots: [item(BOX, 1), item('cobblestone', 64)], raws: [boxRaw(full('raw_iron'))], window: [item(BOX, 1)], wraws: [boxRaw([])] });
    await w.ender.session(() => false, async () => true);
    w.mem.label(0, 'bulk');
    const r = await w.ops.swap([0], true, () => false);
    expect(r).toMatchObject({ ok: true, put: 1, took: true });
    expect(w.calls.filter((c) => c.startsWith('open')).length).toBe(2); // the read, the swap
    const empty = w.slots.findIndex((s, i) => s?.name === BOX && shulkerSlotsUsed(w.praw[i]) === 0);
    expect(empty).toBeGreaterThanOrEqual(0);
    const l = w.ops.ledger();
    expect(l.boxes).toHaveLength(1);
    expect(l.boxes[0]).toMatchObject({ theme: 'bulk', labelled: true, used: 27 });
  });
  it('accepts: plain armour and tools only; a spare elytra half worn or more never, a Mending one only with vaultMendingElytra', () => {
    const w = vaultWorld();
    const [helmet] = themeNeeds('emergency', DEFAULT_VAULT_KIT);
    expect(w.ops.accepts(helmet!, item('iron_helmet', 1))).toBe(true);
    expect(w.ops.accepts(helmet!, item('iron_helmet', 1, UNBREAKING))).toBe(false);
    const [ely] = themeNeeds('elytras', DEFAULT_VAULT_KIT);
    expect(w.ops.accepts(ely!, item('elytra', 1, undefined, 10))).toBe(true);
    expect(w.ops.accepts(ely!, item('elytra', 1, undefined, 300))).toBe(false); // 132 of 432 left
    expect(w.ops.accepts(ely!, item('elytra', 1, MENDING, 0))).toBe(false);
    expect(vaultWorld({ mendingElytra: true }).ops.accepts(ely!, item('elytra', 1, MENDING, 0))).toBe(true);
  });
});

describe('the stash step: the vault swap before the loose ender step', () => {
  it('no carried box with room: the full box into the vault, an empty one out, then the box step fills it', async () => {
    const slots: (ItemStack | null)[] = [item(BOX, 1), item('diamond', 30), ...Array.from({ length: 34 }, () => item('cobblestone'))];
    const raws: unknown[] = [boxRaw(full('raw_iron'))];
    const calls: string[] = [];
    const skills: StashSkills = {
      goto: async () => ({ ok: true }),
      open: async () => ({ ok: false, reason: 'timeout' }),
      deposit: async () => ({ ok: true, moved: {}, total: 0, requests: 0, errors: 0 }),
      closeContainer: async () => true,
      place: async (_p, o) => {
        calls.push(`place ${String(o?.item)}`);
        return { ok: false, reason: 'rejected' };
      },
      dig: async () => ({ ok: true }),
      collect: async () => ({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 1, corrections: 0 }),
      cancel: () => undefined,
    };
    const settings = new RuntimeSettings();
    const stash = new Stash({ skills, inventory: { slots, rawItem: (_w, i) => raws[i], freeSlots: () => slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0) }, blockAt: (p) => (p.y < 0 ? STONE : AIR), position: () => ({ x: 0.5, y: 0, z: 0.5 }), settings });
    let empties = 1;
    stash.ender = { ready: () => true, room: () => 20, put: async () => ({ ok: false, moved: {} }) };
    stash.vault = {
      ready: () => true,
      empties: () => empties,
      room: () => 20,
      swap: async (fullSlots, takeEmpty) => {
        calls.push(`swap ${fullSlots.join(',')} ${String(takeEmpty)}`);
        for (const i of fullSlots) {
          slots[i] = null;
          raws[i] = undefined;
        }
        if (takeEmpty && empties > 0) {
          empties--;
          slots[0] = item(BOX, 1);
          raws[0] = boxRaw([]);
        }
        return { ok: true, put: fullSlots.length, took: takeEmpty, where: { x: 1, y: 0, z: 0 }, pickedUp: true };
      },
    };
    await stash.ifFull({ label: 'mine', wanted: (n) => n === 'diamond' });
    expect(calls[0]).toBe('swap 0 true');
    expect(calls[1]).toBe(`place ${BOX}`); // the empty one set down for the produce
    expect(stash.attempts[0]!.steps.map((s) => s.kind).slice(0, 2)).toEqual(['vault', 'shulker']);
    expect(stash.stats.vault).toBe(1);
    expect(stash.attempts[0]!.steps.some((s) => s.kind === 'ender')).toBe(false);
  });
});

// ---- the Silk Touch pickaxe ------------------------------------------------------------------------------------------

describe('the Silk Touch pickaxe', () => {
  it('a Silk Touch book, a pickaxe it may go on, the stock by the chest memory', () => {
    expect(isSilkBook(item('enchanted_book', 1, SILK))).toBe(true);
    expect(isSilkBook(item('enchanted_book', 1, MENDING))).toBe(false);
    expect(silkBaseOk(item('diamond_pickaxe', 1))).toBe(true);
    expect(silkBaseOk(item('diamond_pickaxe', 1, UNBREAKING))).toBe(true);
    expect(silkBaseOk(item('diamond_pickaxe', 1, FORTUNE))).toBe(false);
    expect(silkBaseOk(item('netherite_pickaxe', 1))).toBe(false);
    const recs = [rec(1, { enchanted_book: 9 }, { silk: {} }), rec(2, { enchanted_book: 23 }), rec(3, { enchanted_book: 5, diamond_pickaxe: 3 }, { silk: { enchanted_book: 2 } }), rec(4, { iron_block: 10, iron_ingot: 4 })];
    expect(silkStock(recs)).toEqual({ books: 2, unread: 23, picks: 3, iron: 94, stored: 0 }); // (Track RF42: `stored`, none here)
    expect(noSilkThere(recs[0]!)).toBe(true);
    expect(noSilkThere(recs[1]!)).toBe(false); // not read for Silk Touch yet
    expect(silkLine(false, { books: 0, unread: 71, picks: 3, iron: 0 })).toBe('Silk Touch pickaxe: none; no Silk Touch book known at home (71 books not read yet: !get silk_touch_pickaxe reads them)');
    expect(silkLine(false, { books: 2, unread: 0, picks: 3, iron: 0 })).toBe('Silk Touch pickaxe: none; 2 Silk Touch books at home (!get silk_touch_pickaxe)');
    expect(silkLine(true, { books: 0, unread: 0, picks: 0, iron: 0 })).toBe('Silk Touch pickaxe: carried');
  });

  const silkWorld = (o: { recs: ChestRecord[]; level?: number; anvil?: Vec3 | undefined; homeItems: ItemStack[]; useOk?: boolean; carried?: (ItemStack | null)[] }) => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, (_, i) => o.carried?.[i] ?? null);
    const calls: string[] = [];
    let level = o.level ?? 30;
    const d: SilkDeps = {
      inventory: { slots },
      records: () => o.recs,
      level: () => level,
      take: async (name, pick) => {
        const cands = o.homeItems.filter((s) => s.name === name && pick.accept(s)).sort((a, b) => (pick.rank?.(b) ?? 0) - (pick.rank?.(a) ?? 0));
        calls.push(`take ${name} ${cands.length}`);
        if (!cands[0]) return { why: 'the chests at home gave none (the 1 there does not fit)' };
        o.homeItems.splice(o.homeItems.indexOf(cands[0]), 1);
        const to = slots.findIndex((x, i) => !x && i >= 9);
        slots[to] = cands[0];
        return { slot: to };
      },
      anvil: () => ('anvil' in o ? o.anvil : { x: 5, y: 0, z: 5 }),
      walkTo: async (p) => {
        calls.push(`walk ${key(p)}`);
        return { ok: true };
      },
      inReach: () => calls.some((c) => c.startsWith('walk')),
      use: async (_at, u, predict) => {
        calls.push(`anvil ${u.input} + ${u.material?.slot ?? '-'}`);
        if (o.useOk === false) return { ok: false, slot: u.input, reason: 'refused' };
        const t = predict(slots[u.input]!);
        slots[u.input] = t;
        slots[u.material!.slot] = null;
        const before = level;
        level -= 4;
        return { ok: true, slot: u.input, item: t, levelsBefore: before, levelsAfter: level };
      },
    };
    return { d, slots, calls };
  };

  it('a Silk Touch book on a plain diamond pickaxe at the anvil for 4 levels; the book of the lowest penalty, the pickaxe with the fewest enchantments', async () => {
    const homeItems = [item('enchanted_book', 1, MENDING), { ...item('enchanted_book', 1, SILK), repairCost: 3 }, item('enchanted_book', 1, SILK), item('diamond_pickaxe', 1, FORTUNE), item('diamond_pickaxe', 1, UNBREAKING), item('diamond_pickaxe', 1)];
    const w = silkWorld({ recs: [rec(1, { enchanted_book: 3, diamond_pickaxe: 3 })], homeItems, carried: [item('netherite_pickaxe', 1, MENDING)] });
    const r = await makeSilkPickaxe(w.d, () => false);
    expect(r.ok).toBe(true);
    expect(r.line).toBe('get silk_touch_pickaxe: made one: a diamond pickaxe with Silk Touch for 4 levels at the anvil at 5 0 5 (slot 10); it picks my ender chest up again');
    expect(w.slots[10]).toMatchObject({ name: 'diamond_pickaxe', enchants: SILK });
    expect(w.slots[0]?.name).toBe('netherite_pickaxe'); // the bot's own pickaxe never goes on the anvil
    expect(homeItems.map((s) => `${s.name} ${(s.enchants ?? []).map((e) => e.id).join('.')} ${s.repairCost ?? 0}`)).toEqual(['enchanted_book 26 0', 'enchanted_book 16 3', 'diamond_pickaxe 18 0', 'diamond_pickaxe 17 0']);
    expect(r.op?.cost).toBe(4);
  });
  it('refused before anything moves: no book there, too few levels, no anvil and too little iron', () => {
    const none = silkWorld({ recs: [rec(1, { enchanted_book: 9, diamond_pickaxe: 1 }, { silk: {} })], homeItems: [] });
    expect(silkPrecheck(none.d)?.line).toBe('get silk_touch_pickaxe: no Silk Touch book at home (the 9 enchanted books there have none; !get silk_touch_pickaxe makes one at an enchanting table)'); // Track RF36: the books read said so
    expect(silkPrecheck(silkWorld({ recs: [rec(1, { diamond_pickaxe: 1 }, { silk: {} })], homeItems: [] }).d)?.line).toBe('get silk_touch_pickaxe: no Silk Touch book in the chests at home (!get silk_touch_pickaxe makes one at an enchanting table)');
    const low = silkWorld({ recs: [rec(1, { enchanted_book: 1, diamond_pickaxe: 1 })], homeItems: [], level: 3 });
    expect(silkPrecheck(low.d)?.line).toBe('get silk_touch_pickaxe: the book costs 4 levels at the anvil and I have 3');
    const noAnvil = silkWorld({ recs: [rec(1, { enchanted_book: 1, diamond_pickaxe: 1, iron_ingot: 40 })], homeItems: [], anvil: undefined });
    expect(silkPrecheck({ ...noAnvil.d, makeAnvil: async () => ({ why: 'x' }) })?.line).toBe('get silk_touch_pickaxe: no anvil by home, and 40 iron (ingots\' worth) at home is short of the 62 I make one from');
    expect(silkPrecheck({ ...noAnvil.d, records: () => [rec(1, { enchanted_book: 1, diamond_pickaxe: 1, iron_block: 7 })], makeAnvil: async () => ({ why: 'x' }) })).toBeUndefined();
    const has = silkWorld({ recs: [], homeItems: [], carried: [item('diamond_pickaxe', 1, SILK)] });
    expect(silkPrecheck(has.d)).toMatchObject({ ok: true, slot: 0 });
  });
  it('no anvil by home with iron in plenty: one made, used and picked up again', async () => {
    const w = silkWorld({ recs: [rec(1, { enchanted_book: 1, diamond_pickaxe: 1, iron_block: 9 })], homeItems: [item('enchanted_book', 1, SILK), item('diamond_pickaxe', 1)], anvil: undefined });
    const r = await makeSilkPickaxe({ ...w.d, makeAnvil: async () => ({ at: { x: 1, y: 0, z: 0 } }), pickUpAnvil: async () => undefined }, () => false);
    expect(r.ok).toBe(true);
    expect(r.line).toMatch(/at the anvil at 1 0 0 \(slot \d+\); it picks my ender chest up again; the anvil I made is picked up again$/);
  });
  it('a Silk Touch tool is the last choice of those that harvest a block; the hotbar pull ranks it last', () => {
    const silkPick = item('diamond_pickaxe', 1, SILK);
    expect(chooseTool('stone', [silkPick, item('iron_pickaxe', 1)], 0)?.slot).toBe(1); // slower, but stone drops cobblestone
    expect(chooseTool('diamond_ore', [silkPick, item('iron_pickaxe', 1)], 0)?.slot).toBe(1);
    expect(chooseTool('stone', [silkPick, null], 1)?.slot).toBe(0); // the only pickaxe: used
    const score = digToolScore('stone');
    expect(score(item('stone_pickaxe', 1))).toBeGreaterThan(score(silkPick));
  });
  it('!get silk_touch_pickaxe goes to the job, before the item lookup', () => {
    const c = new GetController({ dispatch: () => undefined, processes: { userProcesses: () => [], find: () => [], stop: () => true } });
    const asked: string[] = [];
    c.silkPickaxe = () => {
      asked.push('silk');
      return { error: 'get silk_touch_pickaxe: no Silk Touch book at home' };
    };
    const replies: string[] = [];
    const line = { sender: { name: 'Owner', xuid: '1' }, text: '!get silk_touch_pickaxe' } as unknown as Parameters<GetController['run']>[0];
    c.run(line, ['silk_touch_pickaxe'], (m) => replies.push(m));
    c.run(line, ['silk', 'pickaxe'], (m) => replies.push(m));
    expect(asked).toEqual(['silk', 'silk']);
    expect(replies).toEqual(['get silk_touch_pickaxe: no Silk Touch book at home', 'get silk_touch_pickaxe: no Silk Touch book at home']);
  });
});

// ---- the chore -------------------------------------------------------------------------------------------------------

describe('the vault chore', () => {
  const fakeWork = (o: { diffs: ReturnType<typeof vaultDiff>[]; why?: string; silkDue?: boolean }) => {
    const calls: string[] = [];
    let i = 0;
    const w: VaultWork = {
      diff: () => o.diffs[Math.min(i, o.diffs.length - 1)]!,
      avail: () => ({ have: () => 100, spareBox: true }),
      enderWhy: () => o.why,
      read: async () => {
        calls.push('read');
        i++;
        return { ok: true };
      },
      fill: async (step) => {
        calls.push(`fill ${step.kind} ${'theme' in step ? step.theme : step.n}`);
        i++;
        return { ok: true, step, moved: { bread: 32 } };
      },
      silkDue: () => o.silkDue ?? false,
      silk: async () => {
        calls.push('silk');
        return { ok: true, line: 'get silk_touch_pickaxe: made one' };
      },
    };
    return { w, calls };
  };
  const kit = { ...DEFAULT_VAULT_KIT, rockets: 0, elytras: 0, bulk: 0 };
  const empty = vaultDiff(readLedger([], new Map(), 0), kit);
  const read = vaultDiff(readLedger([], new Map(), 1), kit);
  const done = vaultDiff(readLedger([{ name: BOX, count: 1, box: { contents: { netherite_helmet: 1, netherite_chestplate: 1, netherite_leggings: 1, netherite_boots: 1, iron_sword: 1, iron_pickaxe: 1, iron_axe: 1, iron_shovel: 1, bread: 32, cobblestone: 64, water_bucket: 1, torch: 32 }, used: 12 } }], new Map(), 1), kit);
  it('runVault: the first open reads the ledger, the Silk Touch job once, then the steps until the kit is complete', async () => {
    const f = fakeWork({ diffs: [empty, read, done], silkDue: true }); // (the read gives the ledger, the step completes it)
    const r = await runVault(f.w, () => false, 5, { silk: true });
    expect(f.calls).toEqual(['read', 'silk', 'fill make emergency']);
    expect(r).toMatchObject({ read: true, silk: 'get silk_touch_pickaxe: made one', why: 'the vault holds the whole kit' });
    const no = await runVault(fakeWork({ diffs: [read], why: 'I carry no ender chest and know none near (!get ender_chest makes one)' }).w, () => false, 5);
    expect(no.why).toBe('I carry no ender chest and know none near (!get ender_chest makes one)');
  });
  it('the chore: off by default; on, at home by day with nothing running it starts; the kit complete, it waits', () => {
    const settings = new RuntimeSettings();
    let t = 1_000_000;
    const mk = (work: VaultWork, at: Vec3) => new VaultChore({ settings, processes: { userProcesses: () => [] }, work, home: () => ({ x: 0, y: 0, z: 0 }), position: () => at, isDay: () => true, threat: () => undefined, cancel: () => undefined, now: () => t });
    const c = mk(fakeWork({ diffs: [read] }).w, { x: 1, y: 0, z: 1 });
    expect(c.wants()).toBe(false); // autoVault off
    settings.set('autoVault', true);
    t += 10_000;
    expect(c.wants()).toBe(true);
    const away = mk(fakeWork({ diffs: [read] }).w, { x: 500, y: 0, z: 1 });
    expect(away.wants()).toBe(false);
    expect(away.lastWhy).toMatch(/^not here: /);
    const complete = mk(fakeWork({ diffs: [done] }).w, { x: 1, y: 0, z: 1 });
    t += 10_000;
    expect(complete.wants()).toBe(false);
    expect(complete.lastWhy).toBe('the vault holds the whole kit');
  });
});

describe('the panel\'s card', () => {
  it('per theme the kit against the box, the bulk, the Silk Touch line and the chore', () => {
    const d = vaultDiff(readLedger([{ name: BOX, count: 1, box: { contents: { firework_rocket: 192 }, used: 3 } }], new Map(), 5), DEFAULT_VAULT_KIT);
    const c = vaultCard(d, 'Silk Touch pickaxe: carried', false, '');
    expect(c.themes.map((t) => [t.theme, t.have, t.want, t.box])).toEqual([['emergency', 0, 137, false], ['rockets', 192, 256, true], ['elytras', 0, 1, false]]);
    expect(c.themes[1]!.short).toEqual(['64 rockets']);
    expect(c.bulk).toEqual({ empty: 0, want: 3, full: 0 });
    expect(c).toMatchObject({ readAt: 5, free: 26, silk: 'Silk Touch pickaxe: carried', auto: false });
  });
});
