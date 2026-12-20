// Walking as a process (docs/processes.md): `!goto x y z`, `!home go`, the
// return home after a guard fight / at dawn / after a respawn. Pre-empted = the navigator is
// cancelled and the goal kept; resumed = the same goal is planned again from where the bot stands.
// The caller's promise resolves once, when the walk really ends (or is stopped: `interrupted`).
//
// ETA (`!status`): the remaining length of the planned path (plus the heuristic distance beyond a
// partial path's end) divided by the speed measured in this goto (distance / ticks of the
// navigator's report), or the steady sprint / walk speed before 40 ticks have passed.
import type { Vec3 } from '../../connection/types.ts';
import type { RuntimeSettings } from '../../config/settings.ts';
import { steadySpeed } from '../../skills/nav/costs.ts';
import { goalTest, type Goal, type NavGoal } from '../../skills/nav/goals.ts';
import type { GotoReport } from '../../skills/nav/navigator.ts';
import type { GotoOptions, SkillResult } from '../../skills/types.ts';
import { BaseProcess, PRIORITY, type ProcessKind, type ProcessStatus, type StopReason } from './manager.ts';
import { skillResult, type JobResult } from './result.ts';
import { plural } from '../../chat/style.ts';
import type { Progress } from './watchdog.ts'; // decision 0152

/** What the goto process walks with (BotSkills satisfies it; usually wrapped by `settingsMover`). */
export interface ProcessMover {
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>; // every nav goal (getToBlock for chests)
  cancel(): void;
  readonly nav: { readonly busy: boolean; readonly lastReport?: GotoReport | undefined; readonly shutCell?: { x: number; y: number; z: number; places: number; at: number } | undefined };
}

/**
 * Wrap the skills so every walk reads the live settings (allowBreak, allowPlace, sprint):
 * the caller's own options win, except that sprint needs both. Used for every process's walking.
 * closeDoors and closeTrapdoors are the navigator's own (Navigator.closeDoors, set from the settings in
 * tasks/registry.ts: Track RF53), so a walk on the bare skills closes behind it as well.
 */
export function settingsMover<M extends ProcessMover>(skills: M, settings: RuntimeSettings): M {
  const goto = (goal: NavGoal, opts: GotoOptions = {}): Promise<SkillResult> =>
    skills.goto(goal, {
      allowBreak: settings.get('allowBreak'),
      allowPlace: settings.get('allowPlace'),
      ...opts,
      sprint: (opts.sprint ?? true) && settings.get('sprint'),
    });
  return new Proxy(skills, {
    get(target, prop, receiver) {
      if (prop === 'goto') return goto;
      const v: unknown = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** The navigator's internals the ETA reads (no public accessor yet; read-only, see docs/processes.md). */
interface NavInternals {
  active?: { goal: Goal; path: { x: number; feet: number; z: number }[]; passedAbs: number; status?: string };
}

/**
 * Blocks left along the navigator's current plan from `pos`, or undefined when it has none. Beyond a
 * partial plan's last node the goal heuristic (octile distance) is added.
 */
export function navRemaining(nav: unknown, pos: Vec3 | undefined): number | undefined {
  const a = (nav as NavInternals | undefined)?.active;
  if (!a || !pos || a.path.length === 0) return undefined;
  const from = Math.min(Math.max(0, a.passedAbs + 1), a.path.length - 1);
  const c = (n: { x: number; feet: number; z: number }) => ({ x: n.x + 0.5, y: n.feet, z: n.z + 0.5 });
  let len = 0;
  let prev = pos;
  for (let i = from; i < a.path.length; i++) {
    const p = c(a.path[i]!);
    len += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
    prev = p;
  }
  if (a.status === 'partial') {
    const last = a.path[a.path.length - 1]!;
    len += goalTest(a.goal).h(last.x, Math.floor(last.feet), last.z);
  }
  return len;
}

/** Blocks per tick: measured in this goto once it ran 40 ticks, else the steady speed. */
export function walkSpeed(report: GotoReport | undefined, sprint: boolean): number {
  if (report && report.ticks >= 40 && report.distance > 1) return report.distance / report.ticks;
  return steadySpeed(sprint);
}

/** Seconds for `remaining` blocks at the measured speed (20 ticks per second). */
export function etaFor(remaining: number | undefined, report: GotoReport | undefined, sprint: boolean): number | undefined {
  if (remaining === undefined) return undefined;
  return remaining / walkSpeed(report, sprint) / 20;
}

export function goalText(g: Goal): string {
  switch (g.type) {
    case 'block':
      return `${g.p.x} ${g.p.y} ${g.p.z}`;
    case 'near':
      return `${g.p.x.toFixed(1)} ${g.p.y.toFixed(1)} ${g.p.z.toFixed(1)}`;
    case 'xz':
      return `${g.x} ${g.z}`;
  }
}

/** `3282 blocks of walk left` (Track FR3 W7; Track RF10 F1: one wording for `!status`, `!status all` and the panel). */
export function walkLeftWords(blocks: number): string {
  return `${plural(Math.round(blocks), 'block')} of walk left`;
}

/** Track RF7: the `cause` of an `interrupted` walk that no command and no pre-emption stopped (the walk still had control). */
export const CUT_OUTSIDE = 'outside';

export interface GotoProcessOptions {
  goal: Goal;
  opts?: GotoOptions;
  /** Behaviour line, e.g. `walking to 10 -60 3`, `returning home`. */
  label?: string;
  name?: string;
  kind?: ProcessKind;
  priority?: number;
  mover: ProcessMover;
  position: () => Vec3 | undefined;
  /** Sprint setting for the ETA's fallback speed. */
  sprint?: () => boolean;
  /**
   * Done when within this horizontal distance (and 1.5 of height) of a block goal (home return): judged before the walk
   * starts, and again when a walk fails (a body that ended that near is there).
   */
  skipWithin?: number;
  /** Awaited before the first look and the walk (home return: the columns round home and the bot loaded); undefined: none. */
  ready?: () => Promise<void> | undefined;
  /**
   * Track FR2, decision 0150 addendum: the walk is one step of a larger trip (a leg of a flight's way: the corridor's
   * walks). A failed walk waits for this answer before its end is told: true, the trip went on another way after it (or
   * arrived): the step's end notifies nobody (`onward`); false, the trip gave up there: its end is the trip's one note.
   */
  onward?: Promise<boolean>;
  /** Track FR3 (W1): the trip's command (`fly`) when the walk is its last step: a failed walk the trip gave up after is told as that job (JobResult.trip). */
  trip?: string;
  /**
   * Track RF30: a walk that ended `gate_crowded` at a pen's gate (an animal resting at it) crosses it another way (the
   * lure, the step over the fence: food/cross.ts crossAfter) and walks on, once a walk; true: crossed.
   */
  cross?: (r: SkillResult, cancelled: () => boolean) => Promise<boolean>;
}

export class GotoProcess extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind;
  private readonly prio: number;
  readonly goal: Goal;
  readonly label: string;
  readonly result: Promise<SkillResult>;
  readonly outcome: Promise<JobResult>;
  /** Times the walk was pre-empted and resumed. */
  resumes = 0;
  private resolve!: (r: SkillResult) => void;
  private readonly o: GotoProcessOptions;
  /** Track RF30: the crowded pen gate was crossed another way once already. */
  private crossed = false;

  constructor(o: GotoProcessOptions) {
    super();
    this.o = o;
    this.goal = o.goal;
    this.name = o.name ?? 'goto';
    this.kind = o.kind ?? 'user';
    this.prio = o.priority ?? (this.kind === 'user' ? PRIORITY.user : PRIORITY.home);
    this.label = o.label ?? `walking to ${goalText(o.goal)}`;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    const onward = o.onward;
    this.outcome = onward
      ? this.outcomeFrom(
          this.result.then(async (r) => ({ r, on: !r.ok && (await onward.catch(() => false)) })),
          ({ r, on }) => (on ? { ...skillResult(r), step: true, onward: true } : !r.ok && o.trip ? { ...skillResult(r), trip: o.trip } : skillResult(r)),
        )
      : this.outcomeFrom(this.result, (r) => (!r.ok && o.trip ? { ...skillResult(r), trip: o.trip } : skillResult(r)));
  }

  get priority(): number {
    return this.prio;
  }

  protected run(t: number, resumed: boolean): void {
    if (resumed) this.resumes++;
    const wait = this.o.ready?.();
    if (!wait) return this.walk(t, resumed);
    void wait.then(
      () => this.token === t && this.walk(t, resumed),
      () => this.token === t && this.walk(t, resumed),
    );
  }

  /** Within skipWithin of the block goal (undefined: no such option or goal). */
  private there(): boolean {
    const g = this.goal;
    const pos = this.o.position();
    return this.o.skipWithin !== undefined && !!pos && g.type === 'block' && Math.hypot(pos.x - (g.p.x + 0.5), pos.z - (g.p.z + 0.5)) <= this.o.skipWithin && Math.abs(pos.y - g.p.y) < 1.5;
  }

  private walk(t: number, resumed: boolean): void {
    const g = this.goal;
    if (this.there()) {
      this.end({ ok: true });
      return;
    }
    // docs/dev/pathfinding.md "A walk keeps to its way": taken up again after a pre-emption, the walk goes on
    // along the way it was on (the navigator kept it), not along whatever a fresh plan from here finds
    void this.o.mover.goto(g, resumed ? { ...this.o.opts, resume: true } : this.o.opts).then(
      (r) => {
        if (t !== this.token) return;
        // Track RF7: cut short while this walk still had control: no command and no pre-emption stopped it, so the
        // caller is told (`cause: 'outside'`; a !stop or a new command ends it through the manager, as before)
        // Track RF30: a pen's gate stayed crowded: crossed another way once, and the walk goes on
        if (!r.ok && r.reason === 'gate_crowded' && this.o.cross && !this.crossed) {
          this.crossed = true;
          void this.o.cross(r, () => t !== this.token).then(
            (ok) => {
              if (t !== this.token) return;
              if (ok) this.walk(t, false);
              else this.end(r);
            },
            () => t === this.token && this.end(r),
          );
          return;
        }
        this.end(!r.ok && this.there() ? { ok: true } : !r.ok && r.reason === 'interrupted' ? { ...r, cause: CUT_OUTSIDE } : r);
      },
      (e: unknown) => {
        if (t === this.token) this.end({ ok: false, reason: e instanceof Error ? e.message : String(e) });
      },
    );
  }

  protected halt(): void {
    if (this.o.mover.nav.busy) this.o.mover.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ok: false, reason: 'interrupted' });
  }

  private end(r: SkillResult): void {
    this.finish();
    this.resolve(r);
  }

  /** Blocks left on the plan (while it walks). */
  remaining(): number | undefined {
    return this.controlled ? navRemaining(this.o.mover.nav, this.o.position()) : undefined;
  }

  /** The best straight distance to the goal and the best plan length left so far, in whole blocks (watchdog). */
  private best = { line: Infinity, plan: Infinity };

  /**
   * Decision 0152: the watchdog's signal: the walk gets on when it comes nearer its goal than ever, in a straight line or
   * along its plan (a detour shortens the plan). That alone counts: a walk going to and fro gets nowhere.
   */
  stallSignal(): Progress | undefined {
    const pos = this.o.position();
    // (a goal without a place, e.g. the surface or away from a mob: the body and the inventory are the signal)
    const g = this.goal as { type: string; p?: Vec3; x?: number; z?: number };
    const to = g.type === 'xz' && g.x !== undefined && g.z !== undefined ? { x: g.x + 0.5, y: pos?.y ?? 0, z: g.z + 0.5 } : g.p ? (g.type === 'near' ? g.p : { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 }) : undefined;
    if (!pos || !to) return undefined;
    const line = Math.floor(Math.hypot(to.x - pos.x, to.y - pos.y, to.z - pos.z));
    const left = this.remaining();
    if (line < this.best.line) this.best.line = line;
    if (left !== undefined && Math.floor(left) < this.best.plan) this.best.plan = Math.floor(left);
    return { value: `${this.best.line} ${this.best.plan}`, only: true };
  }

  behaviour(): string {
    return this.label;
  }

  /** Track RF10 (F1): the blocks of its way still to walk and the ETA (`!status`), undefined before a plan. */
  walkLeft(): { blocks: number; etaS: number | undefined } | undefined {
    const left = this.remaining();
    if (left === undefined) return undefined;
    const sprint = (this.o.opts?.sprint ?? true) && (this.o.sprint?.() ?? true);
    return { blocks: left, etaS: etaFor(left, this.o.mover.nav.lastReport, sprint) };
  }

  /** Track RF11: the block it walks to (a goal with a place; the surface or a run away has none). */
  walkGoal(): Vec3 | undefined {
    const g = this.goal as { type: string; p?: Vec3; x?: number; z?: number };
    if (g.type === 'xz' && g.x !== undefined && g.z !== undefined) return { x: g.x, y: Math.floor(this.o.position()?.y ?? 0), z: g.z };
    return g.p && (g.type === 'block' || g.type === 'near') ? { x: Math.floor(g.p.x), y: Math.floor(g.p.y), z: Math.floor(g.p.z) } : undefined;
  }

  status(): ProcessStatus {
    const w = this.walkLeft();
    // (Track FR3, W7: the blocks the walk's way still has, not the straight line a landing's `short of` counts)
    return { line: `${this.label}${w ? `, ${walkLeftWords(w.blocks)}` : ''}`, etaS: w?.etaS };
  }
}
