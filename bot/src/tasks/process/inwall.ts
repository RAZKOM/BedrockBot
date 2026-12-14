// InWallProcess, Track RF22 (F4): out of a block the body is inside, at once (docs/dev/survival.md "Out of a block the
// body is inside"). The server's in-wall damage (`suffocation`) with the body inside a full block starts it, above every
// other process (PRIORITY.flee + 2: above the fire escape, the flight and the flee; nothing else the bot does matters
// while it suffocates). Each step: a walk of a block by hand into a free cell beside the body (stepOut: the walls the
// body is inside do not stop a move out of them), else the block the eyes are in dug (any tool the hotbar has, or the
// hand: the digger's best), then the other cells the body is inside (its feet: no walk starts from inside a block), until
// none is left, INWALL_STEPS or INWALL_MS. One log line an episode. On the Realm (RC22) a `/tp` into a dirt hillside cost
// 0.7 every 0.5 s for 15 s and the bot died idle, a pickaxe in its hand; only a goto dug a body out (nav/navigator.ts
// digInside, decision 0126), and nothing walked.
import type { Vec3 } from '../../connection/types.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { yawTowards } from '../../skills/nav/follower.ts';
import { digOk, insideCells, stepOut, type InsideCell, type InWallGrid } from '../../skills/survival/inwall.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './manager.ts';

/** The input loop's part the escape uses (a walk of a block by hand). */
export interface InWallLoop {
  readonly state: { readonly pos: Vec3; readonly ready: boolean };
  setCommand(c: Partial<{ forward: number; strafe: number; yaw: number; pitch: number; jump: boolean; sneak: boolean; sprint: boolean }>): void;
  release(): void;
  waitTicks(n: number): Promise<void>;
}

export interface InWallDeps {
  loop: InWallLoop;
  grid: InWallGrid;
  /** Break one block (skills.dig: the hotbar's best tool, else the hand); `item` the one used (null: the hand). */
  dig(p: Vec3): Promise<{ ok: boolean; reason?: string | undefined; item?: string | null | undefined }>;
  /**
   * The bot's own hurts (MobTracker.onHit): `server` the server's cause in words (hostiles.ts damageCauseWords), undefined
   * when none came. Without it a health drop with the eyes inside a block counts.
   */
  onHurt?: (fn: (server: string | undefined) => void) => () => void;
  health(): number;
  /** Stop the walk or the skill under way (the process paused for this one). */
  cancel(): void;
  now?: () => number;
  log?: Logger;
}

/** An in-wall hurt this recent (ms) with the body inside a block starts an episode (the server hurts every 10 ticks). */
export const INWALL_HURT_MS = 1500;
/** One episode's steps at most (a walk of a block or a dig each). */
export const INWALL_STEPS = 12;
/** One episode's time bound (ms): bare hands dig stone in 7.5 s. */
export const INWALL_MS = 20_000;
/** After an episode that did not get out: this long before the next (ms). */
export const INWALL_RETRY_MS = 1000;
/** The walk of a block by hand: ticks at most. */
const STEP_TICKS = 12;
/** A tool's name in the line (anything else held, a block picked up as it was dug, is the hand). */
const DIG_TOOL = /_(pickaxe|shovel|axe|hoe|sword)$|^shears$/;

/** How an episode ended. */
export type InWallEnd = 'out' | 'none' | 'gone';

const key = (c: { x: number; y: number; z: number }): string => `${c.x},${c.y},${c.z}`;
const at = (c: { x: number; y: number; z: number }): string => `${c.x} ${c.y} ${c.z}`;

export class InWallProcess extends BaseProcess {
  readonly name = 'inwall';
  readonly kind = 'auto' as const;
  protected override persistent = true;
  private readonly d: InWallDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  /** now() of the last in-wall hurt. */
  private hurtAt = -Infinity;
  private lastHealth: number | undefined;
  private episode: { startAt: number; step: string } | undefined;
  private notBefore = -Infinity;
  private readonly off: (() => void) | undefined;
  readonly stats = { episodes: 0, out: 0, none: 0, steps: 0, digs: 0, failedDigs: 0 };
  /** How the last episode ended, and its line. */
  last: { end: InWallEnd; line: string; ms: number } | undefined;

  constructor(deps: InWallDeps) {
    super();
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    this.now = deps.now ?? (() => performance.now());
    this.off = deps.onHurt?.((server) => {
      if (server === 'suffocation' || (server === undefined && this.eyeInside())) this.hurtAt = this.now();
    });
  }

  get priority(): number {
    return PRIORITY.flee + 2;
  }

  /** The cells the body is inside now (none: out, or no position). */
  private inside(): InsideCell[] {
    const s = this.d.loop.state;
    return s.ready ? insideCells(this.d.grid, s.pos) : [];
  }

  private eyeInside(): boolean {
    return this.inside().some((c) => c.eye);
  }

  override wants(): boolean {
    if (this.episode !== undefined) return true;
    if (!this.d.loop.state.ready) return false;
    if (!this.d.onHurt) {
      // (no hurt causes: a health drop with the eyes inside a block)
      const h = this.d.health();
      if (this.lastHealth !== undefined && h < this.lastHealth && this.eyeInside()) this.hurtAt = this.now();
      this.lastHealth = h;
    }
    const now = this.now();
    if (now - this.hurtAt > INWALL_HURT_MS || now < this.notBefore) return false;
    return this.inside().length > 0;
  }

  status(): ProcessStatus {
    return { line: `out of a block the body is inside: ${this.episode?.step ?? 'looking'}` };
  }

  protected run(t: number): void {
    const cells = this.inside();
    const first = cells[0];
    const from = { ...this.d.loop.state.pos };
    const h0 = this.d.health();
    this.episode = { startAt: this.now(), step: 'start' };
    this.stats.episodes++;
    this.d.cancel();
    void (async () => {
      const acts: string[] = [];
      const end = await this.escape(t, acts).catch((e: unknown) => {
        acts.push(`failed: ${e instanceof Error ? e.message : String(e)}`);
        return 'none' as const;
      });
      if (t !== this.token) return;
      const ms = this.now() - (this.episode?.startAt ?? this.now());
      if (end === 'out') this.stats.out++;
      else this.stats.none++;
      const where = first ? `${first.name} at ${at(first)}` : `a block at ${from.x.toFixed(1)} ${from.y.toFixed(1)} ${from.z.toFixed(1)}`;
      const did = acts.length ? acts.join(', ') : 'nothing to do';
      const line = end === 'out' ? `in a wall: out of ${where} in ${(ms / 1000).toFixed(1)} s (${did}; health ${h0.toFixed(1)})` : `in a wall: still inside ${where} after ${(ms / 1000).toFixed(1)} s (${did}; health ${this.d.health().toFixed(1)})`;
      this.last = { end, line, ms };
      this.log.warn(line);
      if (end !== 'out') this.notBefore = this.now() + INWALL_RETRY_MS;
      this.hurtAt = -Infinity;
      this.episode = undefined;
      this.yieldControl();
    })();
  }

  /** The steps of one episode (see the file comment). */
  private async escape(t: number, acts: string[]): Promise<InWallEnd> {
    const deadline = this.now() + INWALL_MS;
    const stepped = new Set<string>();
    /** digs that failed, by cell (a cell is tried twice at most: a falling block may land in it again meanwhile) */
    const failed = new Map<string, number>();
    for (let i = 0; i < INWALL_STEPS && this.now() < deadline; i++) {
      if (t !== this.token) return 'gone';
      const me = this.d.loop.state.pos;
      const cells = insideCells(this.d.grid, me);
      if (cells.length === 0) return 'out';
      // 1 a free cell beside the body: a walk of a block out of the walls (nothing dug)
      const to = stepOut(this.d.grid, me);
      if (to && !stepped.has(key(to))) {
        stepped.add(key(to));
        this.step(`stepping out to ${at(to)}`);
        this.stats.steps++;
        await this.walkTo(t, to);
        if (t !== this.token) return 'gone';
        acts.push(insideCells(this.d.grid, this.d.loop.state.pos).length === 0 ? `stepped out to ${at(to)}` : `a step to ${at(to)} did not get out`);
        continue;
      }
      // 2 the block the eyes are in, then the others (its feet), with the hotbar's best tool or the hand
      const c = cells.find((x) => (failed.get(key(x)) ?? 0) < 2 && digOk(this.d.grid, x));
      if (!c) {
        if (acts.length === 0) acts.push(`nothing it may dig (${cells.map((x) => x.name).join(', ')})`);
        return 'none';
      }
      this.step(`digging the ${c.name} at ${at(c)}`);
      this.stats.digs++;
      const r = await this.d.dig({ x: c.x, y: c.y, z: c.z }).catch((e: unknown) => ({ ok: false, reason: e instanceof Error ? e.message : String(e), item: undefined }));
      if (t !== this.token) return 'gone';
      if (r.ok) {
        acts.push(`dug the ${c.name} at ${at(c)} with ${r.item && DIG_TOOL.test(r.item) ? `the ${r.item}` : 'the hand'}`);
        // (the cell read again once the model has the air: at most 5 ticks)
        for (let k = 0; k < 5 && (this.d.grid.cls(c.x, c.y, c.z)?.boxes.length ?? 0) > 0; k++) await this.d.loop.waitTicks(1);
        if (t !== this.token) return 'gone';
      } else {
        failed.set(key(c), (failed.get(key(c)) ?? 0) + 1);
        this.stats.failedDigs++;
        acts.push(`the ${c.name} at ${at(c)} not dug (${r.reason ?? 'failed'})`);
      }
    }
    return insideCells(this.d.grid, this.d.loop.state.pos).length === 0 ? 'out' : 'none';
  }

  private step(s: string): void {
    if (this.episode) this.episode.step = s;
  }

  /** A walk by hand to the centre of cell `to` (STEP_TICKS at most). */
  private async walkTo(t: number, to: Vec3): Promise<void> {
    const loop = this.d.loop;
    const cx = to.x + 0.5;
    const cz = to.z + 0.5;
    for (let i = 0; i < STEP_TICKS; i++) {
      const p = loop.state.pos;
      const dx = cx - p.x;
      const dz = cz - p.z;
      if (Math.hypot(dx, dz) <= 0.2) break;
      loop.setCommand({ forward: Math.hypot(dx, dz) > 0.5 ? 1 : 0.5, strafe: 0, sprint: false, jump: false, sneak: false, yaw: yawTowards(dx, dz) });
      await loop.waitTicks(1);
      if (t !== this.token) break;
    }
    loop.release();
    await loop.waitTicks(1);
  }

  protected halt(): void {
    this.d.cancel();
    this.d.loop.release();
  }

  protected override reset(): void {
    this.episode = undefined;
  }

  /** Unsubscribe from the hurts (the task's stop). */
  dispose(): void {
    this.off?.();
  }
}
