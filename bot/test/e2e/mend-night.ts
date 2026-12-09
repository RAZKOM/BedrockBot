// e2e helper (tag @bds), decision 0110 addendum (Track K12), docs/dev/survival.md "Where a night's kill points go":
// every experience point of a night's kills accounted, tick by tick, from the bot's own model (the server sends the
// orbs, the experience bar and every piece's wear; the counts equalled the server's in every K5 case).
//
// For each orb: where and when it came (grouped into kills: orbs first seen within GROUP_MS and GROUP_R of each other),
// how far from the bot and from home, whether it was picked up (gone within PICK_R of the feet), lay to the end, or went
// away from the bot (despawned or out of view); and for one not picked up why it was not walked to: never within ORB_NEAR
// of the bot while the hand was free (`out of the look`), within it while free but no hold made, or held for and not
// reached. For each gain (a rise of the bar or of a Mending piece's uses, in a tick): where it went (elytra, a worn piece,
// the sword, the bar) and the bot's state then (the elytra in the hand, a fight, a walk, a job, idle).
import type { Vec3 } from '../../src/world/types.ts';
import { hasMending, maxDurability } from '../../src/skills/survival/tools.ts';
import { mendControlOf } from '../../src/chat/commands-mend.ts';
import type { GauntBot } from './gaunt-truth.ts';

/** Orbs first seen this close in time (ms) and space (blocks) are one kill's. */
const GROUP_MS = 2500;
const GROUP_R = 4;
/** An orb gone this near the feet was picked up. */
const PICK_R = 3;
/** The watcher's look (tasks/mend-hand.ts ORB_NEAR). */
const LOOK = 8;
/** Orbs seen in the first STALE_MS or first seen farther than STALE_R from home are an earlier spot's. */
const STALE_MS = 3000;
const STALE_R = 40;
/** A gain is matched to orbs gone this long before it (ms). */
const MATCH_MS = 400;

/** Experience points from level `l` to `l + 1` (the Bedrock and Java table). */
function xpToNext(l: number): number {
  return l <= 15 ? 2 * l + 7 : l <= 30 ? 5 * l - 38 : 9 * l - 158;
}
function xpTotal(l: number, progress: number): number {
  let t = 0;
  for (let i = 0; i < l; i++) t += xpToNext(i);
  return t + progress * xpToNext(l);
}

export interface NightOrb {
  id: string;
  group: number;
  t0: number;
  at: Vec3;
  fromBot: number;
  fromHome: number;
  last: Vec3;
  gone?: number;
  goneFrom?: number;
  /** Ticks it lay within LOOK of the bot while the hand was free; while the elytra was in the hand. */
  freeNear: number;
  heldNear: number;
  minFree: number;
}

export interface NightGain {
  t: number;
  to: string;
  points: number;
  state: string;
  group?: number;
}

export interface NightAccount {
  kills: number;
  groups: number;
  orbs: number;
  picked: number;
  /** Orbs picked up with no rise anywhere (a full Mending piece taking them, or a miss of the count). */
  pickedNothing: number;
  lyingEnd: number;
  goneAway: number;
  /** Points by where they went. */
  to: Record<string, number>;
  /** The bar's points by the state they came in. */
  barBy: Record<string, number>;
  /** Every piece's points by the state they came in (`elytra: elytra held`, `legs: fight`). */
  toBy: Record<string, number>;
  /** Orbs not picked up, by why they were not walked to. */
  lostWhy: Record<string, number>;
  /** Points a picked-up orb gave on average (to price the orbs not picked up). */
  perOrb: number;
  /** The kills' distances from home (median, max) and the share of orbs first seen farther than LOOK from the bot. */
  killFromHome: { median: number; max: number };
  farAtFirst: number;
  /** The mend lines of the night, counted by kind. */
  lines: Record<string, number>;
  /** The mend and guard lines in order. */
  timeline: string[];
  /** The hand's stats (holds, walks, uses by why). */
  hand?: { holds: number; walks: number; uses: Record<string, number> };
  /** One row a kill (orb group). */
  rows: { group: number; t: number; fromHome: number; orbs: number; picked: number; points: Record<string, number>; lying: number; goneAway: number; why: Record<string, number> }[];
}

/** The keys of the Mending pieces counted: the elytra anywhere, each armour slot, the sword anywhere. */
function pieceUses(b: GauntBot): Record<string, number> {
  const inv = b.built.mobility!.world.inventory;
  const out: Record<string, number> = {};
  const left = (it: { name: string; damage?: number } | null | undefined): number | undefined => {
    if (!it) return undefined;
    const m = maxDurability(it.name);
    return m === undefined ? undefined : m - (it.damage ?? 0);
  };
  const armour = inv.window(120)?.slots ?? [];
  ['head', 'chest', 'legs', 'feet'].forEach((k, i) => {
    const it = armour[i];
    if (it && hasMending(it)) out[k === 'chest' && it.name === 'elytra' ? 'elytra' : k] = left(it) ?? 0;
  });
  for (const s of inv.slots.slice(0, 36)) {
    if (!s || !hasMending(s)) continue;
    if (s.name === 'elytra' && out.elytra === undefined) out.elytra = left(s) ?? 0;
    if (s.name.endsWith('_sword') && out.sword === undefined) out.sword = left(s) ?? 0;
  }
  return out;
}

/** Start counting; `stop()` ends it and returns the night's account. `lines` are the bot's log lines (pushed as they come). */
export function accountNight(b: GauntBot, home: Vec3, lines: string[]): { stop(): NightAccount } {
  const mob = b.built.mobility!;
  const world = mob.world;
  const loop = mob.loop as unknown as { onBeforeStep(fn: () => void): () => void; state: { pos: Vec3 } };
  const orbs = new Map<bigint, NightOrb>();
  const stale = new Set<bigint>();
  const start = Date.now();
  const gains: NightGain[] = [];
  const groups: { t: number; at: Vec3; n: number }[] = [];
  const self = world.self as unknown as { level?: number; xpProgress?: number };
  let xp = xpTotal(self.level ?? 0, self.xpProgress ?? 0);
  let uses = pieceUses(b);
  const line0 = lines.length;
  const st0 = mendControlOf(b.task)?.hand.stats;
  const hand0 = st0 ? { holds: st0.holds, walks: st0.walks, uses: { ...st0.uses } } : undefined;
  const dist = (a: Vec3, c: Vec3): number => Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z);
  const off = loop.onBeforeStep(() => {
    const now = Date.now();
    const me = loop.state.pos;
    const fight = b.pve.combat.busy;
    const walk = mob.skills.nav.busy;
    const job = (b.task.processes?.userProcesses().length ?? 0) > 0;
    const free = !fight && !walk && !job;
    const inv = world.inventory;
    const held = inv.slots[inv.selected]?.name;
    const seen = new Set<bigint>();
    for (const e of world.entities.values()) {
      if (!e.type.endsWith('xp_orb')) continue;
      seen.add(e.runtimeId);
      let o = orbs.get(e.runtimeId);
      // (orbs of an earlier spot, seen at the start or come into view far off: not this night's kills)
      if (!o && (stale.has(e.runtimeId) || now - start < STALE_MS || Math.hypot(e.pos.x - home.x, e.pos.z - home.z) > STALE_R)) {
        stale.add(e.runtimeId);
        continue;
      }
      if (!o) {
        let g = groups.findIndex((x) => now - x.t <= GROUP_MS && dist(x.at, e.pos) <= GROUP_R);
        if (g < 0) {
          groups.push({ t: now, at: { ...e.pos }, n: 0 });
          g = groups.length - 1;
        }
        groups[g]!.n++;
        o = { id: String(e.runtimeId), group: g, t0: now, at: { ...e.pos }, fromBot: dist(e.pos, me), fromHome: Math.hypot(e.pos.x - home.x, e.pos.z - home.z), last: { ...e.pos }, freeNear: 0, heldNear: 0, minFree: Infinity };
        orbs.set(e.runtimeId, o);
      }
      o.last = { ...e.pos };
      const d = dist(e.pos, me);
      if (free) {
        o.minFree = Math.min(o.minFree, d);
        if (d <= LOOK) o.freeNear++;
      }
      if (held === 'elytra' && d <= LOOK) o.heldNear++;
    }
    for (const [id, o] of orbs) {
      if (o.gone !== undefined || seen.has(id)) continue;
      o.gone = now;
      o.goneFrom = dist(o.last, me);
    }
    // (idle: split by the hold rule, asked only when a gain is counted)
    const idle = (): string => (mendControlOf(b.task)?.threat() ? 'idle, a hostile able to reach' : 'idle, none able to reach');
    const state = held === 'elytra' ? 'elytra held' : fight ? 'fight' : walk ? (b.task.processes?.active?.name === 'home' ? 'walk home' : 'walk') : job ? 'a job' : 'idle';
    const x = xpTotal(self.level ?? 0, self.xpProgress ?? 0);
    const u = pieceUses(b);
    // (the gain's packet may come a little before the orb's removal: an orb near the body is matched too)
    const recent =
      [...orbs.values()].filter((o) => o.gone !== undefined && o.goneFrom! <= PICK_R && now - o.gone <= MATCH_MS).sort((a, c) => c.gone! - a.gone!)[0] ??
      [...orbs.values()].filter((o) => o.gone === undefined && dist(o.last, me) <= PICK_R).sort((a, c) => dist(a.last, me) - dist(c.last, me))[0];
    const add = (to: string, points: number): void => {
      gains.push({ t: now, to, points, state: state === 'idle' ? idle() : state, ...(recent ? { group: recent.group } : {}) });
    };
    if (x > xp + 0.01) add('bar', x - xp);
    xp = x;
    for (const [k, v] of Object.entries(u)) {
      const was = uses[k];
      if (was !== undefined && v > was) add(k, (v - was) / 2);
    }
    uses = u;
  });
  return {
    stop(): NightAccount {
      off();
      const all = [...orbs.values()];
      const picked = all.filter((o) => o.gone !== undefined && o.goneFrom! <= PICK_R);
      const lying = all.filter((o) => o.gone === undefined);
      const away = all.filter((o) => o.gone !== undefined && o.goneFrom! > PICK_R);
      const to: Record<string, number> = {};
      const barBy: Record<string, number> = {};
      const toBy: Record<string, number> = {};
      for (const g of gains) {
        to[g.to] = (to[g.to] ?? 0) + g.points;
        toBy[`${g.to}: ${g.state}`] = (toBy[`${g.to}: ${g.state}`] ?? 0) + g.points;
        if (g.to === 'bar') barBy[g.state] = (barBy[g.state] ?? 0) + g.points;
      }
      // a picked orb with no gain within MATCH_MS after it went
      let pickedNothing = 0;
      for (const o of picked) if (!gains.some((g) => Math.abs(g.t - o.gone!) <= MATCH_MS)) pickedNothing++;
      const why = (o: NightOrb): string => (o.freeNear === 0 ? `out of the look (never within ${LOOK} of the bot while it was free)` : o.heldNear === 0 ? `within ${LOOK} while free, not held for` : 'held for, not reached');
      const lostWhy: Record<string, number> = {};
      for (const o of [...lying, ...away]) lostWhy[why(o)] = (lostWhy[why(o)] ?? 0) + 1;
      const total = Object.values(to).reduce((a, c) => a + c, 0);
      const perOrb = picked.length ? total / picked.length : 0;
      const gd = groups.map((g) => Math.hypot(g.at.x - home.x, g.at.z - home.z)).sort((a, c) => a - c);
      const kinds: Record<string, number> = {};
      const timeline = lines.slice(line0).filter((l) => l.startsWith('mend') || l.startsWith('guard')).map((l) => `${l.slice(0, 160)}`);
      for (const l of lines.slice(line0)) {
        if (!l.startsWith('mend')) continue;
        const k = l
          .replace(/\d+(\.\d+)?/g, '#')
          .replace(/a (zombie|skeleton|spider|creeper|enderman|witch|drowned|husk|stray|slime|phantom|cave_spider|zombie_villager_v2|baby_zombie)\b/g, 'a <mob>')
          .slice(0, 90);
        kinds[k] = (kinds[k] ?? 0) + 1;
      }
      const hand = mendControlOf(b.task)?.hand.stats;
      const rows = groups.map((g, i) => {
        const os = all.filter((o) => o.group === i);
        const pts: Record<string, number> = {};
        for (const x of gains) if (x.group === i) pts[`${x.to}: ${x.state}`] = (pts[`${x.to}: ${x.state}`] ?? 0) + x.points;
        const w: Record<string, number> = {};
        for (const o of os) if (!(o.gone !== undefined && o.goneFrom! <= PICK_R)) w[why(o)] = (w[why(o)] ?? 0) + 1;
        return { group: i, t: g.t, fromHome: Math.round(Math.hypot(g.at.x - home.x, g.at.z - home.z) * 10) / 10, orbs: os.length, picked: os.filter((o) => o.gone !== undefined && o.goneFrom! <= PICK_R).length, points: pts, lying: os.filter((o) => o.gone === undefined).length, goneAway: os.filter((o) => o.gone !== undefined && o.goneFrom! > PICK_R).length, why: w };
      });
      return {
        kills: 0,
        groups: groups.length,
        orbs: all.length,
        picked: picked.length,
        pickedNothing,
        lyingEnd: lying.length,
        goneAway: away.length,
        to,
        barBy,
        toBy,
        lostWhy,
        perOrb,
        killFromHome: { median: gd.length ? gd[Math.floor(gd.length / 2)]! : 0, max: gd.length ? gd[gd.length - 1]! : 0 },
        farAtFirst: all.length ? all.filter((o) => o.fromBot > LOOK).length / all.length : 0,
        lines: kinds,
        timeline,
        ...(hand ? { hand: { holds: hand.holds - (hand0?.holds ?? 0), walks: hand.walks - (hand0?.walks ?? 0), uses: Object.fromEntries(Object.entries(hand.uses).map(([k, v]): [string, number] => [k, v - (hand0?.uses[k] ?? 0)]).filter(([, v]) => v > 0)) } } : {}),
        rows,
      };
    },
  };
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** The account in one line: points by where they went, the orbs not picked up and why. */
export function accountLine(a: NightAccount): string {
  const fmt = (m: Record<string, number>): string =>
    Object.entries(m)
      .sort((x, y) => y[1] - x[1])
      .map(([k, v]) => `${k} ${r1(v)}`)
      .join(', ') || 'none';
  const lost = a.lyingEnd + a.goneAway;
  return `kills ${a.kills} (orb groups ${a.groups}, at ${r1(a.killFromHome.median)} from home median, ${r1(a.killFromHome.max)} max), orbs ${a.orbs} (${Math.round(a.farAtFirst * 100)} % first seen farther than ${LOOK} from the bot), picked ${a.picked} (${a.pickedNothing} with no rise anywhere), points ${fmt(a.to)}; the bar by state: ${fmt(a.barBy)}; by piece and state: ${fmt(a.toBy)}; not picked ${lost} (lying at the end ${a.lyingEnd}, gone away ${a.goneAway}; about ${r1(lost * a.perOrb)} points at ${r1(a.perOrb)} an orb): ${fmt(a.lostWhy)}; hand ${a.hand ? `holds ${a.hand.holds}, walks ${a.hand.walks}, uses ${fmt(a.hand.uses)}` : '-'}`;
}
