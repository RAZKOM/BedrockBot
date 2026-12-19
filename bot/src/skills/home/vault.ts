// Track EV1 (decision 0176, docs/home.md "The ender vault", docs/dev/home.md "The ender vault"): the bot's ender chest
// as its vault. Pure: the ledger, the target kit, the difference and the chore's next step.
//
//   layout   the 27 ender slots hold shulker boxes, one a theme: `rockets` (a box of rockets the flight kit refills
//            from), `emergency` (a full armour set, a sword, a pickaxe, an axe, a shovel, food, throwaway blocks, a water
//            bucket and torches: the re-kit after a death), `elytras` (spare elytras; a Mending one only with
//            `vaultMendingElytra`), and `bulk` (empty boxes jobs swap for their full ones, and the full ones they left).
//            Loose items (`!put ... in ender`, the stash step's ender step with no box to swap) are said apart.
//   ledger   the ender memory's slots (world/cache/ender.ts: every box and its contents from its NBT, read on every
//            open) and its labels (the theme the vault's own moves gave a box). A box with no label takes the theme its
//            contents say (only rockets, only elytras, the emergency kit's items, else bulk); a second box of a theme
//            counts as bulk.
//   kit      the target (skills/home/vault-kit.ts, the `vaultKit` setting): what each theme's box should hold.
//   diff     per theme, what its box lacks; per need, how many; the bulk empties against the kit.
//   chore    nextVaultStep: the emergency box first, then the rockets, the elytras, the bulk empties; a step only when
//            something for it is to hand (the home stock the vault may take, the bot's surplus) and the vault has room
//            for it (a slot kept for each theme box still missing).
import { isShulkerBox } from '../container/chest.ts';
import type { ChestRecord } from '../../world/cache/chests.ts';
import { FOODS } from '../survival/eat.ts';
import { THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import { ENDER_SIZE, type EnderSlot } from '../../world/cache/ender.ts';
import { plural } from '../../chat/style.ts';
import type { VaultKit } from './vault-kit.ts';

export type VaultTheme = 'rockets' | 'emergency' | 'elytras' | 'bulk';
/** The themes with a box of their own, in the chore's order (bulk last). */
export const BOX_THEMES: readonly Exclude<VaultTheme, 'bulk'>[] = ['emergency', 'rockets', 'elytras'];
export const ALL_THEMES: readonly VaultTheme[] = [...BOX_THEMES, 'bulk'];

export const ROCKET = 'firework_rocket';
export const ELYTRA = 'elytra';
export const WATER_BUCKET = 'water_bucket';
export const TORCH = 'torch';
export const ARMOUR_PARTS = ['helmet', 'chestplate', 'leggings', 'boots'] as const;
export const TOOL_PARTS = ['sword', 'pickaxe', 'axe', 'shovel'] as const;
/** Armour by tier, the best first (the emergency box takes the best plain set the home has). */
export const ARMOUR_TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather'] as const;
export const TOOL_TIERS = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'] as const;
/** The foods the emergency box takes: filling (5 or more), stacking to 64, never bad, risky or precious; the best first. */
export const EMERGENCY_FOODS: readonly string[] = Object.entries(FOODS)
  .filter(([n, f]) => f.nutrition >= 5 && !f.bad && !f.risky && !f.precious && !/_(stew|soup)$/.test(n) && n !== 'honey_bottle')
  .sort((a, b) => b[1].nutrition + b[1].saturation - (a[1].nutrition + a[1].saturation))
  .map(([n]) => n);

const bare = (n: string): string => n.replace(/^minecraft:/, '');

/** One thing a theme's box should hold: any of `names` (the preferred first), `count` of them. */
export interface KitNeed {
  key: string;
  /** The owner's word (`helmet`, `food`, `rockets`). */
  word: string;
  count: number;
  names: readonly string[];
  /** Plain items only (armour and tools: the owner's enchanted gear stays in the chests). */
  plain?: boolean;
}

/** What each theme's box should hold for this kit (bulk: nothing, its boxes are empty). */
export function themeNeeds(theme: VaultTheme, kit: Readonly<VaultKit>): KitNeed[] {
  switch (theme) {
    case 'rockets':
      return kit.rockets > 0 ? [{ key: 'rockets', word: 'rockets', count: kit.rockets, names: [ROCKET] }] : [];
    case 'elytras':
      return kit.elytras > 0 ? [{ key: 'elytras', word: 'spare elytras', count: kit.elytras, names: [ELYTRA] }] : [];
    case 'emergency': {
      if (!kit.emergency) return [];
      const out: KitNeed[] = [
        ...ARMOUR_PARTS.map((p) => ({ key: p, word: p, count: 1, names: ARMOUR_TIERS.map((t) => `${t}_${p}`), plain: true })),
        ...TOOL_PARTS.map((p) => ({ key: p, word: p, count: 1, names: TOOL_TIERS.map((t) => `${t}_${p}`), plain: true })),
      ];
      if (kit.food > 0) out.push({ key: 'food', word: 'food', count: kit.food, names: EMERGENCY_FOODS });
      if (kit.blocks > 0) out.push({ key: 'blocks', word: 'throwaway blocks', count: kit.blocks, names: THROWAWAY_BLOCKS });
      out.push({ key: 'water', word: 'water bucket', count: 1, names: [WATER_BUCKET] });
      if (kit.torches > 0) out.push({ key: 'torches', word: 'torches', count: kit.torches, names: [TORCH] });
      return out;
    }
    default:
      return [];
  }
}

/** Every item name some theme of the kit names (the only items the vault ever takes out of the owner's chests). */
export function kitNames(kit: Readonly<VaultKit>): Set<string> {
  return new Set(BOX_THEMES.flatMap((t) => themeNeeds(t, kit).flatMap((n) => n.names)));
}

/** The theme a box's contents say (a box with no label). */
export function themeOf(contents: Readonly<Record<string, number>>): VaultTheme {
  const keys = Object.entries(contents)
    .filter(([, v]) => v > 0)
    .map(([k]) => bare(k));
  if (keys.length === 0) return 'bulk';
  if (keys.every((k) => k === ROCKET)) return 'rockets';
  if (keys.every((k) => k === ELYTRA)) return 'elytras';
  const emergency = new Set(themeNeeds('emergency', { rockets: 0, elytras: 0, emergency: true, food: 1, blocks: 1, torches: 1, bulk: 0 }).flatMap((n) => n.names));
  const gear = keys.some((k) => /_(helmet|chestplate|leggings|boots|sword|pickaxe|axe|shovel)$/.test(k) || k === WATER_BUCKET);
  return gear && keys.every((k) => emergency.has(k)) ? 'emergency' : 'bulk';
}

/** A box in the vault. */
export interface VaultBox {
  slot: number;
  theme: VaultTheme;
  /** The box's item name (`undyed_shulker_box`). */
  name: string;
  contents: Record<string, number>;
  /** Its slots holding something (27: full). */
  used: number;
  /** The vault's own label (else the theme came from its contents). */
  labelled: boolean;
  customName?: string;
}

export interface VaultLedger {
  /** Wall-clock ms the ender chest was last read (0: never). */
  readAt: number;
  boxes: VaultBox[];
  /** Loose items (no box) by slot. */
  loose: { slot: number; name: string; count: number }[];
  /** Free ender slots. */
  free: number;
}

/** The ledger from the ender memory's slots and labels. */
export function readLedger(slots: readonly (EnderSlot | null)[], labels: ReadonlyMap<number, string>, readAt: number): VaultLedger {
  const boxes: VaultBox[] = [];
  const loose: VaultLedger['loose'] = [];
  let used = 0;
  slots.slice(0, ENDER_SIZE).forEach((s, i) => {
    if (!s || s.count <= 0) return;
    used++;
    if (!isShulkerBox(s.name)) {
      loose.push({ slot: i, name: bare(s.name), count: s.count });
      return;
    }
    const contents = { ...(s.box?.contents ?? {}) };
    const label = labels.get(i);
    const theme = (ALL_THEMES as readonly string[]).includes(label ?? '') ? (label as VaultTheme) : themeOf(contents);
    boxes.push({ slot: i, theme, name: bare(s.name), contents, used: s.box?.used ?? 0, labelled: label !== undefined, ...(s.customName ? { customName: s.customName } : {}) });
  });
  // one box a theme: the labelled one first, else the first whose contents say it; the rest are bulk
  for (const t of BOX_THEMES) {
    const of = boxes.filter((b) => b.theme === t);
    const keep = of.find((b) => b.labelled) ?? of[0];
    for (const b of of) if (b !== keep) b.theme = 'bulk';
  }
  return { readAt, boxes, loose, free: readAt > 0 ? ENDER_SIZE - used : ENDER_SIZE };
}

/** The theme's box (undefined: none in the vault). */
export function themeBox(l: VaultLedger, theme: Exclude<VaultTheme, 'bulk'>): VaultBox | undefined {
  return l.boxes.find((b) => b.theme === theme);
}

/** Of `names`, how many `contents` holds. */
export function countIn(contents: Readonly<Record<string, number>>, names: readonly string[]): number {
  let n = 0;
  for (const [k, v] of Object.entries(contents)) if (names.includes(bare(k))) n += v;
  return n;
}

export interface NeedDiff {
  need: KitNeed;
  have: number;
  short: number;
}

export interface ThemeDiff {
  theme: Exclude<VaultTheme, 'bulk'>;
  /** The box's ender slot (undefined: no box yet). */
  slot?: number;
  needs: NeedDiff[];
  /** Items short in all. */
  short: number;
}

export interface VaultDiff {
  readAt: number;
  themes: ThemeDiff[];
  bulk: { want: number; empty: number; full: number; short: number };
  free: number;
  loose: VaultLedger['loose'];
}

/** The kit against the ledger. */
export function vaultDiff(l: VaultLedger, kit: Readonly<VaultKit>): VaultDiff {
  const themes: ThemeDiff[] = [];
  for (const t of BOX_THEMES) {
    const needs = themeNeeds(t, kit);
    if (!needs.length) continue;
    const box = themeBox(l, t);
    const diffs = needs.map((need) => {
      const have = box ? countIn(box.contents, need.names) : 0;
      return { need, have, short: Math.max(0, need.count - have) };
    });
    themes.push({ theme: t, ...(box ? { slot: box.slot } : {}), needs: diffs, short: diffs.reduce((a, x) => a + x.short, 0) });
  }
  const bulk = l.boxes.filter((b) => b.theme === 'bulk');
  const empty = bulk.filter((b) => b.used === 0 && countIn(b.contents, Object.keys(b.contents)) === 0).length;
  return { readAt: l.readAt, themes, bulk: { want: kit.bulk, empty, full: bulk.length - empty, short: Math.max(0, kit.bulk - empty) }, free: l.free, loose: l.loose };
}

/** The whole kit is there. */
export function vaultComplete(d: VaultDiff): boolean {
  return d.themes.every((t) => t.slot !== undefined && t.short === 0) && d.bulk.short === 0;
}

// ---- Track RF36: what the fill may take --------------------------------------------------------------------------

/**
 * Of `name`, what a chest's read says it holds that the vault may take: `plain`, not its loose enchanted ones (a read
 * from before the count was kept counts them all).
 */
export function takeableIn(r: Pick<ChestRecord, 'contents' | 'enchanted'>, name: string, plain: boolean): number {
  return Math.max(0, (r.contents[name] ?? 0) - (plain ? (r.enchanted?.[name] ?? 0) : 0));
}

/** The fill does not open this chest for `name`: its read (with the enchanted count) says none it may take is there. */
export function noneToTake(r: Pick<ChestRecord, 'contents' | 'enchanted' | 'readAt'>, name: string, plain: boolean): boolean {
  return plain && r.readAt > 0 && r.enchanted !== undefined && takeableIn(r, name, true) <= 0;
}

/**
 * Of the food `name`, how many the bot may give the vault: what it carries over its own food keep (`keep` hunger
 * points over every food it carries; `planned`: what the pass takes of its own already, by name), never under it.
 */
export function foodSurplus(carried: readonly { name: string; count: number }[], name: string, keep: number, planned?: ReadonlyMap<string, number>): number {
  const f = FOODS[name];
  if (!f || f.bad || f.nutrition <= 0) return 0;
  const points = (n: string, c: number): number => {
    const g = FOODS[n];
    return g && !g.bad ? g.nutrition * c : 0;
  };
  const have = carried.reduce((a, s) => a + points(bare(s.name), s.count), 0);
  const taken = [...(planned ?? [])].reduce((a, [n, c]) => a + points(n, c), 0);
  const mine = carried.reduce((a, s) => a + (bare(s.name) === name ? s.count : 0), 0) - (planned?.get(name) ?? 0);
  const over = have - taken - keep;
  return over <= 0 || mine <= 0 ? 0 : Math.min(mine, Math.floor(over / f.nutrition));
}

// ---- the chore's next step -----------------------------------------------------------------------------------------

/** What the vault may still take now. */
export interface VaultAvail {
  /** Of `names`, how many the vault may take now (the home chests' stock it may use, and the bot's own surplus). */
  have(names: readonly string[], plain?: boolean): number;
  /** An empty box with no name to hand (carried, or in a chest at home). */
  spareBox: boolean;
  /**
   * Track RF36: of `names`, how many the chests at home hold in shulker boxes only (the vault takes loose stacks, never
   * out of the owner's boxes): a need with none loose and some boxed is said `only in boxes at home`.
   */
  boxed?(names: readonly string[]): number;
  /**
   * Track RF42: of `names`, how many the chests at home hold loose with an enchantment (a plain need takes none of them): a
   * plain need with none to take and some enchanted is said `only enchanted at home` (Realm check 40: `leggings, boots not
   * at home` with 5 diamond leggings and 6 boots there, all enchanted).
   */
  enchanted?(names: readonly string[]): number;
  /**
   * Track RF47: why none of `names` can be made now (rockets: crafted from the loose stock at home; `paper: none at
   * home`), undefined when the theme makes none of them; `have` counts what can be made.
   */
  makeWhy?(names: readonly string[]): string | undefined;
}

export type VaultStep =
  | { kind: 'make'; theme: Exclude<VaultTheme, 'bulk'> }
  | { kind: 'top'; theme: Exclude<VaultTheme, 'bulk'>; slot: number }
  | { kind: 'bulk'; n: number };

/** The items one step would put in: per need, how many (at most what is to hand). */
export function stepTake(t: ThemeDiff, a: Pick<VaultAvail, 'have'>): { need: KitNeed; take: number }[] {
  return t.needs.filter((n) => n.short > 0).map((n) => ({ need: n.need, take: Math.min(n.short, a.have(n.need.names, n.need.plain)) })).filter((x) => x.take > 0);
}

/**
 * The chore's next step, or why none (see the file comment). A box for a missing theme needs a free ender slot and a
 * spare box; the bulk empties go in only while a slot is left for every theme box still missing.
 */
export function nextVaultStep(d: VaultDiff, a: VaultAvail): { step?: VaultStep; why: string } {
  const missing = d.themes.filter((t) => t.slot === undefined).length;
  const shortWhy: string[] = [];
  for (const t of d.themes) {
    if (t.short === 0) continue;
    const take = stepTake(t, a);
    if (!take.length) {
      // Track RF36: `rockets: only in boxes at home` (the owner's boxes are never opened for the vault), else `not at home`
      const short = t.needs.filter((n) => n.short > 0);
      const inBoxes = short.filter((n) => (a.boxed?.(n.need.names) ?? 0) > 0);
      const enchanted = short.filter((n) => !inBoxes.includes(n) && n.need.plain === true && (a.enchanted?.(n.need.names) ?? 0) > 0);
      const none = short.filter((n) => !inBoxes.includes(n) && !enchanted.includes(n));
      const words = (ns: readonly NeedDiff[]): string => (ns.length === 1 && ns[0]!.need.word === t.theme ? '' : `${ns.map((n) => n.need.word).join(', ')} `);
      if (none.length) shortWhy.push(`${t.theme}: ${words(none)}not at home`);
      if (enchanted.length) shortWhy.push(`${t.theme}: ${words(enchanted)}only enchanted at home (the box takes plain ones)`);
      if (inBoxes.length) shortWhy.push(`${t.theme}: ${words(inBoxes)}only in boxes at home`);
      // Track RF47: and why it makes none (rockets: `rockets: only in boxes at home, none to make (paper: none at home)`)
      const makes = short.flatMap((n) => {
        const w = a.makeWhy?.(n.need.names);
        return w ? [w] : [];
      });
      if (makes.length) {
        const k = shortWhy.length - 1;
        const tail = `none to make (${makes.join('; ')})`;
        if (k >= 0 && shortWhy[k]!.startsWith(`${t.theme}: `)) shortWhy[k] = `${shortWhy[k]}, ${tail}`;
        else shortWhy.push(`${t.theme}: ${tail}`);
      }
      continue;
    }
    if (t.slot !== undefined) return { step: { kind: 'top', theme: t.theme, slot: t.slot }, why: '' };
    if (d.free <= 0) return { why: `my ender chest has no free slot for the ${t.theme} box` };
    if (!a.spareBox) return { why: `no empty shulker box with no name to hand for the ${t.theme} box` };
    return { step: { kind: 'make', theme: t.theme }, why: '' };
  }
  if (d.bulk.short > 0) {
    const room = d.free - missing;
    if (room <= 0) shortWhy.push(missing ? `bulk: the free slots are kept for the ${plural(missing, 'theme box', 'theme boxes')} still missing` : 'bulk: my ender chest is full');
    else if (!a.spareBox) shortWhy.push('bulk: no empty shulker box with no name to hand');
    else return { step: { kind: 'bulk', n: Math.min(d.bulk.short, room) }, why: '' };
  }
  return { why: shortWhy.length ? shortWhy.join('; ') : 'the vault holds the whole kit' };
}

// ---- the re-kit after a death --------------------------------------------------------------------------------------

/**
 * Why the re-kit after a death does not run (undefined: it does): the kit has no emergency box, the vault holds none or
 * an empty one, or the death took nothing (armour worn, or a sword, pickaxe or axe carried: keepInventory).
 */
export function rekitWhy(kit: Pick<VaultKit, 'emergency'>, l: VaultLedger, worn: readonly unknown[], slots: readonly ({ name: string; count: number } | null | undefined)[]): string | undefined {
  if (!kit.emergency) return 'no emergency box in the kit (vaultKit)';
  const b = themeBox(l, 'emergency');
  if (!b) return 'no emergency box in my ender vault';
  if (!Object.values(b.contents).some((v) => v > 0)) return 'the emergency box is empty';
  if (worn.some((w) => !!w) || slots.slice(0, 36).some((s) => !!s && s.count > 0 && /_(sword|pickaxe|axe)$/.test(bare(s.name)))) return 'I still have my gear';
  return undefined;
}

/** Track RF36: what the re-kit takes out of the emergency box (`only` undefined: all of it), or why it does not run. */
export interface RekitPlan {
  only?: { names: string[]; want: number };
  /** The parts it fills (a partial re-kit). */
  parts?: string[];
  why?: string;
}

/** Track RF36: a partial re-kit takes every piece of a part the box holds (it holds one of each). */
const REKIT_ALL = 999;

/**
 * Track RF36: the re-kit after a death. A bare bot (no armour worn, no sword, pickaxe or axe carried) takes the whole
 * box, as `rekitWhy`. One that got some of its things back (its own drops picked up) takes what it carried before the
 * death (`before`) and lacks now: each armour part neither worn nor carried, each tool part not carried, food when it
 * carries none; with no `before` (nothing dropped: keepInventory) or nothing lacking, `I still have my gear`.
 */
export function rekitPlan(kit: Pick<VaultKit, 'emergency'>, l: VaultLedger, worn: readonly ({ name: string } | null | undefined)[], slots: readonly ({ name: string; count: number } | null | undefined)[], before?: readonly { name: string }[]): RekitPlan {
  if (!kit.emergency) return { why: 'no emergency box in the kit (vaultKit)' };
  const has = (names: readonly string[], part: string): boolean => names.some((n) => bare(n).endsWith(`_${part}`));
  const wornNames = worn.flatMap((w) => (w ? [w.name] : []));
  const carried = slots.slice(0, 36).flatMap((s) => (s && s.count > 0 ? [s.name] : []));
  const isBare = wornNames.length === 0 && !carried.some((n) => /_(sword|pickaxe|axe)$/.test(bare(n)));
  // what it lacks of what it carried before the death (a bare bot: the whole box)
  const parts: string[] = [];
  if (!isBare) {
    const had = (before ?? []).map((x) => x.name);
    for (const p of ARMOUR_PARTS) if (has(had, p) && !has(wornNames, p) && !has(carried, p)) parts.push(p);
    for (const p of TOOL_PARTS) if (has(had, p) && !has(carried, p)) parts.push(p);
    const food = (n: string): boolean => FOODS[bare(n)] !== undefined;
    if (had.some(food) && !carried.some(food)) parts.push('food');
    if (!parts.length) return { why: 'I still have my gear' };
  }
  const b = themeBox(l, 'emergency');
  if (!b) return { why: 'no emergency box in my ender vault' };
  if (!Object.values(b.contents).some((v) => v > 0)) return { why: 'the emergency box is empty' };
  if (isBare) return {};
  const inBox = Object.entries(b.contents).flatMap(([n, c]) => (c > 0 ? [bare(n)] : []));
  const names = inBox.filter((n) => parts.some((p) => (p === 'food' ? EMERGENCY_FOODS.includes(n) : n.endsWith(`_${p}`))));
  if (!names.length) return { why: `the emergency box holds none of what I lack (${parts.join(', ')})` };
  return { only: { names, want: REKIT_ALL }, parts };
}

// ---- words ---------------------------------------------------------------------------------------------------------

/** `rockets 192/256` / `emergency 9/12 (no helmet, 16 of 32 food)` / `elytras missing`. */
export function themeWords(t: ThemeDiff): string {
  if (t.slot === undefined) return `${t.theme} missing`;
  const total = t.needs.reduce((a, n) => a + n.need.count, 0);
  const have = t.needs.reduce((a, n) => a + Math.min(n.have, n.need.count), 0);
  if (t.theme !== 'emergency') return `${t.theme} ${have}/${total}`;
  const parts = t.needs.filter((n) => n.short > 0).map((n) => (n.need.count === 1 ? `no ${n.need.word}` : `${n.have} of ${n.need.count} ${n.need.word}`));
  const done = t.needs.filter((n) => n.short === 0).length;
  return `emergency ${done}/${t.needs.length}${parts.length ? ` (${parts.slice(0, 3).join(', ')}${parts.length > 3 ? ', ...' : ''})` : ''}`;
}

/** `bulk 2/3 empty, 1 full`. */
export function bulkWords(b: VaultDiff['bulk']): string {
  return `bulk ${Math.min(b.empty, b.want)}/${b.want} empty${b.full ? `, ${b.full} full` : ''}`;
}

/** `!vault`: one line, the kit against the vault. */
export function vaultLine(d: VaultDiff, now = Date.now()): string {
  if (d.readAt <= 0) return 'vault: my ender chest was never opened yet (it is read whenever I open one)';
  const parts = [...d.themes.map(themeWords), ...(d.bulk.want > 0 || d.bulk.full > 0 ? [bulkWords(d.bulk)] : [])];
  const loose = d.loose.length ? `; ${plural(d.loose.length, 'loose stack')}` : '';
  const mins = Math.max(0, Math.round((now - d.readAt) / 60_000));
  return `vault: ${parts.join(', ') || 'no kit set (vaultKit)'}; ${plural(d.free, 'slot')} of ${ENDER_SIZE} free${loose} (read ${mins} min ago)`;
}

// ---- the panel's card (health/panel/storage.ts StorageSummary.vault) -------------------------------------------------

/** The Storage view's vault card: the kit against the vault, the Silk Touch pickaxe, the chore. */
export interface VaultCard {
  /** When the ender chest was last read (0: never). */
  readAt: number;
  free: number;
  /** Per theme box: what it holds of the kit (`have` of `want` items), whether the box is there, what it lacks. */
  themes: { theme: string; have: number; want: number; box: boolean; short: string[] }[];
  bulk: { empty: number; want: number; full: number };
  /** Loose stacks (no box) in the ender chest. */
  loose: number;
  /** `Silk Touch pickaxe: carried` / `... none; 2 Silk Touch books at home (...)`. */
  silk: string;
  /** `autoVault` on. */
  auto: boolean;
  /** Why the chore does not run now (empty: it may). */
  why: string;
}

export function vaultCard(d: VaultDiff, silk: string, auto: boolean, why: string): VaultCard {
  return {
    readAt: d.readAt,
    free: d.free,
    themes: d.themes.map((t) => ({
      theme: t.theme,
      have: t.needs.reduce((a, n) => a + Math.min(n.have, n.need.count), 0),
      want: t.needs.reduce((a, n) => a + n.need.count, 0),
      box: t.slot !== undefined,
      short: t.needs.filter((n) => n.short > 0).map((n) => (n.need.count === 1 ? n.need.word : `${n.short} ${n.need.word}`)),
    })),
    bulk: { empty: d.bulk.empty, want: d.bulk.want, full: d.bulk.full },
    loose: d.loose.length,
    silk,
    auto,
    why,
  };
}
