// The bot's fishing, for whoever wants fish or the experience of a catch: `!fish` and the food chore (index.ts), mending.
//
//   const job = new FishJob({ around, within: 24, n: 6 });
//   while (!(await fishing.run(job, cancelled))) …         // false: cancelled; run again, it goes on where it was
//
// A stand that did not work is not offered to anyone again: for an hour when its casts missed the water, for as long as the
// bot runs when no walk reached it.
import { service, serviceKey } from '../../core/services.ts';
import { plural } from '../../core/style.ts';
import { HOME_CHESTS } from '../../skills/home/logistics.ts';
import { pathBlocks, probePath } from '../../skills/home/reach.ts';
import { nearWay } from '../../skills/nav/nearway.ts';
import { supplyOf } from '../../skills/supply/supply.ts';
import { SURVIVAL } from '../../skills/survival/index.ts';
import { classAt, worldSource } from '../../skills/terrain/query.ts';
import type { CommandDeps } from '../../tasks/process/deps.ts';
import { FOOD_CHORE } from '../../tasks/process/food.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { findFishSpots, Fisher, FISH_ROD, type FishCells, type FishSearchInfo, type FishSpot } from './cast.ts';
import type { FishJob} from './job.ts';
import { bestRod, rankStands, rodLeft, rodLure, rodRank, ROD_USES, type FishBody } from './job.ts';

export const FISHING = serviceKey<Fishing>('fishing');

/** Stands whose walk is planned before one is chosen, and what each plan may cost. */
const PROBE_STANDS = 8;
const PROBE = { nodes: 8000, ms: 200, body: true } as const;
const DRY_MS = 3_600_000;
/** A place found stays the answer this long (ms): mending asks every few seconds. */
const SPOT_MS = 60_000;
/** A rod in the chests at home counts for this many uses (its wear shows once it is taken). */
const HOME_ROD_USES = 64;

const words = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

export interface RodKnown {
  at: 'carried' | 'home';
  uses: number;
  lure: number;
  item?: ItemStack;
}

export class Fishing {
  /** The job that ran last, and whether it runs now. */
  job: FishJob | undefined;
  busy = false;
  private readonly d: CommandDeps;
  private readonly mobility: NonNullable<CommandDeps['mobility']>;
  private readonly inv: NonNullable<CommandDeps['world']>['inventory'];
  private readonly cells: FishCells;
  private readonly fisher: Fisher;
  private readonly left = new Map<string, { at: Vec3; until: number }>();
  private readonly found = new Map<string, { at: number; spot: FishSpot | string }>();

  constructor(d: CommandDeps, world: NonNullable<CommandDeps['world']>, mobility: NonNullable<CommandDeps['mobility']>, pve: NonNullable<CommandDeps['pve']>) {
    this.d = d;
    this.mobility = mobility;
    this.inv = world.inventory;
    const src = worldSource(world);
    this.cells = (x, y, z) => classAt(src, x, y, z);
    this.fisher = new Fisher({ loop: mobility.loop, source: d.conn, inventory: this.inv, select: (slot) => void pve.hotbar.select(slot), entities: () => world.entities, cells: this.cells, log: d.log });
  }

  private limit(): number {
    return this.d.settings.get('toolWearLimit');
  }

  /** The best rod carried, else one in the chests at home while they are in reach. */
  rod(): RodKnown | undefined {
    const slot = bestRod(this.inv.slots, this.limit());
    if (slot !== undefined) {
      const item = this.inv.slots[slot]!;
      return { at: 'carried', uses: rodLeft(item, this.limit()), lure: rodLure(item), item };
    }
    const home = service(this.d.task, HOME_CHESTS);
    if (!home?.inReach().inReach || !((supplyOf(this.d.task)?.available(FISH_ROD).home ?? 0) > 0)) return undefined;
    const lure = Math.max(0, ...home.records().filter((r) => (r.contents[FISH_ROD] ?? 0) > 0).map((r) => r.lure ?? 0));
    return { at: 'home', uses: HOME_ROD_USES, lure };
  }

  /** The nearest place to fish within `r` of `at` by its cast alone (no walk to it planned), or why there is none. */
  spot(at: Vec3, r: number): FishSpot | string {
    const key = `${Math.floor(at.x)},${Math.floor(at.y)},${Math.floor(at.z)},${r}`;
    const known = this.found.get(key);
    if (known && Date.now() - known.at < SPOT_MS) return known.spot;
    for (const [k, f] of this.found) if (Date.now() - f.at >= SPOT_MS) this.found.delete(k);
    const info: FishSearchInfo = { tried: 0 };
    const spot = this.search(at, r, 1, info)[0] ?? this.none(at, r, info);
    this.found.set(key, { at: Date.now(), spot });
    return spot;
  }

  /** Fishes until `job` is over (true) or cancelled (false: run it again to go on). */
  async run(job: FishJob, cancelled: () => boolean): Promise<boolean> {
    this.job = job;
    this.busy = true;
    try {
      return await job.run(this.body(), cancelled);
    } finally {
      if (this.job === job) this.busy = false;
    }
  }

  private search(at: Vec3, r: number, max: number, info: FishSearchInfo, skip?: (stand: Vec3) => boolean): FishSpot[] {
    const now = Date.now();
    for (const [k, l] of this.left) if (l.until <= now) this.left.delete(k);
    const given = (p: Vec3): boolean => [...this.left.values()].some(({ at: q, until }) => (until === Infinity ? words(p) === words(q) : Math.abs(p.x - q.x) <= 1 && Math.abs(p.y - q.y) <= 1 && Math.abs(p.z - q.z) <= 1));
    return findFishSpots(this.cells, at, r, 8, (p) => given(p) || (skip?.(p) ?? false), max, info);
  }

  private none(at: Vec3, r: number, { tried, water }: FishSearchInfo): string {
    const given = [...this.left.values()].filter((l) => Math.hypot(l.at.x - at.x, l.at.z - at.z) <= r + 1).length;
    const tail = given ? `; ${plural(given, 'stand')} given up before` : '';
    if (!water) return `no open water within ${r} blocks a cast reaches (2 deep, a dry bank by it)${tail}`;
    return `no stand within ${r} blocks casts into the water (${plural(tried, 'stand')} tried); the nearest open water is at ${words(water)}, ${Math.round(Math.hypot(water.x - at.x, water.z - at.z))} blocks off${tail}`;
  }

  /** The place with the shortest walk from here, no digging. A plan cut short (unloaded ground, its bound) is the last choice. */
  private async spotOnFoot(at: Vec3, r: number, skip: (stand: Vec3) => boolean, cancelled: () => boolean): Promise<FishSpot | string> {
    const info: FishSearchInfo = { tried: 0 };
    const offered = this.search(at, r, PROBE_STANDS, info, skip);
    if (offered.length === 0) return this.none(at, r, info);
    const nav = this.d.skills?.nav;
    if (!nav) return offered[0]!;
    const me = { ...this.mobility.loop.state.pos };
    let unsure: FishSpot | undefined;
    const { best, none } = await rankStands(
      offered,
      me,
      async (stand) => {
        const p = await probePath(nav, { type: 'block', p: stand }, me, { ...PROBE, maxWay: nearWay(me, stand) });
        if (p?.status === 'found') return pathBlocks(p.path);
        if (p && p.status !== 'none' && (p.limited || p.unknown)) unsure ??= offered.find((c) => c.stand === stand);
        return undefined;
      },
      cancelled,
    );
    if (none.length) this.d.log.info(`fish: no short walk without digging to ${none.map(words).join(', ')}${best ? `; the stand at ${words(best.stand)}` : ''}`);
    return best ?? unsure ?? `no stand by the water within ${r} blocks that I can walk to without digging (${plural(none.length, 'stand')} tried: ${none.slice(0, 3).map(words).join(', ')}${none.length > 3 ? ', ...' : ''})`;
  }

  private async rodInHand(cancelled: () => boolean): Promise<number | string> {
    const usable = (s: ItemStack): boolean => rodLeft(s, this.limit()) > 0;
    if (this.rod()?.at === 'home') {
      const s = supplyOf(this.d.task);
      await s?.ensure(FISH_ROD, s.loose(FISH_ROD) + 1, { home: true, boxes: false, cancelled, pick: { accept: usable, rank: rodRank } });
      if (cancelled()) return 'stopped';
    }
    const slot = bestRod(this.inv.slots, this.limit());
    if (slot !== undefined) return slot < 9 ? slot : ((await service(this.d.task, SURVIVAL)?.hotbarWhy(slot)) ?? 'no hotbar slot for the fishing rod');
    const worn = this.inv.slots.slice(0, 36).some((s) => s?.name === FISH_ROD);
    return worn ? `my fishing rod is worn down to toolWearLimit (${this.limit()} of ${ROD_USES} uses kept)` : 'no fishing rod (carried or in the chests at home)';
  }

  private body(): FishBody {
    return {
      cast: (slot, aim, o) => this.fisher.cast(slot, aim, o),
      inventory: this.inv,
      spot: (around, within, skip, cancelled) => this.spotOnFoot(around, within, skip, cancelled),
      giveUp: (stand, why) => {
        this.left.set(words(stand), { at: { ...stand }, until: why === 'dry' ? Date.now() + DRY_MS : Infinity });
        this.found.clear();
      },
      walkTo: async (stand) => {
        const w = await this.mobility.skills.goto({ type: 'block', p: stand }, { allowBreak: false, digWay: false, maxWay: nearWay(this.mobility.loop.state.pos, stand), timeoutTicks: 1200 });
        return w.ok ? undefined : (w.reason ?? 'no way');
      },
      rodInHand: (cancelled) => this.rodInHand(cancelled),
      position: () => this.mobility.loop.state.pos,
      waitTicks: (n) => this.mobility.loop.waitTicks(n),
      cook: async (cancelled) => service(this.d.task, FOOD_CHORE)?.cookCaught(cancelled),
      log: this.d.log,
    };
  }
}
