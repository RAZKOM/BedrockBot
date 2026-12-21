// Track K9 (decision 0121 addendum "Upkeep by time", docs/flight.md "Upkeep by time"): a build's two natural points for
// the upkeep decision (skills/items/upkeep.ts, done by tasks/process/repair.ts RepairController.upkeep), kept out of
// chat/commands-build.ts, which only calls them:
// - a fetch round, at home after its take, food and park and before the trip back: the anvil near home is in reach only
//   there (on a Realm a `!repair` sent 8 s after a round found the bot 30 blocks out on its way back: `no anvil within 24
//   blocks`). The trips: the one back now and two a round for the rounds the job still expects (BuildJob.expectedUse),
//   each the distance from here to the build's box (none within flyMin: walked anyway); the digs: the scaffold blocks it
//   still expects to dig, of the throwaway kind carried most (a stone pickaxe made when none is left); the rounds: the
//   blocks still needed beyond what is carried and what is carried (carry or park: a set-aside Mending piece nothing
//   mends at the site takes a slot the rounds could fill).
// - a build's start, at home: what a clear or a replace digs (digsOf), and the trip to a build farther than flyMin.
// The lines the decision gives are said; the alert (no anvil near home, a renewal there worth UPKEEP.askS) once a build.
import { blockMining } from '../data/mining.ts';
import type { Logger } from '../log.ts';
import { SCAFFOLD_PICK } from '../skills/build/runner.ts';
import type { BlockReader } from '../skills/build/sim.ts';
import { blockId, SECTION_CELLS, type BuildSpec, type Cell } from '../skills/build/types.ts';
import { canHarvest } from '../skills/dig/breakTime.ts';
import { THROWAWAY_BLOCKS } from '../skills/survival/keeper.ts';
import type { UpkeepDone, UpkeepUse } from '../tasks/process/repair.ts';
import type { TagLike } from '../core/levels.ts';

/** The upkeep runs at home only: the bot within this many blocks of the home point (a take's chest included). */
export const UPKEEP_HOME = 48;

/** Blocks from `p` to the nearest cell of `box`, sideways (a trip to the build lands off it, by its edge). */
export function boxDistance(box: { min: Cell; max: Cell }, p: { x: number; z: number }): number {
  const dx = p.x < box.min.x ? box.min.x - p.x : p.x > box.max.x + 1 ? p.x - (box.max.x + 1) : 0;
  const dz = p.z < box.min.z ? box.min.z - p.z : p.z > box.max.z + 1 ? p.z - (box.max.z + 1) : 0;
  return Math.hypot(dx, dz);
}

/** What a clear or a replace digs: the cells of its box holding a block the hand does not harvest, and the kind most of them are. */
export function digsOf(spec: BuildSpec, world: BlockReader): { count: number; block: string } | undefined {
  if ((spec.kind !== 'clear' && spec.kind !== 'replace') || !spec.box) return undefined;
  const b = spec.box;
  if ((b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1) > SECTION_CELLS * 4) return undefined;
  const by = new Map<string, number>();
  for (let y = b.min.y; y <= b.max.y; y++)
    for (let x = b.min.x; x <= b.max.x; x++)
      for (let z = b.min.z; z <= b.max.z; z++) {
        const name = world.blockAt({ x, y, z })?.name;
        if (!name) continue;
        const k = blockId(name);
        if (spec.kind === 'replace' && spec.replace && k !== blockId(spec.replace.from)) continue;
        const m = blockMining(k);
        if (!m || m.hardness <= 0 || canHarvest(m, null)) continue;
        by.set(k, (by.get(k) ?? 0) + 1);
      }
  let best: [string, number] | undefined;
  let count = 0;
  for (const e of by) {
    count += e[1];
    if (!best || e[1] > best[1]) best = e;
  }
  return best ? { count, block: best[0] } : undefined;
}

/** What the upkeep step reads of the build's host (chat/commands-build.ts BuildHost). */
export interface UpkeepHost {
  world: BlockReader;
  position(): Cell | undefined;
  home?(): Cell | undefined;
  flyMin?(): number;
  inventory: { count(name: string): number };
  boxed?(name: string): number;
  say(m: string, tag?: TagLike): void;
  log: Logger;
  upkeep?(use: UpkeepUse, cancelled: () => boolean): Promise<UpkeepDone | undefined>;
}

/** What a fetch round's step reads of the job (skills/build/job.ts BuildJob). */
export interface UpkeepJob {
  expectedUse(): { rounds: number; scaffoldDigs: number; need: number; carried: number };
  readonly box: { min: Cell; max: Cell };
  readonly plan: { spec: { label: string } };
}

export class BuildUpkeep {
  private readonly h: UpkeepHost;
  private readonly alert: TagLike;
  /** The builds whose alert (no anvil near home) was said: once a build. */
  private readonly asked = new Set<string>();

  constructor(h: UpkeepHost, alert: TagLike) {
    this.h = h;
    this.alert = alert;
  }

  /** The bot is at home (within UPKEEP_HOME of the home point): the anvil near home is in reach. */
  private atHome(): boolean {
    const h = this.h.home?.();
    const me = this.h.position();
    return !!h && !!me && Math.hypot(me.x - (h.x + 0.5), me.z - (h.z + 0.5)) <= UPKEEP_HOME;
  }

  /** The scaffold kind the digs are priced for: the throwaway kind carried most (cobblestone with none). */
  private scaffoldKind(): string {
    let best: string | undefined;
    let n = 0;
    for (const k of THROWAWAY_BLOCKS) {
      const c = this.h.inventory.count(k) + (this.h.boxed?.(k) ?? 0);
      if (c > n) {
        best = k;
        n = c;
      }
    }
    return best ?? THROWAWAY_BLOCKS[0]!;
  }

  /** A fetch round at home, after its take: the trip back and the rounds left, the scaffold digs left, the slots. */
  async round(job: UpkeepJob, why: string, cancelled: () => boolean): Promise<void> {
    if (!this.h.upkeep || !this.atHome()) return;
    const e = job.expectedUse();
    const me = this.h.position();
    const blocks = me ? boxDistance(job.box, me) : 0;
    const flyMin = this.h.flyMin?.();
    const trips = flyMin !== undefined && blocks > flyMin ? 1 + 2 * e.rounds : 0;
    const use: UpkeepUse = {
      job: 'this build',
      ...(trips > 0 ? { trips: { count: trips, blocks } } : {}),
      ...(e.scaffoldDigs > 0 ? { digs: { count: e.scaffoldDigs, block: this.scaffoldKind(), fallback: SCAFFOLD_PICK } } : {}),
      ...(e.need > 0 && e.carried > 0 ? { rounds: { need: e.need, carried: e.carried, blocks } } : {}),
    };
    if (use.trips || use.digs || use.rounds) await this.ask(job.plan.spec.label, why, use, cancelled);
  }

  /** A build's start at home: a clear's or a replace's digs, the trip to a build farther than flyMin. `step`: says it in `!build status`. */
  async start(spec: BuildSpec, box: { min: Cell; max: Cell } | undefined, fetch: boolean, cancelled: () => boolean, step: () => void): Promise<void> {
    if (!this.h.upkeep || !this.atHome()) return;
    const digs = digsOf(spec, this.h.world);
    const me = this.h.position();
    const blocks = box && me ? boxDistance(box, me) : 0;
    const flyMin = this.h.flyMin?.();
    const use: UpkeepUse = { job: 'this build', ...(flyMin !== undefined && blocks > flyMin ? { trips: { count: 1, blocks } } : {}), ...(digs ? { digs: { ...digs, ...(fetch ? { fallback: SCAFFOLD_PICK } : {}) } } : {}) };
    if (!use.trips && !use.digs) return;
    step();
    await this.ask(spec.label, 'the start', use, cancelled);
  }

  /** The decision asked, its lines said, the alert once a build. */
  private async ask(label: string, why: string, use: UpkeepUse, cancelled: () => boolean): Promise<void> {
    const home = this.h.home?.();
    const r = await this.h.upkeep!({ ...use, ...(home ? { home } : {}) }, cancelled);
    if (!r) return;
    for (const l of r.logs) this.h.log.info(`build ${label}: ${why}: ${l}`);
    for (const l of r.lines) {
      this.h.log.info(`build ${label}: ${why}: ${l}`);
      this.h.say(l);
    }
    if (r.asks.length && !this.asked.has(label)) {
      this.asked.add(label);
      for (const l of r.asks) {
        this.h.log.info(`build ${label}: ${why}: ${l}`);
        this.h.say(l, this.alert);
      }
    }
  }
}
