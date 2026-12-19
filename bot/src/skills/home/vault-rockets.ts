// Track RF47 (decision 0176 addendum, docs/home.md "The ender vault", docs/dev/home.md "The ender vault"): the vault's
// rockets made by the bot. When the rockets theme lacks rockets after the bot's own surplus and the loose rockets at
// home, the fill crafts them (`!rockets`'s chain, decision 0097: 1 paper and 1 gunpowder for 3, paper from 3 sugar cane
// at a crafting table) from the loose stock of the chests at home. Pure: how many, from what, and what limits it.
//
//   sources  loose paper, gunpowder and sugar cane in the chests at home the vault may take (never a box's contents,
//            never a machine's chest, never a kind a build keeps: the wiring's count), and the bot's own carried
//            materials over the flight kit's round.
//   round    the flight kit's own batch, ceil(`fireworksKeep` / 3) paper and gunpowder (decision 0097 point 8, the
//            unloader's `rocket_reserve`): the crafts never bring the carried and home stock of either under it, so the
//            bot can still make its own rockets; the carried part of the round stays carried. Sugar cane is kept for
//            the round's paper the paper does not cover.
//   cap      the rockets the box lacks (rounded up to a whole craft), the room in the inventory (the materials and
//            the rockets made, two slots kept for the box), and the wiring's time bound.
import { GUNPOWDER, PAPER, PAPER_PER_CRAFT, ROCKETS_PER_CRAFT } from '../fly/rockets.ts';

/** A step's time bound for taking the materials and crafting (ms); what was made by then goes into the box. */
export const VAULT_CRAFT_MS = 3 * 60_000;
/** Inventory slots a step keeps free beside what the craft needs (the box out of the ender chest, its pickup). */
export const VAULT_CRAFT_SPARE = 2;

const STACK = 64;

export interface VaultMaterials {
  paper: number;
  gunpowder: number;
  cane: number;
}

/** What the plan reads. */
export interface VaultRocketInput {
  /** Rockets the box still lacks. */
  short: number;
  /** Loose in the bot's inventory (slots 0..35). */
  carried: VaultMaterials;
  /** Loose in the chests at home that the vault may take from (0 when they are not in reach). */
  home: VaultMaterials;
  /** `fireworksKeep`: the flight kit's round is ceil(keep / 3). */
  keep: number;
  /** A crafting table carried or near (paper from sugar cane needs one). */
  table: boolean;
  /** The server's plain rocket recipe is known. */
  recipe: boolean;
  /** Free inventory slots now. */
  free: number;
}

export interface VaultRocketPlan {
  /** Rocket crafts (3 rockets each) and the rockets they make. */
  crafts: number;
  rockets: number;
  /** Taken out of the chests at home. */
  paper: number;
  gunpowder: number;
  cane: number;
  /** Paper made from that sugar cane (a multiple of 3). */
  paperMade: number;
  /** The flight kit's round of paper and gunpowder that stays. */
  round: number;
  /** What keeps it under the rockets the box lacks (`paper: 12 left`), undefined when it makes them all. */
  limit?: string;
  /** Of `limit`: the material it is (`paper`, `gunpowder`), `room`, `recipe` or `table`. */
  by?: 'paper' | 'gunpowder' | 'room' | 'recipe' | 'table';
}

/** The flight kit's round of paper and gunpowder for `keep` rockets (decision 0097 point 8). */
export function flightRound(keep: number): number {
  return Math.ceil(Math.max(0, Math.floor(keep)) / ROCKETS_PER_CRAFT);
}

/** Inventory slots a step of `crafts` takes at its peak: the materials taken (and the paper made), the rockets made. */
function slotsFor(crafts: number, fromHome: { paper: number; gunpowder: number; cane: number; paperMade: number }): number {
  const st = (n: number): number => Math.ceil(Math.max(0, n) / STACK);
  return st(fromHome.gunpowder) + st(fromHome.paper + fromHome.paperMade) + st(fromHome.cane) + st(crafts * ROCKETS_PER_CRAFT);
}

/** The plan (see the file comment). */
export function planVaultRockets(i: VaultRocketInput): VaultRocketPlan {
  const round = flightRound(i.keep);
  const plan: VaultRocketPlan = { crafts: 0, rockets: 0, paper: 0, gunpowder: 0, cane: 0, paperMade: 0, round };
  const want = Math.ceil(Math.max(0, i.short) / ROCKETS_PER_CRAFT);
  if (want <= 0) return plan;
  if (!i.recipe) return { ...plan, limit: 'no rocket recipe yet (the server sends it at join)', by: 'recipe' };
  const powderAll = i.carried.gunpowder + i.home.gunpowder;
  const paperAll = i.carried.paper + i.home.paper;
  const powder = Math.max(0, powderAll - round);
  const paper = Math.max(0, paperAll - round);
  // sugar cane over the cane the round's own paper needs, in whole crafts of paper, only with a table
  const caneAll = i.carried.cane + i.home.cane;
  const caneKeep = Math.ceil(Math.max(0, round - paperAll) / PAPER_PER_CRAFT) * PAPER_PER_CRAFT;
  const caneOver = Math.max(0, caneAll - caneKeep);
  const canePaper = i.table ? Math.floor(caneOver / PAPER_PER_CRAFT) * PAPER_PER_CRAFT : 0;
  let crafts = Math.min(want, powder, paper + canePaper);
  // the carried materials over the round go first; the rest out of the chests at home
  const takes = (n: number): { paper: number; gunpowder: number; cane: number; paperMade: number } => {
    const g = Math.max(0, n - Math.max(0, i.carried.gunpowder - round));
    const fromPaper = Math.min(n, paper);
    const p = Math.max(0, fromPaper - Math.max(0, i.carried.paper - round));
    const made = Math.ceil(Math.max(0, n - fromPaper) / PAPER_PER_CRAFT) * PAPER_PER_CRAFT;
    const c = Math.max(0, made - Math.max(0, i.carried.cane - caneKeep));
    return { gunpowder: Math.min(g, i.home.gunpowder), paper: Math.min(p, i.home.paper), cane: Math.min(c, i.home.cane), paperMade: made };
  };
  const room = Math.max(0, i.free - VAULT_CRAFT_SPARE);
  let roomBound = false;
  while (crafts > 0 && slotsFor(crafts, takes(crafts)) > room) {
    crafts--;
    roomBound = true;
  }
  if (crafts > 0) {
    const t = takes(crafts);
    Object.assign(plan, { crafts, rockets: crafts * ROCKETS_PER_CRAFT, ...t });
  }
  if (crafts >= want) return plan;
  // what limits it, in the owner's words
  if (roomBound) return { ...plan, limit: `room in my inventory for ${plan.rockets} only`, by: 'room' };
  if (powder < want && powder <= paper + canePaper) return { ...plan, limit: powderAll <= 0 ? 'gunpowder: none at home' : powder <= 0 ? `gunpowder: none left over my own ${round}` : `gunpowder: ${powder} left`, by: 'gunpowder' };
  if (!i.table && caneOver >= PAPER_PER_CRAFT && paper < want) return { ...plan, limit: `paper: ${paper} left (sugar cane, but no crafting table near)`, by: 'table' };
  return { ...plan, limit: paperAll + caneAll <= 0 ? 'paper: none at home' : paper + canePaper <= 0 ? `paper: none left over my own ${round}` : `paper: ${paper + canePaper} left`, by: 'paper' };
}

/** `48 paper, 48 gunpowder` (+ `, 9 sugar cane for paper`). */
export function usedWords(used: Readonly<Partial<Record<string, number>>>, cane = 0): string {
  const parts = [PAPER, GUNPOWDER].flatMap((k) => ((used[k] ?? 0) > 0 ? [`${used[k]} ${k}`] : []));
  if (cane > 0) parts.push(`${cane} sugar cane for paper`);
  return parts.join(', ') || 'nothing';
}

/**
 * `!vault status`'s rockets line while the rocket box is short: `rockets 112/256: I can make all 144 (48 paper, 48
 * gunpowder at home)`, `rockets 112/256: I can make 36 (paper: 12 left)`, `rockets 112/256: none to make (paper: none
 * at home)`; `miss`: a failed craft's reason while the vault waits after it.
 */
export function rocketMakeLine(have: number, want: number, p: VaultRocketPlan, miss?: { why: string; mins: number }): string {
  const head = `rockets ${have}/${want}`;
  if (miss) return `${head}: no crafting for ${miss.mins} min more (the last craft: ${miss.why})`;
  if (p.rockets <= 0) return `${head}: none to make (${p.limit ?? 'nothing to make them from'})`;
  const from = usedWords({ paper: p.paper, gunpowder: p.gunpowder }, p.cane);
  if (!p.limit) return `${head}: I can make all ${Math.min(p.rockets, Math.max(0, want - have))}${from !== 'nothing' ? ` (${from} at home)` : ''}`;
  return `${head}: I can make ${p.rockets} (${p.limit})`;
}
