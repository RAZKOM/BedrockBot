// decision 0110, docs/dev/survival.md "Mending": mending what the bot uses from the experience it gathers
// itself. Pure rules here; the hand that holds a piece while experience comes in is tasks/mend-hand.ts, `!mend` and the
// chore tasks/process/mend.ts, the wiring chat/commands-mend.ts.
//
// Measured on BDS 1.26.60.6 (test/e2e/mend.test.ts MEND_PROBE, n3 a case): one experience orb summoned is one point;
// a point picked up mends 2 uses of one damaged Mending piece worn (any armour slot, the elytra on the back) or held
// (the main hand; the offhand for what the offhand takes: a shield); a piece only carried gets nothing; a point that
// mends gives no experience. With several damaged Mending pieces worn or held, each orb goes to one of them, not by
// how damaged they are (an elytra 100/432 damaged, a chestplate 400/528 and leggings 50/495: 7, 3 and 10 of 20 orbs).
// The offhand refuses an elytra (item_stack_request status 55), so a carried piece is mended in the main hand.
//
//   gearPieces   every item with durability the bot wears, holds or carries: where it is, its uses, Mending, set aside
//   turnPiece    the damaged Mending piece that is only carried and gets the hand for the moment experience comes in:
//                a piece set aside to be mended first (it is not used until mended), then the one with the smallest
//                share of its uses left
//   lines        `!mend status`, the `!mend` end line, the `!inv` mark
import { isElytra } from '../fly/kit.ts';
import type { ItemStack } from '../../world/types.ts';
import { durabilityLeft, hasMending, maxDurability, mendReserve, setAsideForMending } from './tools.ts';
import { renewalsWord } from '../items/anvil.ts';
import { strayGear } from '../inventory/junk.ts';

/** Uses one experience point mends (measured: 10 orbs of 1 point mended 20 uses, worn or held). */
export const USES_PER_XP = 2;
/** The window ids of the armour and the offhand (world/inventory.ts). */
const WINDOW_ARMOR = 120;
const WINDOW_OFFHAND = 119;

export type PieceWhere = 'worn' | 'offhand' | 'held' | 'carried';

/** One item with durability the bot has. */
export interface MendPiece {
  name: string;
  where: PieceWhere;
  /** Inventory slot (0..35) for `held` and `carried`; the armour slot (0 head .. 3 feet) for `worn`. */
  slot: number;
  left: number;
  max: number;
  mending: boolean;
  /** A Mending piece at its mending reserve: not used until mended (tools.ts setAsideForMending). */
  aside: boolean;
  /** At or under the worn-tool limit: not used; without Mending it cannot be mended. */
  wornOut: boolean;
  /** Track K11: the anvil's prior-work tag (NBT `RepairCost`) when over 0: `!mend status` says the renewals left. */
  repairCost?: number;
  /**
   * Track RF18 (F3): what tells this item from another of its name besides its wear (its enchantments, prior work and
   * given name; `pieceIdent`), when it has any: the job's end line pairs a piece before with the same piece after.
   */
  ident?: string;
}

/** Track RF18 (F3): an item's identity beyond its name and wear (undefined: nothing tells it from another of its name). */
export function pieceIdent(it: Pick<ItemStack, 'enchants' | 'repairCost' | 'customName'>): string | undefined {
  const e = [...(it.enchants ?? [])].sort((a, b) => a.id - b.id || a.lvl - b.lvl).map((x) => `${x.id}:${x.lvl}`);
  if (!e.length && !(it.repairCost && it.repairCost > 0) && !it.customName) return undefined;
  return `${e.join(',')}|${it.repairCost ?? 0}|${it.customName ?? ''}`;
}

export interface GearInventory {
  readonly slots: readonly (ItemStack | null)[];
  readonly selected: number;
  /** The client's own selections so far (world/inventory.ts): a change with none is the server's. */
  readonly selects?: number;
  window(id: number): { readonly slots: readonly (ItemStack | null)[] } | undefined;
}

/** Every item with durability the bot wears, holds in the offhand, holds in the hand or carries (slots 0..35). */
export function gearPieces(inv: GearInventory, toolWearLimit: number, mendAt: number): MendPiece[] {
  const out: MendPiece[] = [];
  const add = (it: ItemStack | null | undefined, where: PieceWhere, slot: number): void => {
    if (!it || it.count <= 0) return;
    const max = maxDurability(it.name);
    const left = durabilityLeft(it);
    if (max === undefined || left === undefined) return;
    const mending = hasMending(it);
    const aside = mending && (!!setAsideForMending(it, toolWearLimit, mendAt) || (left <= Math.max(toolWearLimit, mendReserve(it.name, mendAt)) && left < max));
    const ident = pieceIdent(it);
    out.push({ name: it.name, where, slot, left, max, mending, aside, wornOut: left <= toolWearLimit, ...(it.repairCost && it.repairCost > 0 ? { repairCost: it.repairCost } : {}), ...(ident ? { ident } : {}) });
  };
  (inv.window(WINDOW_ARMOR)?.slots ?? []).forEach((it, i) => add(it, 'worn', i));
  add(inv.window(WINDOW_OFFHAND)?.slots[0], 'offhand', 0);
  inv.slots.slice(0, 36).forEach((it, i) => add(it, i === inv.selected ? 'held' : 'carried', i));
  return out;
}

/** A Mending piece that takes experience (damaged). */
export const mendable = (p: Pick<MendPiece, 'mending' | 'left' | 'max'>): boolean => p.mending && p.left < p.max;

/** Uses still to mend. */
export const usesToMend = (p: Pick<MendPiece, 'left' | 'max'>): number => Math.max(0, p.max - p.left);

/**
 * The piece that gets the hand while experience comes in (a furnace's output taken, the orbs of a kill, an ore in a
 * `!mend` mine step): of the damaged Mending pieces only carried (a worn or held one mends where it is), a piece set
 * aside first (it is not used until mended: the elytra set aside does not fly), then the one with the smallest share
 * of its uses left (it reaches its limit first); `want` (a name, `!mend <piece>`) only that kind, held pieces too.
 * The pieces worn or held are not moved: the server shares each orb among every damaged Mending piece worn or held.
 */
export function turnPiece(pieces: readonly MendPiece[], want?: string): MendPiece | undefined {
  const can = pieces.filter((p) => mendable(p) && (want ? pieceIs(p.name, want) && p.where !== 'worn' && p.where !== 'offhand' : p.where === 'carried'));
  const best = can.sort(needier)[0];
  // Track RF9 (W12): a damaged Mending piece already in the hand that needs the points as much keeps them; the hold
  // would take the hand off it (a night's orbs went to an axe 2 uses short while the pickaxe at half its uses was in hand)
  const held = want ? undefined : pieces.find((p) => p.where === 'held' && mendable(p));
  if (best && held && needier(held, best) <= 0) return undefined;
  return best;
}

/**
 * RC16 fault 4: a piece named by `!mend <piece>`: its full name (`netherite_pickaxe`) or its kind as the status line
 * says it (`pickaxe`, `boots`, `sword`: the name's last word). Before, only the full name matched and `!mend nether
 * pickaxe` said no pickaxe with Mending was carried while one was.
 */
export function pieceIs(name: string, want: string): boolean {
  return name === want || name.endsWith(`_${want}`);
}

/** The turn's order: a piece set aside first, then the smallest share of its uses left, an elytra before others. */
function needier(a: MendPiece, b: MendPiece): number {
  return Number(b.aside) - Number(a.aside) || a.left / a.max - b.left / b.max || Number(isElytra(b.name)) - Number(isElytra(a.name)) || a.slot - b.slot;
}

/** The damaged Mending pieces, the worst share first (`!mend` works through them in this order). */
export function mendQueue(pieces: readonly MendPiece[], want?: string): MendPiece[] {
  return pieces.filter((p) => mendable(p) && (!want || pieceIs(p.name, want))).sort((a, b) => Number(b.aside) - Number(a.aside) || a.left / a.max - b.left / b.max || a.slot - b.slot);
}

const wearOf = (p: MendPiece): string => (p.left >= p.max ? 'full' : `${p.left}/${p.max}`);

/**
 * `!mend status`: `mend: Mending on elytra 131/432 (set aside), netherite_pickaxe 2030/2031, netherite_sword full; no
 * Mending: netherite_axe, trident (1/250, worn out: cannot be mended)`.
 */
export function mendStatusLine(pieces: readonly MendPiece[]): string {
  if (pieces.length === 0) return 'mend: nothing with durability carried, worn or held';
  const withM = pieces.filter((p) => p.mending).sort((a, b) => a.left / a.max - b.left / b.max);
  // (Track RF5: a mob's bow or crossbow is not the bot's gear to mend: named only with Mending)
  const without = pieces.filter((p) => !p.mending && !strayGear(p.name));
  // (Track K11: the renewals an anvil has left for a piece renewed before: `elytra 235/432 (worn) (1 renewal left)`)
  const rn = (p: MendPiece): string => (renewalsWord(p.repairCost) ? ` (${renewalsWord(p.repairCost)})` : '');
  const m = withM.map((p) => `${p.name} ${wearOf(p)}${p.aside ? ' (set aside)' : ''}${p.where === 'worn' ? ' (worn)' : ''}${rn(p)}`);
  const n = without.map((p) => (p.wornOut ? `${p.name} (${p.left}/${p.max}, worn out: cannot be mended)` : p.name));
  const parts = [withM.length ? `Mending on ${m.join(', ')}` : 'no Mending on anything'];
  if (withM.length && without.length) parts.push(`no Mending: ${n.join(', ')}`);
  else if (!withM.length && without.some((p) => p.wornOut)) parts.push(`worn out: ${n.filter((x) => x.includes('worn out')).join(', ')}`);
  return `mend: ${parts.join('; ')}`;
}

/** Experience points that would mend a piece fully. */
export const pointsToMend = (p: Pick<MendPiece, 'left' | 'max'>): number => Math.ceil(usesToMend(p) / USES_PER_XP);
