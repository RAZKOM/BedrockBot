// decision 0110, docs/dev/survival.md "Mending": the hand that holds a damaged Mending piece the bot only
// carries while experience comes in, and gives the hand back after. Mending repairs only what is worn or held when the
// orbs are picked up (skills/survival/mend.ts), and the elytra, a spare tool or a trident are carried between uses; the
// main hand takes any item (the offhand refuses an elytra), so the piece goes there for that moment.
//
// - The furnace (skills/food/cook.ts CookerDeps.mend): before the furnace is opened a piece in the main inventory comes
//   into the hotbar (one swap with the inventory screen; the screen cannot be opened over the furnace's), it is held
//   for each output take (the furnace pays its experience as orbs at the body when the output is taken) and until the
//   orbs are gone, the slot held before comes back, and after the furnace is closed the swap is undone.
// - Orbs near (the watcher, every tick): orbs within ORB_NEAR of the feet with the hand free (no user process, no walk,
//   no fight, the survival kit idle, not gliding) and no hostile that can hurt the bot during the hold (tasks/mend-threat.ts:
//   a path to the bot within what it walks in the hold, a line for a shooter, strike reach, a hit): the same hold, and one
//   short walk to an orb that still lies farther than ORB_PICKED after ORB_WALK_AFTER ticks (a kill's orbs fall 4 to 6
//   blocks off), only with no hostile within MEND_THREAT at all (the body leaves where it stands). A reflex kill and the end
//   of a guard fight leave their orbs this way; while a hostile can reach the bot the blade stays in the hand.
// Every refusal is logged (`mend: not held: ...`) and kept in `refusal` for `!mend`'s end line; a walk to the same orbs
// refused again for the same reason is logged once (Track BK2: RC20 said `no walk to the orbs ... they lie by what I threw
// away` every 13.5 s for 2.5 minutes).
// - The `!mend` mine step (skills/mine/miner.ts MinerDeps.afterOre): after each ore the same hold before the next dig.
// Nothing here takes armour off or touches the offhand: a fight keeps its blade, its shield and its armour.
import { silentLogger, type Logger } from '../log.ts';
import { gearPieces, turnPiece, type GearInventory, type MendPiece } from '../skills/survival/mend.ts';
import { maxDurability } from '../skills/survival/tools.ts';
import type { EntityInfo, Vec3 } from '../world/types.ts';

/** Orbs this near the feet are coming to the body (the game draws them in from about 8 blocks). */
export const ORB_NEAR = 8;
/** A hostile this near: no walk to the orbs (the strict rule where the body walks away; holds: tasks/mend-threat.ts). */
export const MEND_THREAT = 16;
/** A hold (or a prepare) waits at most this many ticks for path probes still running before it gives up. */
export const SETTLE_TICKS = 30;
/** A hold waits this many ticks at least for the orbs to appear (a furnace take: they come with the response). */
export const HOLD_MIN_TICKS = 6;
/**
 * An ore's or a furnace take's hold waits this long at least: the orbs come into view some ticks after the break or
 * the take (measured on the test server: with the 6-tick minimum 3 of 5 points of a coal vein went to the bar, the
 * pickaxe already back in the hand; a take's last point went to the bar in 1 run of 15). The watcher's hold starts on
 * orbs already near and keeps HOLD_MIN_TICKS.
 */
export const HOLD_ORE_MIN_TICKS = 16;
/** ... ends after this many ticks with no orb near ... */
export const HOLD_CLEAR_TICKS = 4;
/** ... and lasts this long at most (measured: an orb summoned at the feet was picked up 0.03 to 3.1 s later). */
export const HOLD_MAX_TICKS = 70;
/** The watcher walks to an orb still farther than ORB_PICKED this many ticks into its hold. */
export const ORB_WALK_AFTER = 20;
/** An orb this near the feet is being picked up. */
export const ORB_PICKED = 1.5;
/** a preselect not claimed by its hold within this long (ms) gives the hand back. */
export const PRESELECT_MS = 1500;
/** After a watcher hold that mended nothing, no watcher hold for this long (orbs that lie out of reach). */
export const WATCH_QUIET_TICKS = 200;
/**
 * Track RF9 (F5): no walk to orbs that lie this near one of the bot's own throws (blocks): the walk ends within 0.8 of
 * the orb and the body picks items up about 1.3 from its centre, so the throw would come back (on a live world the walk
 * to a kill's orbs picked up the 7 rotten flesh the bot had just thrown away there).
 */
export const ORB_THROW_R = 2.5;
/** A hold the hand was taken from within this many ticks never held (a fight starting): it is not counted as one. */
export const HOLD_TAKEN_TICKS = 2;
/**
 * Track XP1: a hold whose selection a server packet moved (no select of the client's own: the equipment packet of a
 * fishing rod's wear after its reel crosses the hold's select) selects the piece again, this many times at most.
 */
export const HOLD_RESELECT = 3;
/**
 * Track RF10 (W6): a hold a hostile ended within this many ticks that mended nothing is no hold either (a phantom 24 to
 * 31 blocks off ended live holds after 2 and 3 ticks; each was counted as a hold that mended nothing).
 */
export const HOLD_CUT_TICKS = HOLD_MIN_TICKS;

export interface MendHandDeps {
  inventory: GearInventory;
  select(slot: number): void;
  /** Two inventory slots exchanged (the survival kit's swap: the inventory screen). */
  swap(a: number, b: number): Promise<{ ok: boolean; reason?: string }>;
  /** A stack moved into an empty slot (the survival kit's moveSlot: the inventory screen, the enchantments kept). */
  move?(from: number, to: number): Promise<{ ok: boolean; reason?: string }>;
  entities(): ReadonlyMap<bigint, EntityInfo>;
  position(): Vec3;
  /**
   * The watcher's walk to an orb that lies (a kill's orbs fall 4 to 6 blocks off and were not drawn in: measured), feet
   * within 1 of it, no digging, a few seconds at most; ok when it got there. Without it no walk.
   */
  walkTo?(p: Vec3): Promise<boolean>;
  /** Track RF9 (F5): where the bot's own throws lie (skills/inventory/thrown.ts throwSpots): no walk to orbs by them. */
  throws?(): readonly Vec3[];
  /** A hostile that can hurt the bot during a hold (tasks/mend-threat.ts holdThreat), or undefined; `pending`: only a probe running. */
  threat(): { why: string; pending?: boolean } | undefined;
  /** The strict rule for a walk away from where the bot stands: a hostile within MEND_THREAT (its line), or undefined. */
  near?(): string | undefined;
  /**
   * the walk to the orbs at `to` (tasks/mend-threat.ts walkThreat with the strict rule first): why not, or
   * undefined; `pending`: a path probe still running (asked again for up to SETTLE_TICKS). Without it the strict rule (near).
   */
  walkBlocked?(to: Vec3): { why: string; pending?: boolean } | undefined;
  /** The hand is free for the watcher: no user process, no walk, no fight, the kit idle, not gliding. */
  handFree(): boolean;
  /**
   * Track FR7 (W2): who took the body from the watcher's hold since it began (a trip that owns it: RF11's own(), a user
   * process), or undefined. The watcher's hold ends at once (its walk to the orbs is stopped by its own wiring): on the
   * Realm a hold's walk begun 0.1 s before a `!fly` walked on through the takeoff and the climb.
   */
  taken?(): string | undefined;
  /**
   * Track K12 (`fightOrbs`): the only thing that keeps the hand from being free is the walk home after a fight (the
   * low-priority home return). With orbs near the watcher stops that walk (pauseHome), holds and walks to the orbs, and
   * starts it again (resumeHome); once a walk home: the one it started again is not stopped.
   */
  homeWalk?(): boolean;
  pauseHome?(): void;
  resumeHome?(): void;
  /**
   * Track K12 (`fightOrbs`): the only thing that keeps the hand from being free is the walk to a fight's drops (it runs
   * only with no other hostile within 16 and crosses the kill's orbs): the watcher holds while it goes, with no walk of
   * its own.
   */
  dropWalk?(): boolean;
  /**
   * Track RF10 (W5): after a watcher hold that walked to orbs, the body still its own: what that walk picked up of the
   * junk (a kill's rotten flesh the collect left lying by the orbs) goes the junk way (thrown away, as after a collect).
   */
  afterWalk?(): Promise<void>;
  /** `mendOnTheWay` and the worn-tool limits. */
  settings(): { on: boolean; toolWearLimit: number; mendAt: number };
  waitTicks(n: number): Promise<void>;
  log?: Logger;
}

/** A piece brought into the hotbar for a hold (undone after). */
export interface MendPrep {
  piece: MendPiece;
  /** The hotbar slot it is held in. */
  hot: number;
  /** The swap or move that brought it there (undone after), when it was in the main inventory: slot a hotbar, b where it was. */
  swapped?: { a: number; b: number; move?: boolean };
}

export interface HoldResult {
  piece?: string;
  before?: number;
  after?: number;
  /**
   * Why no hold: off, none (no damaged Mending piece only carried), hostile, busy, swap failed; Track XP1 (round 10, W3),
   * a hold that mended nothing: `taken` (the hand was taken), `hostile`, `gone` (the orbs went elsewhere: the bar, another
   * player), `unreached` (they still lay near when its time ran out: orbs that do not come).
   */
  why?: string;
}

/** Orbs within `r` of `at`. */
export function orbsNear(entities: ReadonlyMap<bigint, EntityInfo>, at: Vec3, r = ORB_NEAR): number {
  let n = 0;
  for (const e of entities.values()) if (e.type.endsWith('xp_orb') && Math.hypot(e.pos.x - at.x, e.pos.y - at.y, e.pos.z - at.z) <= r) n++;
  return n;
}

/** The nearest orb within `r` of `at`. */
export function nearestOrb(entities: ReadonlyMap<bigint, EntityInfo>, at: Vec3, r = ORB_NEAR): { p: Vec3; d: number; id: bigint } | undefined {
  let best: { p: Vec3; d: number; id: bigint } | undefined;
  for (const e of entities.values()) {
    if (!e.type.endsWith('xp_orb')) continue;
    const d = Math.hypot(e.pos.x - at.x, e.pos.y - at.y, e.pos.z - at.z);
    if (d <= r && (!best || d < best.d)) best = { p: { ...e.pos }, d, id: e.runtimeId };
  }
  return best;
}

/**
 * The hotbar slot a piece in the main inventory is swapped into: one that is not held and holds an item without
 * durability other than rockets (a block, food: the hand keeps its blade or tool, the flight its rockets), the last
 * such first; undefined when there is none (no hold: a swap would take a blade or a tool out of the hotbar).
 */
export function hotbarFor(slots: readonly ({ name: string; count: number } | null)[], selected: number): number | undefined {
  for (let i = 8; i >= 0; i--) {
    const s = slots[i];
    if (i === selected || !s || s.count <= 0) continue;
    if (maxDurability(s.name) !== undefined || s.name === 'firework_rocket') continue;
    return i;
  }
  return undefined;
}

export class MendHand {
  private readonly d: MendHandDeps;
  private readonly log: Logger;
  private running = false;
  /** Uses mended in holds, by why (`furnace`, `orbs`, `ore`), and the holds made. */
  readonly stats: { holds: number; walks: number; uses: Record<string, number>; skipped: Record<string, number> } = { holds: 0, walks: 0, uses: {}, skipped: {} };
  /** `!mend <piece>`: the turn goes to this kind only (held pieces too); undefined: the rule's choice. */
  want: string | undefined;
  /** A `!mend` job runs: the holds are on whatever `mendOnTheWay` says, and the miner holds after each ore. */
  job = false;
  /** The last refusal's line (`not held: ...`): `!mend` names it for a step that mended nothing. */
  refusal: string | undefined;

  constructor(d: MendHandDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
  }

  get busy(): boolean {
    return this.running;
  }

  /** Holds are on: `mendOnTheWay`, or a `!mend` job. */
  on(): boolean {
    return this.job || this.d.settings().on;
  }

  /** The miner's hook (MineDeps.afterOre): in a `!mend` job only, a hold while the ore's orbs come. */
  async afterOre(): Promise<void> {
    if (!this.job) return;
    await this.catchOrbs('ore');
  }

  private pieces(): MendPiece[] {
    const s = this.d.settings();
    return gearPieces(this.d.inventory, s.toolWearLimit, s.mendAt);
  }

  /** The piece that would get the hand now (undefined: none, or the setting off). */
  turn(force = false): MendPiece | undefined {
    if (!force && !this.on()) return undefined;
    return turnPiece(this.pieces(), this.want);
  }

  private skip(why: string): HoldResult {
    this.stats.skipped[why] = (this.stats.skipped[why] ?? 0) + 1;
    return { why };
  }

  /** the uses left of each worn or offhand Mending piece (`name#slot`), for the hold's line. */
  private wornUses(): Map<string, number> {
    return new Map(this.pieces().filter((p) => p.mending && (p.where === 'worn' || p.where === 'offhand')).map((p) => [`${p.name}#${p.where}${p.slot}`, p.left]));
  }

  /** why no walk to orbs at `to` now (walkBlocked, else the strict rule), or undefined. */
  private walkBlock(to: Vec3): { why: string; pending?: boolean } | undefined {
    // Track RF9 (F5): not onto what the bot threw away (the walk would pick it back up)
    if ((this.d.throws?.() ?? []).some((t) => Math.hypot(t.x - to.x, t.z - to.z) <= ORB_THROW_R && Math.abs(t.y - to.y) <= 2)) return { why: 'they lie by what I threw away (the walk would pick it back up)' };
    if (this.d.walkBlocked) return this.d.walkBlocked(to);
    const n = this.d.near?.();
    return n ? { why: n } : undefined;
  }

  /** A refusal: logged, counted and kept for `!mend`'s end line (`quiet`: counted and kept, logged at debug only). */
  private refuse(line: string, quiet = false): void {
    this.refusal = line;
    this.stats.skipped.refused = (this.stats.skipped.refused ?? 0) + 1;
    if (quiet) this.log.debug(`mend: ${line} (said already)`);
    else this.log.info(`mend: ${line}`);
  }

  /** Track BK2: the orbs a walk to was refused for (their id) and why, its numbers left out: said once for those orbs. */
  private readonly walkSaid = new Map<bigint, string>();

  /** A walk to the orb `o` refused: logged once for that orb and that reason (a later hold's refusal at debug). */
  private refuseWalk(o: { d: number; id: bigint }, why: string): void {
    const ents = this.d.entities();
    for (const id of [...this.walkSaid.keys()]) if (!ents.has(id)) this.walkSaid.delete(id);
    const key = why.replace(/\d+(\.\d+)?/g, '#');
    const said = this.walkSaid.get(o.id) === key;
    this.walkSaid.set(o.id, key);
    this.refuse(`no walk to the orbs ${o.d.toFixed(1)} blocks off: ${why}`, said);
  }

  /** The hold rule now, after waiting up to SETTLE_TICKS for path probes still running (a pending verdict alone). */
  private async settle(): Promise<{ why: string; pending?: boolean } | undefined> {
    let t = this.d.threat();
    for (let i = 0; t?.pending === true && i < SETTLE_TICKS; i += 2) {
      await this.d.waitTicks(2);
      t = this.d.threat();
    }
    return t;
  }

  /**
   * Bring the turn piece into the hotbar (a swap with the inventory screen when it is in the main inventory). Not with a
   * container open (the furnace calls this before it opens). Undefined: nothing to hold (`why` in the log only).
   */
  async prepare(force = false): Promise<MendPrep | undefined> {
    // a `!mend` job's piece already in the hotbar (stage): held from there, nothing to undo per hold (also when the
    // ore's preselect has it in the hand already, which the turn rule, for pieces only carried, does not count)
    const st = this.staged;
    if (st && this.d.inventory.slots[st.hot]?.name === st.piece.name && (force || this.on())) {
      const cur = this.pieces().find((x) => x.slot === st.hot && x.name === st.piece.name && (x.where === 'held' || x.where === 'carried'));
      if (cur?.mending && cur.left < cur.max) return { piece: { ...cur, slot: st.hot }, hot: st.hot };
    }
    const p = this.turn(force);
    if (!p) return undefined;
    const threat = await this.settle();
    if (threat) {
      this.refuse(`not held: ${threat.why}`);
      return undefined;
    }
    if (p.slot < 9) return { piece: p, hot: p.slot };
    const inv = this.d.inventory;
    // an empty hotbar slot first (a move displaces nothing), else one holding no tool, weapon or rocket (a swap)
    let empty: number | undefined;
    for (let i = 0; i < 9 && this.d.move; i++) if (i !== inv.selected && !inv.slots[i]) empty = empty ?? i;
    if (empty !== undefined && this.d.move) {
      const m = await this.d.move(p.slot, empty);
      if (m.ok) return { piece: { ...p, slot: empty }, hot: empty, swapped: { a: empty, b: p.slot, move: true } };
    }
    const h = hotbarFor(inv.slots, inv.selected);
    if (h === undefined) {
      this.refuse(`not held: no hotbar slot free of tools, weapons and rockets to bring the ${p.name} into`);
      return undefined;
    }
    const r = await this.d.swap(h, p.slot);
    if (!r.ok) {
      this.refuse(`not held: could not bring the ${p.name} into the hotbar (${r.reason ?? 'refused'})`);
      return undefined;
    }
    return { piece: { ...p, slot: h }, hot: h, swapped: { a: h, b: p.slot } };
  }

  /** the hand put on the staged piece at an ore's break (preselect), not yet claimed by its hold. */
  private pre: { prev: number; hot: number } | undefined;

  /**
   * the `!mend` ore hold: the digger's onPredict hook, the input with the ore's break gone out: the staged piece
   * into the hand now, before the server's answer (the ore's orbs fly 3 to 4 blocks to the body and were picked up as the
   * hold began: measured in docs/dev/survival.md "Every point accounted"). The hold that follows (afterOre) keeps it and
   * gives back the slot held before; unclaimed for PRESELECT_MS (a dig that failed) it goes back by itself. Only in a job,
   * with the piece staged and no hostile that can hurt the bot.
   */
  preselect(): void {
    const st = this.staged;
    const inv = this.d.inventory;
    if (!this.job || !st || this.running || this.pre) return;
    if (inv.slots[st.hot]?.name !== st.piece.name || inv.selected === st.hot) return;
    if (this.d.threat()) return;
    const pre = { prev: inv.selected, hot: st.hot };
    this.pre = pre;
    this.d.select(st.hot);
    setTimeout(() => {
      if (this.pre === pre) this.dropPre();
    }, PRESELECT_MS);
  }

  /** An unclaimed preselect: the slot held before back. */
  private dropPre(): void {
    const pre = this.pre;
    this.pre = undefined;
    if (pre && !this.running && this.d.inventory.selected === pre.hot) this.d.select(pre.prev);
  }

  /** A `!mend` job's piece brought into the hotbar once for the whole job (the per-ore swap is slower than the orbs). */
  private staged: MendPrep | undefined;

  /** a `!mend` job starts: its turn piece into the hotbar until unstage (the holds only select it). */
  async stage(): Promise<void> {
    await this.unstage();
    const p = await this.prepare(true);
    this.staged = p;
    if (p?.swapped) this.log.info(`mend: the ${p.piece.name} in hotbar slot ${p.hot} for the job`);
  }

  /** The job's end: the staged piece back where it was. */
  async unstage(): Promise<void> {
    const s = this.staged;
    this.staged = undefined;
    await this.unprepare(s);
  }

  /** Undo a prepare's swap (when both slots still hold what the swap put there). */
  async unprepare(prep: MendPrep | undefined): Promise<void> {
    if (!prep?.swapped) return;
    const inv = this.d.inventory;
    const { a, b, move } = prep.swapped;
    if (inv.slots[a]?.name !== prep.piece.name) return;
    // back where it was: by a move when that slot is empty now (the furnace took the stack the swap put there), else by
    // the swap back; a move whose slot was filled meanwhile leaves the piece in the hotbar
    const back = !inv.slots[b] ? (this.d.move ? this.d.move(a, b) : undefined) : move ? undefined : this.d.swap(a, b);
    if (!back) return;
    const r = await back;
    if (!r.ok) this.log.info(`mend: the ${prep.piece.name} stays in hotbar slot ${a} (${r.reason ?? 'refused'})`);
  }

  /**
   * Hold the prepared piece in the hand while orbs come (`act`: the take that pays them, run with the piece held), then
   * the slot held before comes back. Not made, or ended at once, when a hostile can hurt the bot (the hold rule; probes
   * still running are waited for up to SETTLE_TICKS before the take).
   */
  async hold<T>(prep: MendPrep, why: string, act?: () => Promise<T>): Promise<{ hold: HoldResult; value?: T }> {
    const inv = this.d.inventory;
    const before = inv.slots[prep.hot];
    if (before?.name !== prep.piece.name) {
      const hold = this.skip('moved');
      return act ? { hold, value: await act() } : { hold };
    }
    // a hand the ore's dig put on the piece already (preselect) gives back the slot held before it
    const pre = this.pre;
    this.pre = undefined;
    const prev = pre?.hot === prep.hot && inv.selected === prep.hot ? pre.prev : inv.selected;
    const left0 = prep.piece.left;
    // the worn (and offhand) Mending pieces take their share of the orbs (each orb whole to one piece): counted
    const worn0 = this.wornUses();
    let ticks = 0;
    let seen = 0;
    // why the hold ended, for its line (a hold that ends at once mends nothing: the line must say what ended it)
    let ended = 'the time limit';
    /** Track RF9 (W12): the hand was taken back before the hold held (a fight starting): no hold at all. */
    let takenAtOnce = false;
    const first = await this.settle();
    if (first) {
      if (inv.selected === prep.hot && prev !== prep.hot) this.d.select(prev);
      this.refuse(`not held for ${why}: ${first.why}`);
      const hold = this.skip('hostile');
      return act ? { hold, value: await act() } : { hold };
    }
    this.running = true;
    let value: T | undefined;
    try {
      if (prev !== prep.hot) this.d.select(prep.hot);
      let mine = inv.selects;
      let reselects = 0;
      await this.d.waitTicks(1);
      if (act) value = await act();
      let clear = 0;
      let walked = false;
      for (; ticks < HOLD_MAX_TICKS; ticks++) {
        const t = ticks;
        await this.d.waitTicks(1);
        const threat = this.d.threat();
        if (threat) {
          ended = `a hostile (${threat.why})`;
          this.refusal = `hold ended: ${threat.why}`;
          break;
        }
        // (Track FR7, W2: the watcher's holds give the body to a trip or a job the moment one takes it)
        const took = why === 'orbs' || why === 'drops' ? this.d.taken?.() : undefined;
        if (took) {
          ended = `the hand was taken: ${took}`;
          break;
        }
        if (inv.selected !== prep.hot && mine !== undefined && inv.selects === mine && reselects < HOLD_RESELECT) {
          // the server's packet moved the model's selection, no skill took the hand: the piece again
          reselects++;
          this.d.select(prep.hot);
          mine = inv.selects;
          continue;
        }
        if (inv.selected !== prep.hot) {
          ended = `the hand was taken (hotbar slot ${inv.selected}: ${inv.slots[inv.selected]?.name ?? 'empty'})`; // a skill took the hand
          takenAtOnce = t < HOLD_TAKEN_TICKS;
          break;
        }
        // orbs that lie where they fell (a kill's, an ore's, a furnace's behind its block): one short walk to the nearest
        // (the hold goes on meanwhile); not during a furnace take, whose window is open, nor on the walk to a fight's drops (it goes there),
        // nor at a fishing bank (the catch's orbs come to the body; a step there can be into the water)
        if (why !== 'furnace' && why !== 'drops' && why !== 'fish' && !walked && t >= ORB_WALK_AFTER && this.d.walkTo) {
          const o = nearestOrb(this.d.entities(), this.d.position());
          const block = o && o.d > ORB_PICKED ? this.walkBlock(o.p) : undefined;
          // (a probe still running: asked again for up to SETTLE_TICKS, then the walk is refused)
          if (o && block?.pending && t < ORB_WALK_AFTER + SETTLE_TICKS) {
            // wait
          } else if (o && block) {
            walked = true; // asked once a hold
            this.refuseWalk(o, block.why);
          } else if (o && o.d > ORB_PICKED) {
            walked = true;
            if (this.mayWalk(why, o)) {
              this.stats.walks++;
              this.walkedNow = true;
              await this.d.walkTo(o.p);
              continue;
            }
          }
        }
        const n = orbsNear(this.d.entities(), this.d.position());
        seen = Math.max(seen, n);
        clear = n === 0 ? clear + 1 : 0;
        if (t >= (why === 'orbs' || why === 'drops' ? HOLD_MIN_TICKS : HOLD_ORE_MIN_TICKS) && clear >= HOLD_CLEAR_TICKS) {
          ended = 'no orb near';
          break;
        }
      }
    } finally {
      if (inv.selected === prep.hot && prev !== prep.hot) this.d.select(prev);
      this.running = false;
    }
    const now = this.pieces().find((x) => x.name === prep.piece.name && (x.slot === prep.hot || x.where === 'held')) ?? undefined;
    const after = now?.left ?? left0;
    if (takenAtOnce && after <= left0) {
      // Track RF9 (W12): on a live dawn two elytra holds `lasted 0 ticks` as a fight took the hand: counted as holds that
      // mended nothing, they quieted the watcher for the orbs they left
      this.stats.skipped.taken = (this.stats.skipped.taken ?? 0) + 1;
      this.log.info(`mend: no hold of the ${prep.piece.name} for ${why}: ${ended} at once`);
      return { hold: { why: 'taken' }, ...(act ? { value: value as T } : {}) };
    }
    if (ended.startsWith('a hostile') && ticks < HOLD_CUT_TICKS && after <= left0) {
      // Track RF10 (W6): a hostile ended it before it held (a far phantom's line came and went): no hold either; the
      // watcher tries again once the hostile is gone (not quiet)
      this.stats.skipped.cut = (this.stats.skipped.cut ?? 0) + 1;
      this.log.info(`mend: no hold of the ${prep.piece.name} for ${why} (ended: ${ended} after ${ticks} ticks)`);
      return { hold: { why: 'hostile' }, ...(act ? { value: value as T } : {}) };
    }
    const worn = this.wornUses();
    const wornGain = [...worn].filter(([k, v]) => v > (worn0.get(k) ?? v)).map(([k, v]) => `${k.replace(/#.*$/, '')} +${v - worn0.get(k)!}`);
    if (after <= left0 && wornGain.length === 0) {
      // Track XP1 (round 10, W3): a hold that mended nothing (19 to 53 ticks with orbs near, 1308 -> 1308; 21 ticks and the
      // hand taken) was counted as a hold and quieted the watcher for the orbs it left. Not a hold; the watcher stays
      // quiet for those orbs only when they still lie near at the time limit (orbs that do not come), so a hand taken
      // or a hostile lets the next hold take them once it is free
      const cause = ended.startsWith('a hostile') ? 'hostile' : ended.startsWith('the hand was taken') ? 'taken' : ended === 'the time limit' && orbsNear(this.d.entities(), this.d.position()) > 0 ? 'unreached' : 'gone';
      this.stats.skipped.nothing = (this.stats.skipped.nothing ?? 0) + 1;
      this.log.info(`mend: the hold of the ${prep.piece.name} for ${why} mended nothing in ${ticks} ticks (orbs near: ${seen}; ended: ${ended}): not counted`);
      return { hold: { piece: prep.piece.name, before: left0, after, why: cause }, ...(act ? { value: value as T } : {}) };
    }
    this.stats.holds++;
    if (after > left0) this.stats.uses[why] = (this.stats.uses[why] ?? 0) + (after - left0);
    this.log.info(`mend: held the ${prep.piece.name} for ${why} ${ticks} ticks (orbs near: ${seen}; ended: ${ended}): ${left0} -> ${after}/${prep.piece.max}${wornGain.length ? `; worn: ${wornGain.join(', ')}` : ''}`);
    return { hold: { piece: prep.piece.name, before: left0, after, ...(ended.startsWith('a hostile') ? { why: 'hostile' } : {}) }, ...(act ? { value: value as T } : {}) };
  }

  /**
   * A furnace job's end (the window closed): orbs of its takes still lying within ORB_NEAR (measured: 2 runs of 15 the
   * take's hold ran its 70 ticks with 2 orbs near that never came) are walked to with the piece held; then the piece
   * goes back.
   */
  async finish(prep: MendPrep | undefined): Promise<void> {
    try {
      if (prep && !this.running && !this.d.threat() && orbsNear(this.d.entities(), this.d.position()) > 0) await this.hold(prep, 'furnace orbs');
    } finally {
      await this.unprepare(prep);
    }
  }

  /** prepare, hold, unprepare: the watcher's and the miner's hold (no container open). */
  async catchOrbs(why: string, force = false): Promise<HoldResult> {
    if (this.running) return this.skip('busy');
    if (!force && !this.on()) return this.skip('off');
    const threat = this.d.threat();
    if (threat && !threat.pending) {
      this.dropPre();
      this.refuse(`not held for ${why}: ${threat.why}`);
      return this.skip('hostile');
    }
    this.running = true;
    let prep: MendPrep | undefined;
    try {
      prep = await this.prepare(force);
    } finally {
      this.running = false;
    }
    if (!prep) {
      this.dropPre();
      return this.skip('none');
    }
    this.walkedNow = false;
    try {
      return (await this.hold(prep, why)).hold;
    } finally {
      await this.unprepare(prep);
      // Track RF10 (W5): what the walk to the orbs picked up of the junk goes the junk way, while the body is still the
      // watcher's (a walk home it stopped waits for it; a command or a fight that came meanwhile has the body: nothing)
      if (why === 'orbs' && this.walkedNow && this.d.afterWalk && (this.homeWaits || this.d.handFree())) {
        this.running = true;
        try {
          await this.d.afterWalk();
        } catch (err) {
          this.log.warn(`mend: after the walk to the orbs: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          this.running = false;
        }
      }
      this.walkedNow = false;
      this.resumeHome();
    }
  }

  /** The hold under way walked to orbs (catchOrbs: the junk that walk picked up goes after it). */
  private walkedNow = false;
  /**
   * Track RF10 (F2): a walk home the watcher stopped for the orbs, to start again once its hold (and the junk after it)
   * is over, whichever path stopped it: the watcher's own at the hold's start (`fightOrbs`), or the hold's walk to the
   * orbs when a walk home began during the hold (on a live night the walk home began 20 ms after the hold, the walk to
   * the orbs cut it 1 s later, and the bot stood 10 to 12 blocks from home for 2 minutes).
   */
  private homeWaits = false;

  /** The stopped walk home starts again (once a walk: the one started again is not stopped by the watcher). */
  private resumeHome(): void {
    if (!this.homeWaits) return;
    this.homeWaits = false;
    this.homeResumed = true;
    this.d.resumeHome?.();
  }

  /**
   * Track RF10 (F2): may the watcher's hold walk to its orbs now? The walk takes the body: with the hand free (nothing
   * else moves the body) yes; with a walk home under way it stops that walk first (it starts again after the hold);
   * with anything else (a command, a fight, the kit) no walk: it would cut that work. Only the watcher's holds (`orbs`):
   * a `!mend` job's ore hold and a furnace's are the job's own.
   */
  private mayWalk(why: string, o: { d: number; id: bigint }): boolean {
    if (why !== 'orbs' || this.homeWaits || this.d.handFree()) return true;
    if (this.d.homeWalk?.() === true && this.d.pauseHome) {
      this.d.pauseHome();
      this.homeWaits = true;
      this.log.info('mend: the orbs of the fight first, then home');
      return true;
    }
    this.refuseWalk(o, 'the body is busy');
    return false;
  }

  /**
   * Watcher ticks; before quietUntil the orbs a hold that mended nothing left near (quietOrbs: orbs that do not come)
   * start no hold. Track K12: only those: a new kill's orbs start one at once (a quiet for every orb let points of a
   * busy night go to the bar with the hand free).
   */
  private ticks = 0;
  private quietUntil = 0;
  private quietOrbs = new Set<bigint>();

  /** The orbs within ORB_NEAR now (their ids). */
  private orbIdsNear(): Set<bigint> {
    const me = this.d.position();
    const out = new Set<bigint>();
    for (const e of this.d.entities().values()) if (e.type.endsWith('xp_orb') && Math.hypot(e.pos.x - me.x, e.pos.y - me.y, e.pos.z - me.z) <= ORB_NEAR) out.add(e.runtimeId);
    return out;
  }

  /** The walk home the watcher stopped once already is going on again (not stopped twice). */
  private homeResumed = false;

  /** The watcher (every tick): orbs near with the hand free and no hostile that can hurt the bot: a hold. */
  tick(): void {
    this.ticks++;
    if (this.running) return;
    // (the walk home after a fight: the orbs first, once a walk; a fight or a job since: the next walk home may be stopped)
    const free = this.d.handFree();
    const walkHome = !free && this.d.homeWalk?.() === true;
    // (the walk to a fight's drops: held while it goes over the orbs)
    const drops = !free && !walkHome && this.d.dropWalk?.() === true;
    if (!free && !walkHome) this.homeResumed = false;
    if (!this.on()) return;
    const near = this.orbIdsNear();
    if (this.ticks < this.quietUntil) for (const id of this.quietOrbs) near.delete(id);
    if (near.size === 0) return;
    const home = walkHome && !this.homeResumed && !!this.d.pauseHome;
    if ((!free && !home && !drops) || this.d.threat()) return;
    if (!this.turn()) return;
    if (home) {
      this.d.pauseHome!();
      this.homeWaits = true;
      this.log.info('mend: the orbs of the fight first, then home');
    }
    void this.catchOrbs(drops ? 'drops' : 'orbs')
      .then((r) => {
        // (orbs that did not come: quiet; a hold a hostile ended or never let start, or whose hand was taken, is tried again
        // once it is free; Track XP1 (round 10, W3): one that mended nothing quiets only for orbs still near at its time limit)
        if (r.why === 'unreached' || (r.piece === undefined && r.why !== 'hostile' && r.why !== 'taken')) {
          this.quietUntil = this.ticks + WATCH_QUIET_TICKS;
          this.quietOrbs = this.orbIdsNear();
        }
      })
      .catch((err: unknown) => this.log.warn(`mend: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => this.resumeHome()); // (a hold that never started: the walk home it stopped starts again too)
  }
}
