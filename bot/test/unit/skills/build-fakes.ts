// Fakes for the builder unit tests: a flat block world and a bot that walks by teleporting,
// places and digs instantly, pillars up and falls.
import type { Vec3 } from '../../../src/world/types.ts';
import type { RunnerDeps } from '../../../src/skills/build/runner.ts';
import type { BlockLike } from '../../../src/skills/build/sim.ts';
import { key, type Cell } from '../../../src/skills/build/types.ts';
import { supportsOf } from '../../../src/skills/build/sim.ts';
import { cellInBody, sneakClickable } from '../../../src/skills/place/place.ts';
import { comesBack, fillsBySelf, isSource, SIDES4 } from '../../../src/skills/build/water.ts';

export const FLOOR_Y = -61; // grass top at -61, feet at -60
const FULL: readonly (readonly number[])[] = [[0, 0, 0, 1, 1, 1]];

/** blocks without a collision box (water, string, vines). */
const SOFT = /^(water|flowing_water|bubble_column|trip_wire|vine)$/;

export function block(name: string, states?: Readonly<Record<string, unknown>>): BlockLike {
  if (SOFT.test(name)) return { name, boxes: [], hardness: 0, ...(states ? { states } : {}) };
  return name === 'air' ? { name, boxes: [] } : { name, boxes: FULL, hardness: name === 'bedrock' ? -1 : 1, ...(states ? { states } : {}) };
}

/** what a fake server makes of a click (`undefined`: refused); `extra` = more cells it fills (a door's upper half). */
export type FakeClick = (
  p: Cell,
  o: Parameters<RunnerDeps['place']>[1],
  eye: Vec3,
  item: string,
  here: BlockLike,
) => { name: string; states?: Record<string, unknown>; extra?: { pos: Cell; name: string; states?: Record<string, unknown> }[] } | undefined;

/** Flat world: grass at FLOOR_Y, dirt below, air above; `set` changes cells. */
export class FlatWorld {
  readonly cells = new Map<string, BlockLike>();

  blockAt(p: Cell): BlockLike | undefined {
    const b = this.cells.get(key(p));
    if (b) return b;
    if (p.y > FLOOR_Y) return block('air');
    return block(p.y === FLOOR_Y ? 'grass_block' : 'dirt');
  }

  set(p: Cell, name: string, states?: Readonly<Record<string, unknown>>): void {
    this.cells.set(key(p), block(name, states));
  }

  name(p: Cell): string {
    return this.blockAt(p)!.name;
  }
}

export class FakeInventory {
  readonly items = new Map<string, number>();
  constructor(init: Record<string, number> = {}) {
    for (const [k, v] of Object.entries(init)) this.items.set(k, v);
  }
  count(name: string): number {
    return this.items.get(name) ?? 0;
  }
  add(name: string, n: number): void {
    this.items.set(name, this.count(name) + n);
  }
}

export interface FakeBotOptions {
  /** Refuse the first n placements (rejected). */
  rejectFirst?: number;
  /** goto fails for these feet cells. */
  unreachable?: Set<string>;
  /** the states a click gives (a fake server's rules); without it the item's name, no states. */
  click?: FakeClick;
  /** a tap on a placed block: its new states (undefined: refused). */
  tap?: (p: Cell, here: BlockLike, view: { yaw: number; pitch: number } | undefined) => Record<string, unknown> | undefined;
  /** drops lie about after a dig; only a pickup of radius 8 or more brings them in. */
  lateDrops?: boolean;
  /**
   * the cells water may fill by the game's rule (a cell with two sources beside it over a floor becomes a
   * source, water.ts fillsBySelf): applied after every pour and every take. A source over soul sand or magma is a
   * bubble column.
   */
  pool?: readonly Cell[];
  /** the world's water: a trip fills every empty bucket (counted in `waterTrips`); without it there is none. */
  lake?: boolean;
  /**
   * Track B40: a walk ends this far off the goal cell's middle (x, z), and a click into a cell the body's box reaches
   * into is refused `in_body` (the server's rule, place.ts cellInBody); `centre` moves the body to its cell's middle.
   */
  offCentre?: { x: number; z: number };
  /** Track B40: a walk from the feet to the goal only where `walks` says (the navigator's limits); else `unreachable`. */
  walks?: (from: Cell, to: Cell) => boolean;
}

/** A bot over a FlatWorld for BuildRunner (RunnerDeps). */
export class FakeBot {
  readonly world: FlatWorld;
  readonly inv: FakeInventory;
  feet: Vec3;
  ground = true;
  readonly log: string[] = [];
  places = 0;
  digs = 0;
  gotos = 0;
  pillarJumps = 0;
  /** lateDrops: drops not picked up yet. */
  dropped: string[] = [];
  cancelled = 0;
  maxFeetY: number;
  private o: FakeBotOptions;
  throwawayMin = 16;
  onStep?: () => void;
  /** placeMany's clicks a tick (0: off, the default here: the old tests see one block at a time). */
  burst = 0;
  /** each placeMany call's cell count. */
  readonly bursts: number[] = [];
  /** Track B40: centre calls (offCentre). */
  centred = 0;

  constructor(world: FlatWorld, inv: FakeInventory, feet: Vec3, o: FakeBotOptions = {}) {
    this.world = world;
    this.inv = inv;
    this.feet = feet;
    this.maxFeetY = feet.y;
    this.o = o;
  }

  private cell(): Cell {
    return { x: Math.floor(this.feet.x), y: Math.floor(this.feet.y + 1e-3), z: Math.floor(this.feet.z) };
  }

  /** pours, takes with the empty bucket, trips to the world's water. */
  pours = 0;
  takes = 0;
  waterTrips = 0;

  /** the pool's cells that have two sources beside them over a floor become sources. */
  private settle(): void {
    const pool = this.o.pool;
    if (!pool?.length) return;
    const cells = new Map(pool.map((c) => [key(c), c] as const));
    const src = new Set<string>();
    for (const c of pool) {
      if (isSource(this.world.blockAt(c))) src.add(key(c));
      for (const d of SIDES4) {
        const n = { x: c.x + d.x, y: c.y, z: c.z + d.z };
        if (isSource(this.world.blockAt(n))) src.add(key(n));
      }
    }
    const floor = (c: Cell): boolean => {
      const u = this.world.blockAt({ x: c.x, y: c.y - 1, z: c.z })!;
      return isSource(u) || u.boxes.length > 0;
    };
    for (const c of fillsBySelf(cells, src, floor)) {
      this.world.set(c, /^(soul_sand|magma)$/.test(this.world.name({ x: c.x, y: c.y - 1, z: c.z })) ? 'bubble_column' : 'water', { liquid_depth: 0 });
    }
  }

  private fall(): void {
    const c = this.cell();
    let y = c.y;
    while (this.world.blockAt({ x: c.x, y: y - 1, z: c.z })!.boxes.length === 0 && y > FLOOR_Y - 5) y--;
    this.feet = { ...this.feet, y };
  }

  deps(): RunnerDeps {
    return {
      blockAt: (p) => this.world.blockAt(p),
      position: () => this.feet,
      onGround: () => this.ground,
      goto: (g) => {
        this.gotos++;
        this.onStep?.();
        const goals = g.type === 'any' ? g.goals : [g];
        const from = this.cell();
        const first = goals.find((x) => x.type === 'block' && !this.o.unreachable?.has(key(x.p)) && (!this.o.walks || this.o.walks(from, x.p)));
        if (first?.type !== 'block') return Promise.resolve({ ok: false, reason: 'unreachable' });
        const off = this.o.offCentre ?? { x: 0, z: 0 };
        this.feet = { x: first.p.x + 0.5 + off.x, y: first.p.y, z: first.p.z + 0.5 + off.z };
        this.log.push(`goto ${key(first.p)}`);
        return Promise.resolve({ ok: true });
      },
      place: (p, o) => {
        this.places++;
        this.onStep?.();
        if ((this.o.rejectFirst ?? 0) > 0) {
          this.o.rejectFirst!--;
          return Promise.resolve({ ok: false, reason: 'rejected' });
        }
        const items = Array.isArray(o.item) ? o.item : o.item ? [o.item] : [];
        const item = items.find((i) => this.inv.count(i) > 0);
        if (!item) return Promise.resolve({ ok: false, reason: 'no_item' });
        if (item === 'water_bucket') {
          // a source into the cell, the bucket empty; the cells it makes fill follow
          const here = this.world.blockAt(p)!;
          if (here.boxes.length > 0) return Promise.resolve({ ok: false, reason: 'occupied' });
          this.world.set(p, /^(soul_sand|magma)$/.test(this.world.name({ x: p.x, y: p.y - 1, z: p.z })) ? 'bubble_column' : 'water', { liquid_depth: 0 });
          this.inv.add('water_bucket', -1);
          this.inv.add('bucket', 1);
          this.pours++;
          this.settle();
          this.log.push(`pour ${key(p)}${o.face ? ` ${o.face}` : ''}`);
          return Promise.resolve({ ok: true });
        }
        if (o.box) {
          // Track B43: a block with its own boxes (a ladder's plate on a wall): into the body's own cell too
          if (this.world.blockAt(p)!.boxes.length > 0) return Promise.resolve({ ok: false, reason: 'occupied' });
          this.world.cells.set(key(p), { name: item, boxes: o.box, hardness: 0.4 });
          this.inv.add(item, -1);
          this.log.push(`place ${key(p)} ${item}${o.face ? ` ${o.face}` : ''}`);
          return Promise.resolve({ ok: true });
        }
        const c = this.cell();
        const pillar = p.x === c.x && p.y === c.y && p.z === c.z;
        if (o.merge || this.o.click) {
          // the fake server's rules
          const here = this.world.blockAt(p)!;
          if (!o.merge && here.boxes.length > 0) return Promise.resolve({ ok: false, reason: 'occupied' });
          if (!o.merge && o.face) {
            const d = { up: [0, -1, 0], down: [0, 1, 0], north: [0, 0, 1], south: [0, 0, -1], west: [1, 0, 0], east: [-1, 0, 0] }[o.face];
            const s = this.world.blockAt({ x: p.x + d[0]!, y: p.y + d[1]!, z: p.z + d[2]! });
            // (a block without a box that a click still places against: string, a button)
            if (!s || !sneakClickable(s)) return Promise.resolve({ ok: false, reason: 'no_face' });
          }
          const eye = { x: this.feet.x, y: this.feet.y + 1.62, z: this.feet.z };
          const r = this.o.click?.(p, o, eye, item, here);
          if (!r) return Promise.resolve({ ok: false, reason: 'rejected' });
          this.world.set(p, r.name, r.states);
          for (const e of r.extra ?? []) this.world.set(e.pos, e.name, e.states);
          this.inv.add(item, -1);
          this.log.push(`place ${key(p)} ${r.name}${o.merge ? ' (merge)' : ''}${o.view ? ` view ${o.view.yaw.toFixed(0)}` : ''}${o.face ? ` ${o.face}` : ''}`);
          return Promise.resolve({ ok: true });
        }
        if (this.world.blockAt(p)!.boxes.length > 0) return Promise.resolve({ ok: false, reason: 'occupied' });
        if (!pillar && supportsOf(this.world, p).length === 0) return Promise.resolve({ ok: false, reason: 'no_face' });
        if (!pillar && p.x === c.x && p.z === c.z && p.y === c.y + 1) return Promise.resolve({ ok: false, reason: 'in_body' });
        if (!pillar && this.o.offCentre && cellInBody(p, this.feet)) return Promise.resolve({ ok: false, reason: 'in_body' });
        this.world.set(p, item);
        this.inv.add(item, -1);
        if (pillar) {
          this.pillarJumps++;
          this.feet = { ...this.feet, y: p.y + 1 };
          this.maxFeetY = Math.max(this.maxFeetY, this.feet.y);
        }
        this.log.push(`place ${key(p)} ${item}${pillar ? ' (pillar)' : ''}`);
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        this.digs++;
        this.onStep?.();
        const b = this.world.blockAt(p)!;
        if (b.name === 'air') return Promise.resolve({ ok: false, reason: 'no_block' });
        this.world.set(p, 'air');
        if (this.o.lateDrops) this.dropped.push(b.name);
        else this.inv.add(b.name, 1); // the drop, picked up at once
        this.log.push(`dig ${key(p)} ${b.name}`);
        this.fall();
        return Promise.resolve({ ok: true });
      },
      collect: (radius) => {
        if (radius >= 8) for (const n of this.dropped.splice(0)) this.inv.add(n, 1);
        return Promise.resolve({ ok: true });
      },
      tap: (p, view) => {
        const here = this.world.blockAt(p)!;
        const st = this.o.tap?.(p, here, view);
        if (!st) return Promise.resolve({ ok: false, reason: 'not_usable' });
        this.world.set(p, here.name, st);
        this.log.push(`tap ${key(p)}`);
        return Promise.resolve({ ok: true });
      },
      // several plain blocks from where the bot stands (as the server takes them: supports placed in the same call count)
      placeMany: (cells, o) => {
        this.bursts.push(cells.length);
        const placed: Cell[] = [];
        const failed: { pos: Cell; reason: string }[] = [];
        const c = this.cell();
        for (const p of cells) {
          this.places++;
          if (this.inv.count(o.item) <= 0) failed.push({ pos: p, reason: 'no_item' });
          else if (this.world.blockAt(p)!.boxes.length > 0) failed.push({ pos: p, reason: 'occupied' });
          else if ((p.x === c.x && p.z === c.z && (p.y === c.y || p.y === c.y + 1)) || (this.o.offCentre && cellInBody(p, this.feet))) failed.push({ pos: p, reason: 'in_body' });
          else if (supportsOf(this.world, p).length === 0) failed.push({ pos: p, reason: 'no_face' });
          else {
            this.world.set(p, o.item);
            this.inv.add(o.item, -1);
            placed.push(p);
            this.log.push(`place ${key(p)} ${o.item} (burst)`);
          }
        }
        return Promise.resolve({ ok: failed.length === 0, placed, failed, ticks: Math.ceil(cells.length / (o.perTick ?? 4)) });
      },
      burst: () => this.burst,
      // the empty bucket on a source: taken (it comes back when two sources are beside it)
      useOn: (p, item) => {
        if (item !== 'bucket' || this.inv.count('bucket') <= 0 || !isSource(this.world.blockAt(p))) return Promise.resolve({ ok: false, reason: 'rejected' });
        const back = comesBack((c) => this.world.blockAt(c), p);
        this.inv.add('bucket', -1);
        this.inv.add('water_bucket', 1);
        this.takes++;
        if (!back) {
          this.world.set(p, 'air');
          this.settle();
        }
        this.log.push(`take ${key(p)}${back ? '' : ' (gone)'}`);
        return Promise.resolve({ ok: true });
      },
      ...(this.o.lake
        ? {
            fetchWater: () => {
              this.waterTrips++;
              const n = this.inv.count('bucket');
              this.inv.add('bucket', -n);
              this.inv.add('water_bucket', n);
              this.log.push(`water trip (${n})`);
              return Promise.resolve(n > 0 ? (true as const) : 'no empty bucket');
            },
          }
        : {}),
      ...(this.o.offCentre
        ? {
            centre: (cell: Cell) => {
              this.centred++;
              this.feet = { x: cell.x + 0.5, y: this.feet.y, z: cell.z + 0.5 };
              return Promise.resolve(true);
            },
          }
        : {}),
      waitTicks: () => Promise.resolve(),
      inventory: this.inv,
      reserve: () => ({ throwawayMin: this.throwawayMin }),
      cancel: () => {
        this.cancelled++;
      },
    };
  }
}
