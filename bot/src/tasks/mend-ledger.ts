// decision 0110 addendum (Track K12), docs/dev/survival.md "Where the points went": where the experience the bot
// picks up goes, counted from its own model every tick (the server sends the orbs, the experience bar and every piece's
// wear; the counts equalled the server's in every case measured). A rise of a Mending piece's uses or of the bar is
// counted only in the ticks round the moment an orb went at the body (a piece taken out of a chest, an anvil's renewal or an
// `/xp` is no orb's), with what the bot was doing then: the piece in the hand (`held`), a fight (the blade in the hand), a
// walk, a job, or idle with the hand refused for a hostile near (`refused`) or not (`idle`). Orbs that went away from the
// bot (despawned, or out of its view) and orbs still lying are counted too, so `!mend status` and `!mend`'s end line say
// in plain words how many points went where. Track RF17 (F4): what the pieces' own use wore off in the same time is kept
// too (a fall of a piece's uses, any tick), so each use is counted once: a piece mended 358 uses while its digs wore 132
// off says `pickaxe +226 uses (358 mended, 132 worn)`, its real change, where RC17 said `pickaxe +358 uses` for a pickaxe
// that went 1691 -> 1917.
import type { Vec3 } from '../world/types.ts';
import { USES_PER_XP } from '../skills/survival/mend.ts';

/** An orb gone this near the feet was picked up (it flies to the body before it is taken). */
export const LEDGER_PICK_R = 3;
/**
 * A rise is an orb's when an orb went at the body this many ticks before or after it at most (the server may send the
 * piece's new wear a tick before the orb's removal: a furnace take's orbs on the e2e did).
 */
export const LEDGER_MATCH_TICKS = 8;
/** What is kept (ms): `!mend status` says the last hour. */
export const LEDGER_KEEP_MS = 60 * 60_000;
/**
 * Orbs farther than this from the bot are not counted as lying near (the server shows entities farther than this), and
 * an orb gone that never came this near is not the bot's loss (Track RF8 W9: 198 orbs, about 1 035 points, counted `gone`
 * on the Realm with none near the bot: a player's farm in view).
 */
export const LEDGER_LYING_R = 32;

export type LedgerState = 'held' | 'fight' | 'walk' | 'job' | 'refused' | 'idle';

export interface LedgerTick {
  /** Wall-clock ms. */
  now: number;
  /** The total experience points of the bar (level and progress), undefined until the server sent them. */
  xp: number | undefined;
  /** Every Mending piece worn, held or carried (gearPieces with mending). */
  pieces: readonly { name: string; left: number }[];
  /** The orbs the bot sees. */
  orbs: readonly { id: bigint; pos: Vec3 }[];
  me: Vec3;
  /** What the bot was doing, asked only in a tick with a rise. */
  state(): LedgerState;
}

export interface LedgerEntry {
  at: number;
  /** A piece's short name (`elytra`, `helmet`, `sword`) or `bar`. */
  to: string;
  points: number;
  state: LedgerState;
}

export interface LedgerSummary {
  /** Uses mended by piece (short names). */
  uses: Map<string, number>;
  /** Track RF17 (F4): uses the pieces' own use wore off by piece (short names), in the same time. */
  worn: Map<string, number>;
  /** Points to the bar, by what the bot was doing. */
  bar: number;
  barBy: Partial<Record<LedgerState, number>>;
  /** Orbs picked up and the points they gave (to price the orbs not picked up). */
  picked: number;
  points: number;
  /** Orbs first seen in the window still lying near the bot, and those that went away from it (despawned, out of view). */
  lying: number;
  gone: number;
}

/** Experience points from level `l` to `l + 1` (the Bedrock and Java table). */
export function xpToNext(l: number): number {
  return l <= 15 ? 2 * l + 7 : l <= 30 ? 5 * l - 38 : 9 * l - 158;
}

/** The bar's total points at level `l` with `progress` (0..1) into the next. */
export function xpTotal(l: number, progress: number): number {
  let t = 0;
  for (let i = 0; i < l; i++) t += xpToNext(i);
  return t + progress * xpToNext(l);
}

/** `netherite_helmet` -> `helmet`, `diamond_pickaxe` -> `pickaxe`, `elytra` -> `elytra`. */
export function shortPiece(name: string): string {
  const m = /_(helmet|chestplate|leggings|boots|sword|pickaxe|axe|shovel|hoe)$/.exec(name);
  return m ? m[1]! : name;
}

interface OrbSeen {
  first: number;
  last: Vec3;
  /** The nearest it came to the bot (blocks). */
  near: number;
}

const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export class MendLedger {
  private readonly entries: LedgerEntry[] = [];
  /** Track RF17 (F4): falls of a piece's uses (its own use wore them off), by short name. */
  private readonly wear: { at: number; to: string; uses: number }[] = [];
  private readonly orbs = new Map<bigint, OrbSeen>();
  /** Orbs gone: when, whether at the body, and the nearest each came to the bot. */
  private readonly goneLog: { at: number; first: number; picked: boolean; near: number }[] = [];
  private xp: number | undefined;
  private uses = new Map<string, { left: number; n: number }>();
  /** Ticks since an orb last went at the body. */
  private sincePick = Infinity;
  /** The tick count, and the rises seen with no orb gone at the body in the window yet (kept LEDGER_MATCH_TICKS). */
  private tickNo = 0;
  private pending: (LedgerEntry & { tick: number })[] = [];

  /**
   * An orb removed (the world's remove event: an orb picked up at once, a furnace take's, is never seen by a tick): at the
   * body it was picked up, away from it it despawned or went out of view.
   */
  orbGone(id: bigint, pos: Vec3, me: Vec3, now: number): void {
    const s = this.orbs.get(id);
    this.orbs.delete(id);
    const d = dist3(pos, me);
    const picked = d <= LEDGER_PICK_R;
    if (picked) {
      this.sincePick = 0;
      // (rises that came just before the removal: the orb's)
      for (const p of this.pending) if (this.tickNo - p.tick <= LEDGER_MATCH_TICKS) this.entries.push({ at: p.at, to: p.to, points: p.points, state: p.state });
      this.pending = [];
    }
    this.goneLog.push({ at: now, first: s?.first ?? now, picked, near: Math.min(s?.near ?? Infinity, d) });
  }

  tick(t: LedgerTick): void {
    // the orbs seen: new ones and where each is (their removal comes by orbGone)
    const seen = new Set<bigint>();
    for (const o of t.orbs) {
      seen.add(o.id);
      const s = this.orbs.get(o.id);
      const d = dist3(o.pos, t.me);
      if (s) {
        s.last = { ...o.pos };
        s.near = Math.min(s.near, d);
      } else this.orbs.set(o.id, { first: t.now, last: { ...o.pos }, near: d });
    }
    // (one no longer seen whose removal never came: forgotten, not counted)
    for (const id of this.orbs.keys()) if (!seen.has(id)) this.orbs.delete(id);
    this.sincePick++;
    this.tickNo++;
    this.pending = this.pending.filter((p) => this.tickNo - p.tick <= LEDGER_MATCH_TICKS);
    // the rises, counted only just after an orb went at the body
    const orb = this.sincePick <= LEDGER_MATCH_TICKS;
    let state: LedgerState | undefined;
    const st = (): LedgerState => (state ??= t.state());
    const now = new Map<string, { left: number; n: number }>();
    for (const p of t.pieces) {
      const k = shortPiece(p.name);
      const c = now.get(k) ?? { left: 0, n: 0 };
      now.set(k, { left: c.left + p.left, n: c.n + 1 });
    }
    for (const [k, v] of now) {
      const was = this.uses.get(k);
      // (a piece more or fewer of that kind: a new baseline, no gain)
      if (was?.n === v.n && v.left > was.left) this.rise({ at: t.now, to: k, points: (v.left - was.left) / USES_PER_XP, state: st() }, orb);
      // (Track RF17, F4: a fall is the piece's own use: a dig, a hit taken, a flight)
      else if (was?.n === v.n && v.left < was.left) this.wear.push({ at: t.now, to: k, uses: was.left - v.left });
    }
    this.uses = now;
    if (t.xp !== undefined) {
      if (this.xp !== undefined && t.xp > this.xp + 0.01) this.rise({ at: t.now, to: 'bar', points: t.xp - this.xp, state: st() }, orb);
      this.xp = t.xp;
    }
    // keep the last hour
    const old = t.now - LEDGER_KEEP_MS;
    while (this.entries.length && this.entries[0]!.at < old) this.entries.shift();
    while (this.goneLog.length && this.goneLog[0]!.at < old) this.goneLog.shift();
    while (this.wear.length && this.wear[0]!.at < old) this.wear.shift();
    this.me = t.me;
  }

  private me: Vec3 | undefined;

  /** A rise: an orb's now (one went at the body in the last ticks), or kept for an orb that goes in the next ones. */
  private rise(e: LedgerEntry, orb: boolean): void {
    if (orb) this.entries.push(e);
    else this.pending.push({ ...e, tick: this.tickNo });
  }

  /** What came since `from` (ms). */
  summary(from: number): LedgerSummary {
    const uses = new Map<string, number>();
    const barBy: Partial<Record<LedgerState, number>> = {};
    let bar = 0;
    let points = 0;
    for (const e of this.entries) {
      if (e.at < from) continue;
      points += e.points;
      if (e.to === 'bar') {
        bar += e.points;
        barBy[e.state] = (barBy[e.state] ?? 0) + e.points;
      } else uses.set(e.to, (uses.get(e.to) ?? 0) + e.points * USES_PER_XP);
    }
    // (picked up in the window, whenever first seen; gone away or lying: only orbs that came in it, and gone: only those that
    // came within LEDGER_LYING_R of the bot, Track RF8)
    const gone = this.goneLog.filter((g) => g.at >= from);
    const me = this.me;
    const lying = me ? [...this.orbs.values()].filter((o) => o.first >= from && dist3(o.last, me) <= LEDGER_LYING_R).length : 0;
    const worn = new Map<string, number>();
    for (const w of this.wear) if (w.at >= from) worn.set(w.to, (worn.get(w.to) ?? 0) + w.uses);
    return { uses, worn, bar, barBy, picked: gone.filter((g) => g.picked).length, points, lying, gone: gone.filter((g) => !g.picked && g.first >= from && g.near <= LEDGER_LYING_R).length };
  }
}

const STATE_WORDS: Record<LedgerState, string> = {
  held: 'with the piece in the hand',
  fight: 'in fights',
  walk: 'while walking',
  job: 'during a job',
  refused: 'with a mob too near to hold the piece',
  idle: 'with no piece to hold',
};

const round = (n: number): number => Math.round(n);
const pts = (n: number): string => `${round(n)} point${round(n) === 1 ? '' : 's'}`;

/** `+226 uses (358 mended, 132 worn)`: a piece's mended uses less what its own use wore off (Track RF17, F4). */
function usesWords(mended: number, worn: number): string {
  const m = round(mended);
  const w = round(worn);
  if (w <= 0) return `+${m} use${m === 1 ? '' : 's'}`;
  const net = m - w;
  return `${net >= 0 ? '+' : ''}${net} use${Math.abs(net) === 1 ? '' : 's'} (${m} mended, ${w} worn)`;
}

/**
 * In plain words: `elytra +40 uses, helmet +6 uses; 12 points to the experience bar (8 in fights, 4 while walking);
 * 9 orbs left lying, 3 gone (about 20 points)`; undefined when nothing came. Track RF17 (F4): a piece its own use wore
 * meanwhile says both, its change first: `pickaxe +226 uses (358 mended, 132 worn)`.
 */
export function ledgerLine(s: LedgerSummary): string | undefined {
  const parts: string[] = [];
  const uses = [...s.uses].filter(([, v]) => round(v) > 0).sort((a, b) => b[1] - a[1]);
  if (uses.length) parts.push(uses.map(([k, v]) => `${k} ${usesWords(v, s.worn.get(k) ?? 0)}`).join(', '));
  if (round(s.bar) > 0) {
    const by = (Object.entries(s.barBy) as [LedgerState, number][]).filter(([, v]) => round(v) > 0).sort((a, b) => b[1] - a[1]);
    parts.push(`${pts(s.bar)} to the experience bar${by.length ? ` (${by.map(([k, v]) => `${round(v)} ${STATE_WORDS[k]}`).join(', ')})` : ''}`);
  }
  const lost = s.lying + s.gone;
  if (lost > 0) {
    const per = s.picked > 0 ? s.points / s.picked : 0;
    const what = [s.lying ? `${s.lying} left lying` : '', s.gone ? `${s.gone} gone before they were picked up` : ''].filter(Boolean).join(', ');
    parts.push(`orbs ${what}${per > 0 ? ` (about ${pts(lost * per)})` : ''}`);
  }
  return parts.length ? parts.join('; ') : undefined;
}
