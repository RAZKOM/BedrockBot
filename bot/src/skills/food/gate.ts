// The pen gate rule (docs/food.md "The pen gate", docs/dev/food.md "Pens"; Track RF29): every walk through a pen's
// gate goes this way, in the navigator's door step (nav/navigator.ts `gateGuard`): the shearing, the eggs, the milk, the
// breeding, the hunt and a fight's chase in a pen, their pickups, the walk out of a pen, a `!goto` or a walk home.
// A pen's gate is closed behind by every walk, whatever `closeDoors` says (a fight's chase left it open 8 s on BDS).
//
//   1. At the gate, a food that tempts animals (wheat, seeds, carrots ...) leaves the hand (`arrive`): they stop
//      following the bot to the gate.
//   2. The gate opens only when no animal of the pen stands within GATE_CLEAR (2) blocks of it (`crowd`). The walk
//      waits there up to GATE_WAIT_TICKS (5 s); still crowded, it ends `gate_crowded` (Track RF30, cross.ts: leavePen
//      steps aside, lures the animals away or steps over the fence; it opens the gate anyway only with a real need).
//      Track RF64: only the bot's own real danger opens a crowded gate at once (`danger`: health under fleeHealth, a
//      creeper's fuse lit within GATE_DANGER_CREEPER); an urgent walk (GotoOptions.urgent) or a hostile within
//      THREAT_RANGE (`threat`) goes through a clear gate with no wait and the hand as it is, and waits at a crowded one
//      like any walk (RC60: a chicken and a sheep out by gates opened `at once` for a zombie 6.3 off and a phantom 6.1 off).
//   3. The gate is closed as soon as the body is through (GATE_THROUGH past its middle, with no look first), before the
//      walk goes on: on BDS it stood open 14 to 15 ticks a pass, 22 before (the walk stopped on the next cell first).
//   4. The animals of the pen when the gate opened are checked GATE_CHECK_TICKS (1 s) after it shut: one out of the pen
//      and still in view is said in one line (`pen: a chicken got out by the gate at x y z; not chased`). Nothing chases it.
//   5. A gate a walk opened and did not close (the walk was cancelled through it: a fight takes over its chase, a
//      replan dropped the close, a collect walk ended just past it) is closed by the guard itself once it stood open
//      GATE_LEFT_TICKS and the body has been out of the gateway GATE_LEFT_CLEAR ticks and is within reach (`watch`);
//      out of reach for GATE_LEFT_MAX (30 s), it is said once. Track RF64: before the guard's fight takes the body
//      away (`closeLeft`), such a gate within reach is shut at once, the body first out of the gateway to the side it
//      is on (RC60: a gate stood open 64 ticks while the guard fought in it).
//   6. Track RF64: a chore's walk (the guard's walk to a fight's drops, the mend's walk to orbs) never goes into or out
//      of a pen (`across`): what lies on the other side of a pen's fence is left (RC60: the guard's drop walk went into
//      the pen for the wool, the mend's orb walk then left it by the gate and a sheep walked out).
//
// An animal pressed against the fence or the shut gate from inside stands a little in the fence's cell: the pen's
// animals are the ones within its fence's centre lines (`withinFence`), not its interior cells.
//
// On the Realm (RC29) the gate stood open about 1.1 s each way with animals right behind it, and a sheep or a chicken
// slipped out in 3 of 4 pen runs. On BDS (the e2e rf29-pen-gate, animals crowded behind the gate) 5 of 10 runs let one
// out before; a body standing in the open gateway let 3 out in 30 s, no body 6.
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, EntityInfo, Vec3 } from '../../world/types.ts';
import { bareType, classify as classifyEntity, entityFeet } from '../combat/hostiles.ts';
import { classify } from '../terrain/classify.ts';
import { BREED_FOOD } from './breed.ts';
import { insidePen, PenDetector, penGates, type Pen } from './pen.ts';

export { crowdedGate, GATE_CROWDED, GateMisses, walkSkips } from './pen.ts';

/** A pen's animal this near the gate's centre (horizontal, blocks) keeps it shut. */
export const GATE_CLEAR = 2;
/** Ticks a walk waits at a crowded pen gate before it gives up on it (`gate_crowded`). */
export const GATE_WAIT_TICKS = 100;
/** Ticks after the gate shut before the pen's animals are checked. */
export const GATE_CHECK_TICKS = 20;
/** A hostile this near the gate (horizontal; and THREAT_DY up or down): a clear gate is gone through with no wait and the hand as it is (Track RF64: a crowded one is waited at all the same). */
export const THREAT_RANGE = 16;
export const THREAT_DY = 8;
/**
 * A gate a walk opened and left open this long (ticks) is closed by the guard, once the body has been clear of its
 * gateway GATE_LEFT_CLEAR ticks (Track RF30: was 40 ticks; RC30's collect walk after a kill ended just past a pen's gate
 * and a chicken walked out in the 42 ticks it stood open; the walk's own close is seen within about 4 ticks of the
 * body passing GATE_THROUGH, so the guard's later close never races it).
 */
export const GATE_LEFT_TICKS = 12;
export const GATE_LEFT_CLEAR = 6;
/** How long (ticks) the guard waits for the body to come within reach of a gate left open. */
export const GATE_LEFT_MAX = 600;
/** The eye's reach to a gate's middle for the guard's own close (blocks). */
export const GATE_LEFT_REACH = 4.5;
/** One "stays crowded" line per gate within this long. */
export const GATE_TELL_MS = 60_000;
/**
 * Track RF64: a creeper with its fuse lit this near the bot (blocks; pve.ts CREEPER_BLAST_REACH) is real danger: a
 * crowded pen gate opens at once for it.
 */
export const GATE_DANGER_CREEPER = 6;
/** Track RF64: the step out of the gateway before the guard's own close (`closeLeft`): ticks at most. */
export const GATE_STEP_TICKS = 30;

/** Items an animal follows (Bedrock's tempt items of the farm animals, horses and llamas). */
export const TEMPT_ITEMS: ReadonlySet<string> = new Set([...Object.values(BREED_FOOD).flat(), 'carrot_on_a_stick', 'golden_apple', 'enchanted_golden_apple', 'apple', 'sugar', 'hay_block', 'seagrass', 'sweet_berries', 'glow_berries', 'cactus', 'kelp', 'slime_ball', 'warped_fungus_on_a_stick']);

/** An animal a pen keeps in: a passive or neutral mob, not a player, an item, a fish or a bat. */
export function penAnimal(e: Pick<EntityInfo, 'type' | 'username'>): boolean {
  if (e.username !== undefined) return false;
  const c = classifyEntity(e.type);
  if (c !== 'passive' && c !== 'neutral') return false;
  return !NOT_PENNED.has(bareType(e.type));
}
const NOT_PENNED = new Set(['bat', 'squid', 'glow_squid', 'cod', 'salmon', 'tropicalfish', 'pufferfish', 'tadpole', 'allay', 'villager', 'villager_v2', 'wandering_trader']);

/** Within the pen's fence (its centre lines; on its level): inside it, or pressed against the fence or the shut gate. */
export function withinFence(pen: Pen, p: Vec3): boolean {
  return p.x > pen.min.x - 0.5 && p.x < pen.max.x + 1.5 && p.z > pen.min.z - 0.5 && p.z < pen.max.z + 1.5 && Math.abs(Math.floor(p.y + 0.01) - pen.y) <= 2;
}

/** A gate seen open: the pens and their animals then; the guard's own close begun. */
interface OpenGate {
  pens: Pen[];
  ids: Set<bigint>;
  kinds: Map<bigint, string>;
  closing?: boolean;
}

const EYE = 1.62;

const a = (kind: string): string => `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`;
const cellText = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

export interface PenGateDeps {
  entities(): Iterable<EntityInfo>;
  blockAt(p: Vec3): BlockInfo | undefined;
  /** The pens (the food commands' detector when there is one). */
  pens?: PenDetector;
  /** The hotbar: the held slot and a select. */
  hand?: { readonly slots: readonly ({ name: string } | null | undefined)[]; readonly selected: number; select(slot: number): void };
  waitTicks(n: number): Promise<void>;
  /** The body's feet, and a close of a gate with no look (both: a gate a walk left open is closed by the guard). */
  me?(): Vec3 | undefined;
  close?(p: Vec3): Promise<{ ok: boolean }>;
  /** One line to the owner (an animal out of the pen, a gate that stayed crowded). */
  tell?(line: string): void;
  /** Track RF64: the bot's health and the mark under which it is in real danger (pve.ts fleeHealth). */
  health?(): number;
  lowHealth?(): number;
  /** Track RF64: the creeper's fuse is lit (the mob tracker's `ignited`). */
  fusing?(rid: bigint): boolean;
  /** Track RF64: a short walk to a feet cell (no digging, no placing): the step out of a gateway before the guard's close. */
  stepTo?(p: Vec3, ticks: number): Promise<boolean>;
  log?: Logger;
  now?(): number;
}

/** What the navigator asks at a gate (nav/navigator.ts GateGuard). */
export class PenGateGuard {
  private readonly d: PenGateDeps;
  private readonly log: Logger;
  private readonly pens: PenDetector;
  private readonly now: () => number;
  /** the pen's animals when a gate opened: gate key -> pens and ids */
  private readonly open = new Map<string, OpenGate>();
  private readonly told = new Map<string, number>();
  /** Escapes seen (tests and status). */
  readonly totals = { opened: 0, waited: 0, crowded: 0, out: 0, stowed: 0, leftOpen: 0 };

  constructor(d: PenGateDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.pens = d.pens ?? new PenDetector({ blockAt: (p) => d.blockAt(p) });
    this.now = d.now ? () => d.now!() : () => performance.now();
  }

  /** The pens on either side of the gate at p (none: not a pen's gate). */
  pensOf(p: Vec3): Pen[] {
    const c = this.d.blockAt(p);
    if (!c || classify(c).openable !== 'gate') return [];
    const out: Pen[] = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const pen = this.pens.penAt({ x: p.x + dx + 0.5, y: p.y, z: p.z + dz + 0.5 });
      if (pen && !out.some((q) => q.id === pen.id)) out.push(pen);
    }
    return out;
  }

  private animals(pens: readonly Pen[]): EntityInfo[] {
    const out: EntityInfo[] = [];
    for (const e of this.d.entities()) {
      if (!penAnimal(e)) continue;
      const f = entityFeet(e);
      if (pens.some((pen) => withinFence(pen, f))) out.push(e);
    }
    return out;
  }

  /** The gate at p is a pen's: every walk closes it behind (the navigator asks before it opens it). */
  pen(p: Vec3): boolean {
    return this.pensOf(p).length > 0;
  }

  /** The pen's animal nearest the gate at p within GATE_CLEAR, in words (`a sheep 1.2 from it`); undefined: it may open. */
  crowd(p: Vec3): string | undefined {
    const pens = this.pensOf(p);
    if (pens.length === 0) return undefined;
    let best: { e: EntityInfo; d: number } | undefined;
    for (const e of this.animals(pens)) {
      const f = entityFeet(e);
      if (Math.abs(f.y - p.y) > 1.5) continue;
      const d = Math.hypot(f.x - (p.x + 0.5), f.z - (p.z + 0.5));
      if (d <= GATE_CLEAR && (!best || d < best.d)) best = { e, d };
    }
    return best ? `${a(bareType(best.e.type))} ${best.d.toFixed(1)} from it` : undefined;
  }

  /**
   * A hostile within THREAT_RANGE of the gate at p (and THREAT_DY up or down), in words (`a zombie 5.2 off`): the walk
   * through a clear gate keeps the hand as it is. Track RF64: it no longer opens a crowded gate at once (only `danger`
   * does). No reachability is read: one behind a wall counts too.
   */
  threat(p: Vec3): string | undefined {
    let best: { e: EntityInfo; d: number } | undefined;
    for (const e of this.d.entities()) {
      if (e.username !== undefined || classifyEntity(e.type) !== 'hostile') continue;
      const f = entityFeet(e);
      if (Math.abs(f.y - p.y) > THREAT_DY) continue;
      const d = Math.hypot(f.x - (p.x + 0.5), f.z - (p.z + 0.5));
      if (d <= THREAT_RANGE && (!best || d < best.d)) best = { e, d };
    }
    return best ? `${a(bareType(best.e.type))} ${best.d.toFixed(1)} off` : undefined;
  }

  /**
   * Track RF64: the bot's own real danger, in words (`health 5.0, under 8`, `a creeper 3.1 off with its fuse lit`): health
   * under `lowHealth` (the flee's fleeHealth), or a creeper with its fuse lit within GATE_DANGER_CREEPER of the body. Only
   * this opens a crowded pen gate at once (the navigator's gate step); a hostile near the gate does not.
   */
  danger(): string | undefined {
    const d = this.d;
    const h = d.health?.();
    const low = d.lowHealth?.();
    if (h !== undefined && low !== undefined && h > 0 && h < low) return `health ${h.toFixed(1)}, under ${low}`;
    const me = d.me?.();
    if (!me || !d.fusing) return undefined;
    let best: number | undefined;
    for (const e of d.entities()) {
      if (bareType(e.type) !== 'creeper' || !d.fusing(e.runtimeId)) continue;
      const f = entityFeet(e);
      const dd = Math.hypot(f.x - me.x, f.y - me.y, f.z - me.z);
      if (dd <= GATE_DANGER_CREEPER && (best === undefined || dd < best)) best = dd;
    }
    return best !== undefined ? `a creeper ${best.toFixed(1)} off with its fuse lit` : undefined;
  }

  /**
   * Track RF64: the pen a point is in: the pen whose interior holds it, or (pressed against the fence or a shut gate, a
   * little in its cell) the pen beside it whose fence's centre lines hold it (chat/commands-food.ts penAround's rule).
   */
  penOf(p: Vec3): Pen | undefined {
    const at = this.pens.penAt(p);
    if (at) return at;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const q = { x: p.x + dx * 0.6, y: p.y, z: p.z + dz * 0.6 };
      if (Math.floor(q.x) === Math.floor(p.x) && Math.floor(q.z) === Math.floor(p.z)) continue;
      const pen = this.pens.penAt(q);
      if (pen && withinFence(pen, p)) return pen;
    }
    return undefined;
  }

  /**
   * Track RF64 (Realm check 60: the guard's walk to a fight's drops went into the pen for wool, then the mend's walk to
   * orbs left it by the gate and a sheep walked out): why a chore's walk from `from` to `to` would go into or out of a pen
   * (the two on different sides of a pen's fence), in words; undefined: the same side. A chore that did not ask for a pen
   * never crosses one: what lies on the other side is left. Only a pen that holds an animal counts (a fenced yard with
   * none has nothing to let out).
   */
  across(from: Vec3, to: Vec3): string | undefined {
    const kept = (pen: Pen | undefined): Pen | undefined => (pen && this.animals([pen]).length > 0 ? pen : undefined);
    const a0 = kept(this.penOf(from));
    const b0 = kept(this.penOf(to));
    if (a0?.id === b0?.id) return undefined;
    const at = (pen: Pen): string => `${pen.min.x} ${pen.y} ${pen.min.z}`;
    if (b0 && !a0) return `it lies in the pen at ${at(b0)} (no chore walks into a pen)`;
    if (a0 && !b0) return `I stand in the pen at ${at(a0)} and it lies outside (no chore walks out of a pen)`;
    return `it lies in another pen, at ${at(b0!)} (no chore walks from one pen to another)`;
  }

  /** Track RF64: the gates a walk opened that the guard still sees open (`opened`, not closed since). */
  leftOpen(): Vec3[] {
    const out: Vec3[] = [];
    for (const k of this.open.keys()) {
      const [x, y, z] = k.split(' ').map(Number) as [number, number, number];
      const p = { x, y, z };
      const b = this.d.blockAt(p);
      const c = b ? classify(b) : undefined;
      if (c?.openable === 'gate' && c.open) out.push(p);
    }
    return out;
  }

  /**
   * Track RF64 (Realm check 60: a gate stood open 64 ticks while the guard fought in its gateway; the watch closes only
   * with the body out of it and in reach): every gate a walk left open within reach shut now, before a fight takes the
   * body away. In the gateway the body first steps out of it to the side its centre is on (outside the pen when on the
   * middle). Not in the bot's own real danger (`danger`): the fight or the flight comes first. The gates shut.
   */
  async closeLeft(cancelled: () => boolean = () => false): Promise<number> {
    const d = this.d;
    if (!d.close || !d.me || this.danger()) return 0;
    let n = 0;
    for (const p of this.leftOpen()) {
      if (cancelled()) break;
      const k = cellText(p);
      const g = this.open.get(k);
      if (!g) continue;
      let me = d.me();
      if (!me) break;
      const cx = p.x + 0.5;
      const cz = p.z + 0.5;
      const inGate = (m: Vec3): boolean => Math.abs(m.x - cx) < 0.8 && Math.abs(m.z - cz) < 0.8;
      if (Math.hypot(me.x - cx, me.y + EYE - (p.y + 0.5), me.z - cz) > GATE_LEFT_REACH + 1) continue; // out of reach: the watch says it
      if (inGate(me)) {
        const pen = g.pens[0];
        const alongZ = pen ? p.z < pen.min.z || p.z > pen.max.z : false;
        const out = pen ? (alongZ ? (p.z < pen.min.z ? -1 : 1) : p.x < pen.min.x ? -1 : 1) : 1;
        const side = Math.sign(alongZ ? me.z - cz : me.x - cx) || out;
        const to = alongZ ? { x: p.x, y: p.y, z: p.z + side } : { x: p.x + side, y: p.y, z: p.z };
        if (!d.stepTo || !(await d.stepTo(to, GATE_STEP_TICKS)) || cancelled()) continue;
        me = d.me();
        if (!me || inGate(me)) continue;
      }
      if (!g.closing) {
        g.closing = true;
        this.totals.leftOpen++;
      }
      this.log.info(`pen: the gate at ${k} a walk left open is shut before the fight`);
      const r = await d.close(p).catch(() => ({ ok: false }));
      if (r.ok) n++;
    }
    return n;
  }

  /**
   * Track RF31 (Realm check 31: the walk to a fight's orbs in a pen waited 5 s at its crowded gate after each pen job):
   * `to` lies in a pen the body `me` is not in, and every gate of that pen is crowded now: why no walk goes there, in
   * words; undefined: a walk may try.
   */
  behindCrowded(to: Vec3, me: Vec3): string | undefined {
    const pen = this.pens.penAt({ x: to.x, y: Math.floor(to.y + 0.01), z: to.z });
    if (!pen || insidePen(pen, me)) return undefined;
    const gates = penGates({ blockAt: (p) => this.d.blockAt(p) }, pen);
    if (gates.length === 0) return undefined;
    let first: { p: Vec3; who: string } | undefined;
    for (const g of gates) {
      const who = this.crowd(g.p);
      if (!who) return undefined;
      first ??= { p: g.p, who };
    }
    return `they lie in the pen behind its crowded gate at ${cellText(first!.p)} (${first!.who})`;
  }

  /** The walk stands at the gate at p: a tempting food out of the hand (an empty slot, else one with no such food). */
  arrive(p: Vec3): void {
    const h = this.d.hand;
    if (!h || this.pensOf(p).length === 0) return;
    const held = h.slots[h.selected];
    if (!held || !TEMPT_ITEMS.has(bareType(held.name))) return;
    let to = -1;
    for (let i = 0; i < 9 && to < 0; i++) if (!h.slots[i]) to = i;
    for (let i = 0; i < 9 && to < 0; i++) if (!TEMPT_ITEMS.has(bareType(h.slots[i]!.name))) to = i;
    if (to < 0) return;
    h.select(to);
    this.totals.stowed++;
    this.log.info(`pen: ${bareType(held.name)} out of the hand at the gate ${cellText(p)} (animals follow it)`);
  }

  /** The walk gave up on the crowded gate at p (`who`: crowd's words): one line to the owner per gate a minute. */
  gaveUp(p: Vec3, who: string): void {
    this.totals.crowded++;
    const k = cellText(p);
    const t = this.told.get(k);
    if (t !== undefined && this.now() - t < GATE_TELL_MS) return;
    this.told.set(k, this.now());
    this.d.tell?.(`pen: the gate at ${k} stays shut, ${who}`);
  }

  /** The gate at p was seen open: the pen's animals then. */
  opened(p: Vec3): void {
    const pens = this.pensOf(p);
    if (pens.length === 0) return;
    this.totals.opened++;
    const animals = this.animals(pens);
    const g: OpenGate = { pens, ids: new Set(animals.map((e) => e.runtimeId)), kinds: new Map(animals.map((e) => [e.runtimeId, bareType(e.type)])) };
    this.open.set(cellText(p), g);
    if (this.d.close && this.d.me) void this.watch(p, g);
  }

  /** A gate the walk did not close: closed here once it stood open GATE_LEFT_TICKS and the body is clear of it. */
  private async watch(p: Vec3, g: OpenGate): Promise<void> {
    const d = this.d;
    const k = cellText(p);
    const cx = p.x + 0.5;
    const cz = p.z + 0.5;
    let t = 0;
    let clear = 0;
    while (t < GATE_LEFT_MAX) {
      await d.waitTicks(2);
      t += 2;
      if (this.open.get(k) !== g) return; // the walk closed it and said so
      const b = d.blockAt(p);
      const c = b ? classify(b) : undefined;
      if (c?.openable !== 'gate') {
        this.open.delete(k);
        return;
      }
      if (!c.open) {
        this.closed(p, t); // shut by the guard below, or by someone
        return;
      }
      const me = d.me!();
      if (!me || (Math.abs(me.x - cx) < 0.8 && Math.abs(me.z - cz) < 0.8)) {
        clear = 0; // in the gateway
        continue;
      }
      clear += 2;
      if (t < GATE_LEFT_TICKS || clear < GATE_LEFT_CLEAR) continue;
      if (Math.hypot(me.x - cx, me.y + EYE - (p.y + 0.5), me.z - cz) > GATE_LEFT_REACH) continue;
      if (!g.closing) {
        g.closing = true;
        this.totals.leftOpen++;
        this.log.info(`pen: the gate at ${k} was left open by a walk (${t} ticks); closing it`);
      }
      await d.close!(p).catch(() => undefined);
    }
    if (this.open.get(k) !== g) return;
    this.open.delete(k);
    const line = `pen: the gate at ${k} was left open (out of reach for ${Math.round(GATE_LEFT_MAX / 20)} s)`;
    this.log.info(line);
    this.d.tell?.(line);
  }

  /** The gate at p was seen shut again after `ticks` open: GATE_CHECK_TICKS later, the pen's animals are counted. */
  closed(p: Vec3, ticks: number): void {
    const k = cellText(p);
    const was = this.open.get(k);
    this.open.delete(k);
    if (!was) return;
    this.log.info(`pen: the gate at ${k} was open ${ticks} ticks (${was.ids.size} animals in the pen)`);
    void this.d.waitTicks(GATE_CHECK_TICKS).then(() => this.check(p, was));
  }

  private check(p: Vec3, was: OpenGate): void {
    const ents = new Map<bigint, EntityInfo>();
    for (const e of this.d.entities()) ents.set(e.runtimeId, e);
    const out: string[] = [];
    for (const id of was.ids) {
      const e = ents.get(id);
      if (!e) continue; // out of view or dead: not said
      const f = entityFeet(e);
      if (was.pens.some((pen) => withinFence(pen, f))) continue;
      out.push(was.kinds.get(id) ?? bareType(e.type));
    }
    if (out.length === 0) return;
    this.totals.out += out.length;
    const what = out.length === 1 ? a(out[0]!) : `${out.length} animals (${out.join(', ')})`;
    const line = `pen: ${what} got out by the gate at ${cellText(p)}; not chased`;
    this.log.info(line);
    this.d.tell?.(line);
  }
}
