// decision 0172 addendum (Track BK1), docs/dev/pve.md "The bow": with `mobBow` on the bot shoots with
// the bow it carries, but nothing brought one back: after an unload with the setting off had stored the bow the bot
// carried none, and `!get bow` tried to craft one (`it needs string`) while the home chests held 51. Pure rules and one
// pass here (the wiring: chat/commands-home.ts, the home chore's `bow` job in tasks/process/unload.ts; `!get bow` and
// `!get arrow`: chat/commands-get.ts):
//
//   bowKitNeed  what the kit lacks, given what the home chests hold (the chest memory's counts): a bow when none is
//               carried, a better one when the best carried is worn (under BOW_WORN_SHARE of its uses left), the arrows
//               up to ARROW_KEEP when fewer than ARROW_LOW are carried or a bow is fetched anyway
//   bowPick     the take's choice at the chest (logistics.ts WithdrawRequest.pick): the bow choice's own ranking
//               (combat/bow.ts bowScore: one that is not worn, then Infinity, then Power, then the uses left); for a
//               worn one only a bow that ranks above it and is not worn itself (a worn Infinity bow is no swap for a
//               worn one). Track BK2: a bow is taken from home only when it is not worn while one that is not worn is
//               there: the take asks every chest for one first (`fresh`), then any (the pick is read per chest, and
//               the memory keeps no wear); a worn enchanted bow is swapped for one that is not worn whatever its
//               enchantments
//   BowKit      the pass (Supply.ensure's home route), one terse log line, and what the chests gave none of not asked of
//               them again until their count changes (the memory keeps no wear: HomeElytraMiss's rule). A worn plain bow
//               (the one carried, or the one just taken) is mended, not swapped: plain bows from home, the most uses
//               first, are joined into it in the crafting grid while the join pays (Track RF22: worn, or little lost
//               past 384: junk.ts bowJoinPays; RF11's join: junk.ts bowJoins and
//               Crafter.combine through `join`, docs/dev/inventory.md "Bows of one kind combine"); only with no plain
//               bow to join is it swapped. A worn enchanted bow is never joined (the join strips the enchantments): it
//               is swapped for a better bow from home and parked in a chest, or kept (an anvil may join it later)
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemStack } from '../../world/types.ts';
import { arrowsCarried, BOW_WORN_SHARE, bowMax, bowScore, bowWorn, ENCH_POWER, hasInfinity } from '../combat/bow.ts';
import { ARROW_KEEP, bowJoinPays } from '../inventory/junk.ts';
import type { ChestRecord } from '../../world/cache/chests.ts';
import { durabilityLeft, enchantLevel, ENCH_MENDING } from '../survival/tools.ts';

// (the worn rule is the bow choice's own since Track BK2: combat/bow.ts ranks every bow that is not worn above every worn one)
export { BOW_WORN_SHARE, bowMax, bowWorn } from '../combat/bow.ts';

export const BOW = 'bow';
export const ARROW = 'arrow';
/** Plain bows taken from home for one worn plain bow's joins at most (each a walk to a chest and a craft). */
export const JOIN_TAKES = 3;
/** The arrows alone send the bot to the chests when fewer than this are carried (a fight's few shots do not). */
export const ARROW_LOW = 32;

type Slots = readonly (ItemStack | null | undefined)[];
type BowItem = Pick<ItemStack, 'name' | 'count' | 'damage' | 'enchants'>;

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** The best bow carried in slots 0..35 by the bow choice's ranking (bowScore); undefined: none that shoots. */
export function bestCarriedBow(slots: Slots): { slot: number; score: number; worn: boolean; item: BowItem } | undefined {
  let best: { slot: number; score: number; worn: boolean; item: BowItem } | undefined;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    const score = bowScore(s);
    if (s && score > (best?.score ?? 0)) best = { slot: i, score, worn: bowWorn(s), item: s };
  }
  return best;
}

/** Plain bows (bowScore 0 or not: by name) in slots 0..35. */
export function bowsCarried(slots: Slots): number {
  let n = 0;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (s && s.count > 0 && bare(s.name) === BOW) n += s.count;
  }
  return n;
}

/** `Infinity, Power II, 371/384 uses`, `120/384 uses`. */
export function bowWords(it: BowItem): string {
  const parts: string[] = [];
  if (hasInfinity(it)) parts.push('Infinity');
  const p = enchantLevel(it, ENCH_POWER);
  if (p > 0) parts.push(`Power ${['I', 'II', 'III', 'IV', 'V'][p - 1] ?? p}`);
  if (enchantLevel(it, ENCH_MENDING) > 0) parts.push('Mending');
  parts.push(`${durabilityLeft({ name: BOW, damage: it.damage }) ?? bowMax()}/${bowMax()} uses`);
  return parts.join(', ');
}

/** What the home chests hold of the kit (the chest memory's counts, loose and in their boxes). */
export interface BowStock {
  bows: number;
  arrows: number;
}

export interface BowKitNeed {
  /** `none`: no bow carried; `worn`: the best carried is worn. */
  bow?: 'none' | 'worn';
  /** The arrows to take (0: none). */
  arrows: number;
  /** A bow taken must rank above this (bowScore of the worn one; 0 with none). */
  beat: number;
  /** The worn bow's slot. */
  worn?: number;
}

/** What the kit lacks that the home chests may give (undefined: nothing). */
export function bowKitNeed(slots: Slots, home: BowStock): BowKitNeed | undefined {
  const best = bestCarriedBow(slots);
  const bow: BowKitNeed['bow'] = home.bows <= 0 ? undefined : !best ? 'none' : best.worn ? 'worn' : undefined;
  const carried = arrowsCarried(slots);
  const haveBow = best !== undefined || bow !== undefined;
  const arrows = haveBow && home.arrows > 0 && carried < ARROW_KEEP && (carried < ARROW_LOW || bow !== undefined) ? Math.min(home.arrows, ARROW_KEEP - carried) : 0;
  if (!bow && arrows === 0) return undefined;
  return { ...(bow ? { bow } : {}), arrows, beat: bow === 'worn' ? best!.score : 0, ...(bow === 'worn' ? { worn: best!.slot } : {}) };
}

/**
 * Track RF21 (F4): a chest's rank for the take of a bow, by its memory: its best bow's rank (ChestRecord.bow); a chest read
 * before that was kept ranks as a plain bow that is not worn (above every chest whose best is worn, under every chest
 * known to hold a better one).
 */
export const UNREAD_BOW_RANK = bowScore({ name: 'bow', count: 1, damage: bowMax() - Math.ceil(bowMax() * BOW_WORN_SHARE) }) - 0.5;

/**
 * The take's choice of bows at the chest: one that shoots and ranks above `beat` (`fresh`: and is not worn), the best first.
 * Track RF21 (F4): the chest with the best bow first, across every home chest the memory knows of (`chest`), not the
 * nearest one's best (RC21: the kit and `!get bow` took the best of 332 57 -49 and never looked at 325 57 -57's).
 */
export function bowPick(beat: number, fresh = false): { accept(st: ItemStack): boolean; rank(st: ItemStack): number; chest(r: Pick<ChestRecord, 'bow'>): number } {
  return { accept: (st) => bowScore(st) > beat && (!fresh || !bowWorn(st)), rank: (st) => bowScore(st), chest: (r) => r.bow ?? UNREAD_BOW_RANK };
}

/**
 * Track BK2: one more bow from home, one that is not worn first: the take asks every chest with bows for one (`fresh`), and
 * only when none gave one, for the best bow there is. The pick is read at each chest (the memory keeps no wear), so a take
 * by the ranking alone gives the best of the first chest opened, worn or not.
 */
export async function takeFreshFirst(d: Pick<BowKitDeps, 'ensure' | 'slots'>, cancelled: () => boolean): Promise<{ loose: number; reason?: string | undefined }> {
  const n = bowsCarried(d.slots()) + 1;
  const r = await d.ensure(BOW, n, { cancelled, pick: bowPick(0, true) });
  if (cancelled() || bowsCarried(d.slots()) >= n) return r;
  return d.ensure(BOW, n, { cancelled, pick: bowPick(0) });
}

/**
 * Track BK2: `!get bow`'s take (chat/commands-home.ts, the stock step of chat/commands-get.ts): with bows at home
 * (`home`), one that is not worn out of the home chests first (`ensure` with no carried box: a box gives any bow, worn
 * too), then the rest by the stock's route (the carried boxes, then the chests, the best first). `ensure` is
 * Supply.ensure for the bows wanted loose, with its home route on.
 */
export async function stockBows(ensure: (o: { boxes: boolean; pick: ReturnType<typeof bowPick> }) => Promise<{ loose: number; reason?: string | undefined }>, home: number, cancelled: () => boolean): Promise<{ loose: number; reason?: string | undefined }> {
  if (home > 0) {
    const r = await ensure({ boxes: false, pick: bowPick(0, true) });
    if (cancelled()) return r;
  }
  return ensure({ boxes: true, pick: bowPick(0) });
}

/** No enchantment: a bow the grid join takes (it strips every enchantment). */
export const plainBow = (it: Pick<ItemStack, 'enchants'>): boolean => (it.enchants?.length ?? 0) === 0;

/** The take's choice of a plain bow to join into a worn plain one: one that shoots, the most uses left first. */
export const joinPick = { accept: (st: ItemStack): boolean => plainBow(st) && bowScore(st) > 0, rank: (st: ItemStack): number => bowScore(st) };

/** The take's choice of arrows: plain ones first (a tipped arrow is `arrow` with a metadata). */
export const arrowPick = { rank: (st: ItemStack): number => (st.metadata === 0 ? 1 : 0) };

export interface BowKitDeps {
  slots(): Slots;
  /** What the home chests hold (the memory). */
  home(): BowStock;
  /** Supply.ensure's home route: `n` loose in all (the carried boxes are not asked: a box gives any bow, worn too). */
  ensure(name: string, n: number, o: { cancelled: () => boolean; pick: { accept?(st: ItemStack): boolean; rank?(st: ItemStack): number } }): Promise<{ loose: number; reason?: string | undefined }>;
  /**
   * RF11's join (chat/commands-home.ts joinBows: junk.ts bowJoins over the inventory, Crafter.combine): the spare plain
   * bows in `spares` joined into the kept plain bow; the spare slots joined.
   */
  join(spares: readonly number[]): Promise<number[]>;
  /** HomeLogistics.park: these slots into the home chests. */
  park(cancelled: () => boolean, slots: readonly number[]): Promise<{ moved: { name: string; count: number; to: string }[]; reason?: string | undefined }>;
  log?: Logger;
}

export interface BowKitReport {
  /** The bow taken (its words), or why none. */
  bow?: { took?: string; joined?: string; why?: string; stored?: string };
  arrows?: { took: number; carried: number; why?: string };
  /** Something was taken. */
  took: boolean;
  interrupted?: boolean;
  line: string;
}

/** The pass and its memory of what the chests gave none of (see the file comment). */
export class BowKit {
  /** The home counts of bows / arrows when a pass took none of them (not asked again until the count changes). */
  private missBows: number | undefined;
  private missArrows: number | undefined;

  /** What the kit lacks now that a pass would go for (without what the chests gave none of at this count). */
  need(slots: Slots, home: BowStock): BowKitNeed | undefined {
    if (this.missBows !== undefined && this.missBows !== home.bows) this.missBows = undefined;
    if (this.missArrows !== undefined && this.missArrows !== home.arrows) this.missArrows = undefined;
    const n = bowKitNeed(slots, { bows: this.missBows !== undefined ? 0 : home.bows, arrows: this.missArrows !== undefined ? 0 : home.arrows });
    // (the arrows a bow's take would bring along are still taken when only the bow is a miss: bowKitNeed counted the carried bow)
    return n;
  }

  /** One pass at the chests at home; undefined when nothing is lacking. */
  async pass(d: BowKitDeps, cancelled: () => boolean): Promise<BowKitReport | undefined> {
    const log = d.log ?? silentLogger;
    const home = d.home();
    const need = this.need(d.slots(), home);
    if (!need) return undefined;
    const rep: BowKitReport = { took: false, line: '' };
    const done = (interrupted = false): BowKitReport => {
      if (interrupted) rep.interrupted = true;
      const parts: string[] = [];
      const b = rep.bow;
      if (b?.took || b?.joined) parts.push([b.took ? `took a bow (${b.took})` : '', b.joined ?? '', b.stored ?? ''].filter(Boolean).join('; '));
      else if (b) parts.push(`no bow taken (${b.why ?? 'none'})`);
      if (rep.arrows) parts.push(rep.arrows.took > 0 ? `took ${rep.arrows.took} arrows, ${rep.arrows.carried} carried` : `no arrows taken (${rep.arrows.why ?? 'none'})`);
      rep.line = `bow kit: ${parts.join('; ')}${rep.interrupted ? ' (interrupted)' : ''}`;
      log.info(rep.line);
      return rep;
    };
    if (need.bow) {
      const bow: NonNullable<BowKitReport['bow']> = {};
      rep.bow = bow;
      if (need.bow === 'none') {
        // Track BK2: one that is not worn from any chest first, then the best there is (RC20: the first take was a Power II
        // bow with 15 uses, ranked first in its chest, over about 49 plain bows with 200 to 380 in the others)
        const r = await takeFreshFirst(d, cancelled);
        if (cancelled()) return done(true);
        const got = bestCarriedBow(d.slots());
        if (got) bow.took = bowWords(got.item);
        else bow.why = r.reason ?? 'none';
      }
      // a worn plain bow (carried, or the one just taken) is mended by joins with plain bows from home
      const cur = bestCarriedBow(d.slots());
      if (cur?.worn && plainBow(cur.item)) {
        const j = await this.joinFromHome(d, cur.slot, cancelled);
        if (cancelled()) return done(true);
        if (j.joined > 0) bow.joined = `joined ${j.joined} plain bow${j.joined === 1 ? '' : 's'} from home into ${bow.took ? 'it' : 'the worn one'} (${j.from} -> ${j.to}/${bowMax()} uses)`;
        else if (!bow.took) bow.why = j.why;
      }
      // still worn and carried before (a worn enchanted one, or a plain one no plain bow was joined into): swapped for a better one from home
      const now = bestCarriedBow(d.slots());
      if (need.bow === 'worn' && now?.worn && now.slot === need.worn && !bow.joined) {
        const r = await d.ensure(BOW, bowsCarried(d.slots()) + 1, { cancelled, pick: bowPick(now.score, true) });
        if (cancelled()) return done(true);
        const after = bestCarriedBow(d.slots());
        if (after && after.slot !== now.slot && after.score > now.score) {
          bow.took = bowWords(after.item);
          delete bow.why;
          // the worn one replaced: an enchanted one into a chest (never junk); a plain one is the junk rule's
          const w = d.slots()[now.slot];
          if (w && bare(w.name) === BOW) {
            if (!plainBow(w)) {
              const p = await d.park(cancelled, [now.slot]);
              bow.stored = p.moved.length ? `the worn one (${bowWords(w)}) into ${p.moved[0]!.to}` : `the worn one stays (${p.reason ?? 'not stored'})`;
            } else bow.stored = `the worn one (${bowWords(w)}) is junk now`;
          }
        } else if (!bow.joined) bow.why = r.reason ?? (plainBow(now.item) ? 'no plain bow to join and none better' : 'none better than the one carried; it is kept for an anvil');
      }
      if (bow.took || bow.joined) rep.took = true;
      else this.missBows = home.bows;
    }
    // the arrows: with a bow carried, up to ARROW_KEEP
    const slots = d.slots();
    const carried = arrowsCarried(slots);
    if (!cancelled() && bestCarriedBow(slots) && home.arrows > 0 && this.missArrows === undefined && carried < ARROW_KEEP && (need.arrows > 0 || rep.bow?.took)) {
      const r = await d.ensure(ARROW, ARROW_KEEP, { cancelled, pick: arrowPick }); // (ensure counts the loose arrows as arrowsCarried does)
      const now = arrowsCarried(d.slots());
      rep.arrows = { took: Math.max(0, now - carried), carried: now };
      if (rep.arrows.took > 0) rep.took = true;
      else if (!cancelled()) {
        this.missArrows = home.arrows;
        rep.arrows.why = r.reason ?? 'none';
      }
      if (cancelled()) rep.interrupted = true;
    }
    if (!rep.bow && !rep.arrows) return undefined;
    return done();
  }

  /**
   * Plain bows from home joined into the worn plain bow in `slot` (RF11's rule: the most uses left first, while it is
   * worn), at most JOIN_TAKES takes: each one taken by Supply.ensure (`joinPick`) and joined by `join`. A take that gave
   * none or a join the server refused ends it (the bow taken then stays: a spare, the junk rule's).
   */
  private async joinFromHome(d: BowKitDeps, slot: number, cancelled: () => boolean): Promise<{ joined: number; from: number; to: number; why?: string }> {
    const left = (): number => durabilityLeft({ name: BOW, damage: d.slots()[slot]?.damage }) ?? bowMax();
    const from = left();
    let joined = 0;
    let why: string | undefined;
    for (let k = 0; k < JOIN_TAKES && !cancelled(); k++) {
      const kept = d.slots()[slot];
      if (!kept || bare(kept.name) !== BOW || (kept.damage ?? 0) <= 0) break;
      const before = d.slots().map((x) => (x && bare(x.name) === BOW ? x : null));
      const r = await d.ensure(BOW, bowsCarried(d.slots()) + 1, { cancelled, pick: joinPick });
      if (cancelled()) break;
      const spare = d.slots().findIndex((x, i) => i < 36 && i !== slot && !!x && bare(x.name) === BOW && !before[i] && plainBow(x)); // (bows do not stack: a new one lands in a slot that held none)
      if (spare < 0) {
        why = joined > 0 ? undefined : (r.reason ?? 'no plain bow at home');
        break;
      }
      // Track RF22 (F6): a join that does not pay (the kept bow mended past worn, the join losing more than BOW_JOIN_WASTE)
      // is not made: the bow taken stays a spare (the unload stores it back as join stock)
      if (!bowJoinPays(kept.damage ?? 0, d.slots()[spare]?.damage ?? 0)) {
        if (joined === 0) why = 'no plain bow at home whose join pays';
        break;
      }
      const ok = await d.join([spare]);
      if (!ok.includes(spare)) {
        why = 'the join was refused';
        break;
      }
      joined++;
    }
    return { joined, from, to: left(), ...(why ? { why } : {}) };
  }
}

