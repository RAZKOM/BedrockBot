// Operator mode (decision 0157, docs/operator.md, docs/dev/operator.md): the owner's box jobs done with the game's own
// commands while the bot is op'd, each shown first and each with an undo:
//   !fill <box> <block> [hollow|outline|keep|replace <block>]   /fill (in parts of at most 32 768 blocks)
//   !empty <box>                                                 /fill ... air: the world command, never the inventory's /clear
//   !clone <box> to <x y z | waypoint> [masked] [move]           /clone
//   !structure save <name> <box> | load <name> <corner> [rotate 90|180|270] [mirror x|z|xz] | list | delete <name>
//   !undo [yes|list]                                             puts back what the last change replaced
//   !build design|preset|file ... instant                        Track B33: a build's final grid as few commands as its
//                                                                shape allows (skills/operator/instant.ts); !build yes|no
// A command without `yes` answers with its preview (the box, its size, the blocks it replaces by kind, what to be
// careful of) and keeps it 5 minutes: `!<command> yes` runs it, `!<command> no` drops it. A trailing `yes` runs at
// once (the panel's Run now after its preview, a queued job: tasks/queue.ts refuses one without it). The work is one
// user process (OperatorProcess) with a result (decision 0150): before a change what is there is saved with
// /structure save (skills/operator/operator.ts), then the parts are sent; a server refusal ends it with the server's
// words. The builder's code is only read: its running build and its site records (skills/build/progress.ts).
import { buildControllerOf } from './commands-build.ts';
import { testControlOf } from './commands-test.ts';
import { NEEDS_OP } from '../skills/test/ops.ts';
import { waypointStoreOf } from './commands-nav.ts';
import type { Sender } from './chat.ts';
import type { LineTag, TagLike } from './levels.ts';
import { entityFeet, isPlayerEntity } from '../skills/combat/hostiles.ts';
import { buildProgressFile, loadProgress } from '../skills/build/progress.ts';
import { asBlockInfo, siteCellOf } from '../skills/build/design/site.ts';
import { blockSchema } from '../skills/build/formats/java.ts';
import {
  actionsBox,
  cutParts,
  INSTANT_MAX,
  instantActions,
  partNeighbours,
  partSaves,
  partsInfo,
  phaseOf,
  planPart,
  SET_AGAIN_MAX,
  setblockCommand,
  splitActions,
  stageOrder,
  targetsOf,
  Touched,
  twoCell,
  wrongAfter,
  type BuildCells,
  type CheckCell,
  type InstantPart,
  type NowCell,
  type PartPlan,
  type ResolvedBuild,
} from '../skills/operator/instant.ts';
import type { NavGoal } from '../skills/nav/goals.ts';
import type { ProbeNav } from '../skills/home/reach.ts';
import type { GotoOptions, SkillResult } from '../skills/types.ts';
import type { Vec3 } from '../world/types.ts';
import type { BuildSpec } from '../skills/build/types.ts';
import { playerOver, type Box } from '../skills/mine/quarry.ts';
import {
  agoWords,
  boxWords,
  changedOf,
  boundsOf,
  checkPlan,
  clonePlan,
  nextStep,
  secondsWords,
  type OpStep,
  commandWords,
  IN_FLIGHT_PER_MINUTE,
  boxInReach,
  nearStands,
  walkGoals,
  probeLeg,
  walkBlocks,
  chunkD2,
  reachProbes,
  serverReach,
  type ReachAnswer,
  WALK_BLOCKS_PER_S,
  COMMAND_BLOCKS,
  deleteCommand,
  farCorners,
  fillPlan,
  loadPlan,
  OperatorBook,
  operatorFile,
  OPERATOR_COMMANDS,
  parseCloneArgs,
  parseFillArgs,
  parseStructureArgs,
  parseUndoArgs,
  PREVIEW_TTL_MS,
  previewLines,
  READ_BACK_S,
  reachCommand,
  reachOf,
  outOfReachWords,
  notLoadedWords,
  saveCommand,
  sendable,
  serverWords,
  sizeWords,
  stepChanges,
  STRUCTURE_MAX,
  undoNames,
  undoPlan,
  unloadedIn,
  UNDO_KEEP,
  UNDO_PREFIX,
  undoInParts,
  type Answer,
  type Facts,
  type OperatorCommand,
  type OpPlan,
  type ParseCtx,
  type SaveAsk,
  type Site,
  torchWords,
  droppedWords,
  type UndoEntry,
} from '../skills/operator/operator.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from '../tasks/process/manager.ts';
import { done, failed, partial, reasonWords, stopped as stoppedResult, stopWhyOf, type JobResult } from '../tasks/process/result.ts';
import { cutWords, plural } from './style.ts';

/** Track B37: how long a job waits for a player who stands where its next blocks go before it ends. */
export const PLAYER_WAIT_MS = 5 * 60_000;
/**
 * Track RF13: how long an owner's stop of an instant build waits for the command sent before it to be answered (the
 * runner's answer timeout is 5 s), so its line counts every command that ran; past it the line is said as counted then.
 */
export const STOP_END_WAIT_MS = 8000;
/**
 * Track RF13 (W1): a job whose command waits at least this long for room in the minute's window says so once (`undo:
 * waiting 36 s for the command rate`): an `!undo` after a build sent at its own rate was silent for 36.6 s on the Realm.
 */
export const RATE_WAIT_SAY_MS = 2000;
/** Track B37: how often a waiting job looks whether they stepped out. */
const PLAYER_POLL_MS = 1000;
/** Track B37: the waiting line at most once a minute (a player walking through a build is not a line a step). */
const WAIT_SAY_GAP_MS = 60_000;
/**
 * Track B37: a line the player must see: a job's stop and its waiting for them (the survival builder's BUILD_ALERT,
 * commands-build.ts: the quiet level, before any reply waiting past the chat's limit).
 */
export const OPERATOR_ALERT: LineTag = { level: 'quiet', priority: 'alert' };
/** Track B37: an instant build's refusal said after its planning (an untagged line then is `verbose`: a whisper hides it). */
const OPERATOR_REFUSED: LineTag = { level: 'quiet', priority: 'reply' };

/** What operator mode needs from the game: cheats on and the bot op'd. */
export const OP_NEEDED = "operator commands need cheats on and me op'd (/op <my name> in the server console)";

/** The gate a job's work waits at between commands: false once it was stopped. */
interface Gate {
  go(): Promise<boolean>;
  /** One more command done (the watchdog's signal, the status line). */
  step(i: number, of: number): void;
  /** Track B37: what the job waits for now (a player to step out), or undefined: the watchdog's clock stands still meanwhile. */
  wait(what: string | undefined): void;
  /**
   * Track RF14 (F1): how many times the job has lost the body to another process so far (a guard fight, the night, a
   * flight): a walk of its own cut short meanwhile is walked again after `go()`.
   */
  lost(): number;
}

/**
 * One operator job as a user process: `work` sends the commands, waiting at `gate.go()` before each one while the
 * process does not have control (a pause, the night, a flight), and ends when it returns its result.
 */
export class OperatorProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: OperatorCommand | 'build' | 'light';
  readonly label: string;
  readonly result: Promise<JobResult>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: JobResult) => void;
  private started = false;
  private wake: ((on: boolean) => void) | undefined;
  private at = 0;
  private of = 0;
  /** Track B37: what the job waits for (a player to step out of where blocks go). */
  private waits: string | undefined;
  private readonly work: (gate: Gate) => Promise<JobResult>;
  private readonly stoppedLine: (() => JobResult) | undefined;
  private readonly progressLine: (() => string) | undefined;
  /** Track RF13: the work still ends after an owner's stop (its command sent before it is answered): the stop line then. */
  private stopping = false;
  private readonly stopWaitMs: number;
  /** Track RF14 (F1): how many times another process took the body from the job (Gate.lost). */
  private losses = 0;

  /**
   * `stopped`: Track B36: the job's own result when it is stopped (an instant build says its parts). `progress`: Track
   * B37: its own progress words for the status line (an instant build's commands done of all, with the percentage).
   * `stopWaitMs` (Track RF13): how long an owner's stop waits for the work's end before its line is said.
   */
  constructor(name: OperatorCommand | 'build' | 'light', label: string, work: (gate: Gate) => Promise<JobResult>, stopped?: () => JobResult, progress?: () => string, stopWaitMs = STOP_END_WAIT_MS) {
    super();
    this.name = name;
    this.label = label;
    this.work = work;
    this.stoppedLine = stopped;
    this.progressLine = progress;
    this.stopWaitMs = stopWaitMs;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    // (Track RF13: an owner's stop of a job with its own stop line ends with that line, cancelled by the owner; the
    // manager's generic `stopped by the owner (56 of 131 by then)` dropped the parts, the resume and the undo)
    this.outcome = this.result.then(
      (r) => {
        const reason = this.stopReason;
        if (!reason) return r;
        const generic = stoppedResult(reason, r, stopWhyOf(this));
        return reason === 'stopped' && this.stoppedLine && r.why ? { ...generic, why: r.why } : generic;
      },
      (e: unknown) => failed(`${this.name}: ${e instanceof Error ? e.message : String(e)}`),
    );
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(): void {
    if (this.started) {
      this.wake?.(true);
      this.wake = undefined;
      return;
    }
    this.started = true;
    const gate: Gate = {
      go: () => (this.done ? Promise.resolve(false) : this.controlled ? Promise.resolve(true) : new Promise((r) => (this.wake = r))),
      step: (i, of) => {
        this.at = i;
        this.of = of;
      },
      wait: (what) => {
        this.waits = what;
      },
      lost: () => this.losses,
    };
    void this.work(gate).then(
      (r) => {
        if (this.done) return this.stopEnd();
        this.finish();
        this.resolve(r);
      },
      (e: unknown) => {
        if (this.done) return this.stopEnd();
        this.finish();
        this.resolve(failed(`${this.name}: ${e instanceof Error ? e.message : String(e)}`));
      },
    );
  }

  protected halt(why: 'pause' | 'stop'): void {
    // a command already sent ends by itself; the next one waits at the gate (Track RF14: a walk of the job's own cut
    // short by the pause is walked again: Gate.lost)
    if (why === 'pause') this.losses++;
  }

  /** The job's stop line (its own, else the commands sent of all). */
  private stopLine(): JobResult {
    return (
      this.stoppedLine?.() ??
      failed(`${this.name}: stopped after ${this.at} of ${this.of} commands`, {
        got: this.at,
        wanted: this.of,
      })
    );
  }

  /** Track RF13: the work ended after an owner's stop: its line now counts every command that ran. */
  private stopEnd(): void {
    if (!this.stopping) return;
    this.stopping = false;
    this.resolve(this.stopLine());
  }

  protected override onStopped(reason: StopReason): void {
    this.wake?.(false);
    this.wake = undefined;
    // (Track RF13: an owner's stop of a job that runs and has its own line waits for the command it sent before the stop
    // to be answered, at most stopWaitMs: the line said `56 of 131` when the 57th had gone and was answered)
    if (reason === 'stopped' && this.stoppedLine && this.started) {
      this.stopping = true;
      const t = setTimeout(() => this.stopEnd(), this.stopWaitMs);
      (t as { unref?: () => void }).unref?.();
      return;
    }
    this.resolve(this.stopLine());
  }

  stallSignal(): { value: number } {
    return { value: this.at };
  }

  /** Track B37: the job waits on purpose (a player stands where its next blocks go). */
  waitingFor(): string | undefined {
    return this.done ? undefined : this.waits;
  }

  status(): ProcessStatus {
    const now = this.progressLine?.() ?? (this.of ? `command ${Math.min(this.at + 1, this.of)} of ${this.of}` : 'starting');
    return {
      line: `${this.label}: ${now}${this.waits ? `; ${this.waits}` : ''}${this.controlled ? '' : ' (waiting)'}`,
    };
  }
}

/** What the panel's preview shows for a command (decision 0157): the bot's own lines and whether Run now may send it. */
export interface PanelPreview {
  ok: boolean;
  lines: string[];
}

export interface OperatorControl {
  book: OperatorBook;
  /** The running job, if any. */
  running(): OperatorProcess | undefined;
  /** The preview of a command line for the panel; undefined when it is no operator command. */
  preview(text: string): PanelPreview | undefined;
  /**
   * Track B33: `!build <design|preset|file ...> instant [yes]` (`args` without `instant` and `yes`): its preview, or run
   * at once with `yes`; `!build yes|no` answers the preview that waits.
   */
  build(ask: InstantAsk, sender: Sender, reply: Reply): void;
  /** Track B36: `!build resume` of an instant build that did not finish; false when there is none (the builder's own resume). */
  resume(sender: Sender, reply: Reply): boolean;
  /**
   * Track LT1: `!light ... instant [yes]`: the torches' plan (operator.ts lightPlan) previewed, or run at once with `yes`;
   * `!light yes|no` answers the preview that waits.
   */
  light(ask: { plan: OpPlan; yes: boolean } | { confirm: 'yes' | 'no' }, sender: Sender, reply: Reply): void;
  /** Track LT1: an instant `!light` preview waits for this sender's yes. */
  lightWaits(sender: Sender): boolean;
}

/** Track B33: the words of an instant build: the build's own (`design cabin`) and whether it runs at once; or an answer. */
export type InstantAsk = { args: readonly string[]; yes: boolean } | { confirm: 'yes' | 'no' };

/** Track B33: `!build ... instant [yes]` or `!build yes|no` read from the build's words; undefined: another build. */
export function instantAsk(args: readonly string[]): InstantAsk | undefined {
  const w = args.map((a) => a.toLowerCase());
  if (w.length === 1 && (w[0] === 'yes' || w[0] === 'no')) return { confirm: w[0] };
  if (w.length >= 3 && w.at(-1) === 'yes' && w.at(-2) === 'instant') return { args: args.slice(0, -2), yes: true };
  if (w.length >= 2 && w.at(-1) === 'instant') return { args: args.slice(0, -1), yes: false };
  return undefined;
}

const controls = new WeakMap<object, OperatorControl>();

/** The operator commands' control by task (the panel's preview route, tests). */
export function operatorOf(task: object): OperatorControl | undefined {
  return controls.get(task);
}

/** What sends the commands and tells whether the bot is op'd. */
export interface OperatorPorts {
  runner: {
    /** `perMinute`: a rate of the command's own (Track B33: an instant build's, buildInstantRate) over the runner's. */
    run(cmd: string, o?: { pace?: boolean; perMinute?: number; overlap?: boolean; onWait?: (ms: number) => void }): Promise<Answer & { ms: number }>;
  };
  ops: {
    ensure(): Promise<{ state: 'op' | 'not_op' | 'unknown'; line: string }>;
  };
}

export interface OperatorOptions {
  /** The CLI values (where the undo book and the build records live). */
  values?: Readonly<Record<string, unknown>>;
  /** Tests: a book of their own. */
  book?: OperatorBook;
  now?: () => number;
  /** Tests: the command runner and the op check (else `!run`'s, chat/commands-test.ts testControlOf). */
  control?: () => OperatorPorts | undefined;
  /** Track B33: how long an instant build waits before it reads its cells back (the world model takes the server's updates). */
  readBackMs?: number;
  /** Tests (Track B33): an instant build's cells by its words (else the builder's, BuildController.instantCells). */
  instantCells?: (args: readonly string[], touched?: (p: Vec3) => boolean) => InstantCells | string;
  /** Tests (Track B36): the walk to beside a part (else the bot's own, skills.goto). */
  walk?: (goal: NavGoal, opts: GotoOptions) => Promise<SkillResult>;
  /** Tests (Track RF15): the navigator the preview plans its walks to the parts on (else the bot's own, skills.nav). */
  walkNav?: ProbeNav;
  /** Track B36: how long a part's cells may take to come in after a walk (15 s). */
  loadWaitMs?: number;
  /** Tests (Track B37): how long a job waits for a player in its way (PLAYER_WAIT_MS), and how often it looks (1 s). */
  playerWaitMs?: number;
  playerPollMs?: number;
}

/** Track B37: who a job's waiting is said to: its command word, the player who asked (`you`), where its lines go. */
interface Waiter {
  head: string;
  asker: string | undefined;
  reply: Reply;
  /** When the waiting line was said last (at most once a minute). */
  saidAt?: number;
}

/** Track B33: what an instant build sets (BuildController.instantCells): its words for the lines and its cells. */
export interface InstantCells {
  what: string;
  again: string;
  instant: string;
  cells: BuildCells;
  /** Track BD2: what it chose for the place (a map art's square and level), said under the preview. */
  note?: string;
  /** Track BD2: its words with what was chosen (a map art's level): a resume plans it again from them. */
  args?: readonly string[];
}

/** Track B38: a running instant build's changed cells are written to the book every this many commands (and at a stop). */
const TOUCHED_KEEP_EVERY = 100;

/** Track B33: the wait before an instant build's cells are read back. */
export const READ_BACK_MS = READ_BACK_S * 1000;

/**
 * Track B33: a build command whose cells were as planned already changes nothing, and the game says so (measured on BDS
 * 1.26.65, docs/dev/operator.md "Instant builds"): a /setblock answers `commands.setblock.noChange`, a /fill its success
 * with 0 blocks (the runner's `none`), a /clone its success always. Any other answer without success is a refusal.
 */
const UNCHANGED_RE = /^commands\.setblock\.noChange$/;
const unchanged = (r: Answer): boolean => !r.error && (r.none === true || UNCHANGED_RE.test(r.messageId ?? ''));

export type Reply = (m: string, tag?: TagLike) => void;
type Prepared = { plan: OpPlan; yes: boolean } | { save: SaveAsk } | { del: string } | { lines: string[] } | { confirm: 'yes' | 'no' } | { error: string };

/** `1 block`, `75 blocks`. */
const blocksWord = (n: number): string => `${n} block${n === 1 ? '' : 's'}`;

const HELP: Readonly<Record<OperatorCommand, { help: string; example: string }>> = {
  fill: {
    help: "<box> <block> [hollow|outline|keep|replace <block>] (the game's /fill: the whole box at once, shown first; !fill yes runs it, !undo puts it back; needs me op'd. !build fill places the blocks by hand)",
    example: '!fill here 4 4 1 oak_planks',
  },
  empty: {
    help: "<box> (every block in the box becomes air at once with the game's /fill, shown first; a world command: no one's inventory is touched; !undo puts it back. !build clear digs by hand)",
    example: '!empty here 4 4 2',
  },
  clone: {
    help: "<box> to <x y z | waypoint> [masked] [move] (the game's /clone: a copy of the box from that corner, shown first; !clone yes runs it, !undo puts it back; needs me op'd)",
    example: '!clone 0 60 0 4 64 4 to 10 60 0',
  },
  structure: {
    help: "save <name> <box> | load <name> <x y z> [rotate 90|180|270] [mirror x|z] | list | delete <name> (the game's structures: keep a box under a name, put it down elsewhere; a load is shown first and !undo puts it back; needs me op'd)",
    example: '!structure save hut 0 60 0 4 64 4',
  },
  undo: {
    help: `[yes|list] (shows, then puts back, what the last !fill, !empty, !clone or !structure load replaced; the last ${UNDO_KEEP} are kept)`,
    example: '!undo',
  },
};

/** The box a build spec covers (its box, else the bounds of its blocks). */
function specBox(spec: BuildSpec): Box | undefined {
  if (spec.box) return spec.box;
  let min: Box['min'] | undefined;
  let max: Box['max'] | undefined;
  for (const b of spec.places) {
    min = min
      ? {
          x: Math.min(min.x, b.pos.x),
          y: Math.min(min.y, b.pos.y),
          z: Math.min(min.z, b.pos.z),
        }
      : { ...b.pos };
    max = max
      ? {
          x: Math.max(max.x, b.pos.x),
          y: Math.max(max.y, b.pos.y),
          z: Math.max(max.z, b.pos.z),
        }
      : { ...b.pos };
  }
  return min && max ? { min, max } : undefined;
}

export function registerOperatorCommands(d: CommandDeps, o: OperatorOptions = {}): OperatorControl | undefined {
  const { processes, world, chat, log } = d;
  if (!processes || !world) {
    for (const name of OPERATOR_COMMANDS)
      chat.register({
        name,
        help: '(needs walking)',
        group: 'work',
        run: ({ reply }) => reply(d.needsWalking(name)),
      });
    return undefined;
  }
  const now = o.now ?? Date.now;
  const book = o.book ?? new OperatorBook(operatorFile(o.values), (m) => log.warn(m));
  const progressFile = buildProgressFile(o.values);
  /** Track RF16 (F8): the server's answers to reachCommand this session (serverReach: the reach the preview's walks take). */
  const reachSeen: ReachAnswer[] = [];
  let proc: OperatorProcess | undefined;
  const live = (): OperatorProcess | undefined => (proc && !proc.done ? proc : undefined);
  /** The previews waiting for their `yes`, by sender and command. */
  const pending = new Map<string, { plan: OpPlan; at: number }>();
  const keyOf = (s: Sender, cmd: string): string => `${s.kind === 'player' ? s.name.toLowerCase() : 'console'}:${cmd}`;

  const self = (): string => d.selfName().toLowerCase();
  const sites = (): Site[] => {
    const out: Site[] = [];
    const bc = buildControllerOf(d.task);
    const busy = !!bc && !bc.status().startsWith('build: idle');
    const plan = bc?.proc && !bc.proc.done ? bc.proc.runner.plan : busy ? bc?.last : undefined;
    const box = plan ? specBox(plan.spec) : undefined;
    if (busy && plan && box)
      out.push({
        label: plan.spec.label,
        box,
        running: true,
        state: 'running',
      });
    const rec = loadProgress(progressFile);
    if (rec?.box)
      out.push({
        label: rec.label,
        box: rec.box,
        running: busy && rec.state === 'running',
        state: rec.state === 'running' && !busy ? 'not finished' : rec.state,
      });
    return out;
  };
  /** The other players and where their feet are. */
  const players = (): Facts['players'] => [...world.entities.values()].filter((e) => isPlayerEntity(e) && (e.username ?? '').toLowerCase() !== self()).map((e) => ({ name: e.username ?? 'a player', feet: entityFeet(e) }));
  const facts = (): Facts => ({
    blockAt: (p) => world.blockAt(p),
    players: players(),
    self: d.position(),
    sites: sites(),
  });
  const parseCtx = (): ParseCtx | undefined => {
    const pos = d.position();
    if (!pos) return undefined;
    return {
      feet: {
        x: Math.floor(pos.x),
        y: Math.floor(pos.y + 1e-3),
        z: Math.floor(pos.z),
      },
      yaw: world.self.yaw,
      waypoint: (name) => {
        const w = waypointStoreOf(d.task)?.get(name);
        if (!w) return undefined;
        if (w.y === null) return `waypoint ${w.name} has no height: !wp set ${w.name} where it is, or give x y z`;
        return { x: w.x, y: w.y, z: w.z };
      },
      known: (name) => world.registry.stateIdOf(name) !== undefined,
    };
  };

  /** A command's words as a plan, a structure save or delete, lines to say, a confirmation, or why not. */
  const prepare = (cmd: OperatorCommand, args: readonly string[]): Prepared => {
    if (cmd === 'undo') {
      const u = parseUndoArgs(args);
      if ('error' in u) return u;
      if ('confirm' in u) {
        if (u.confirm === 'no') return u;
        const last = book.lastUndo();
        return last ? { plan: undoPlan(last), yes: true } : { lines: [nothingToUndo()] };
      }
      if (u.op === 'list') return { lines: undoList() };
      const last = book.lastUndo();
      return last ? { plan: undoPlan(last), yes: false } : { lines: [nothingToUndo()] };
    }
    const ctx = parseCtx();
    if (!ctx)
      return {
        error: `${cmd}: not ready yet (I do not know where I am): try again in a moment`,
      };
    if (cmd === 'fill' || cmd === 'empty') {
      const r = parseFillArgs(args, ctx, cmd === 'empty');
      if ('error' in r || 'confirm' in r) return r;
      return { plan: fillPlan(r), yes: r.yes };
    }
    if (cmd === 'clone') {
      const r = parseCloneArgs(args, ctx);
      if ('error' in r || 'confirm' in r) return r;
      return { plan: clonePlan(r), yes: r.yes };
    }
    const r = parseStructureArgs(args, ctx);
    if ('error' in r || 'confirm' in r) return r;
    if (r.op === 'list') return { lines: structureList() };
    if (r.op === 'delete') return { del: r.name };
    if (r.op === 'save') return { save: r };
    const e = book.structure(r.name);
    if (!e)
      return {
        error: `structure: cannot run it: I saved no structure called ${r.name} (!structure list); one saved another way: !run /structure load ${r.name} <x y z>`,
      };
    return { plan: loadPlan(r, e.size), yes: r.yes };
  };

  const nothingToUndo = (): string => `undo: nothing to undo (the last ${UNDO_KEEP} changes of !fill, !empty, !clone and !structure load are kept)`;
  const undoList = (): string[] => {
    const all = book.undos();
    if (!all.length) return [nothingToUndo()];
    const rows = [...all].reverse().map((e, i) => `${i === 0 ? 'next: ' : ''}${e.label} (${agoWords(now() - e.at)})`);
    return [`undo: ${all.length} kept, newest first: ${rows.slice(0, 4).join('; ')}${rows.length > 4 ? `; and ${rows.length - 4} older` : ''}`];
  };
  const structureList = (): string[] => {
    const all = book.structures();
    if (!all.length) return ['structure: none saved yet (!structure save <name> <box>)'];
    return [`structure: ${all.length} saved: ${all.map((s) => `${s.name} ${s.size.x} x ${s.size.y} x ${s.size.z}`).join(', ')}`];
  };

  /** The command runner and the op check (the `!run` ones, registered before these). */
  const runner = (): OperatorPorts | undefined => o.control?.() ?? testControlOf(d.task);
  const send = async (cmd: string, perMinute?: number, overlap = false, onWait?: (ms: number) => void): Promise<Answer> => {
    // a guard: only /fill, /clone and /structure ever leave here (never /clear, never !run's refusals)
    if (!sendable(cmd))
      return {
        ok: false,
        successCount: 0,
        params: [],
        error: 'not an operator command',
      };
    const c = runner();
    if (!c)
      return {
        ok: false,
        successCount: 0,
        params: [],
        error: 'the command runner is not ready',
      };
    const r = await c.runner.run(cmd, { pace: true, ...(perMinute ? { perMinute } : {}), ...(overlap ? { overlap } : {}), ...(onWait ? { onWait } : {}) });
    log.debug(`operator: ${cmd}: ${r.ok ? 'ok' : 'refused'} ${r.messageId ?? r.error ?? ''} [${r.params.join(', ')}] ${r.ms} ms`);
    return r;
  };
  /** Track RF16 (F8): reachOf of the answer `r` for corner `p` asked from `self`, kept (reachSeen) when it says. */
  const reachAsk = (p: Vec3, self: { x: number; z: number }, r: Answer): boolean | undefined => {
    const ok = reachOf(r);
    if (ok !== undefined) reachSeen.push({ d2: chunkD2(p, self), ok });
    if (reachSeen.length > 64) reachSeen.splice(0, reachSeen.length - 64);
    return ok;
  };
  /** Cheats on and op'd, else the words that say so. */
  const opCheck = async (cmd: string): Promise<string | undefined> => {
    const c = runner();
    if (!c) return `${cmd}: failed: the command runner is not ready yet: try again in a moment`;
    const op = await c.ops.ensure();
    if (op.state === 'op') return undefined;
    // the op check's words without the test bench's lead-in and the raw signals: `the server gives me member rights`
    const why = op.state === 'unknown' ? "I could not tell whether I am op'd" : op.line.replace(`${NEEDS_OP}: `, '').replace(/ \(permission [^)]*\)/, '');
    return `${cmd}: failed: ${why}: ${OP_NEEDED}; nothing was changed`;
  };

  /**
   * The boxes' corners beyond the reach every server has, asked first with one /testforblock each: a box the server
   * takes no commands in is refused before anything that changes or saves it is sent (decision 0157, "Addendum: the
   * command reach").
   */
  const reachCheck = async (cmd: string, boxes: readonly Box[]): Promise<string | undefined> => {
    const self = facts().self;
    if (!self) return undefined;
    for (const p of farCorners(boxes, self)) {
      const r = await send(reachCommand(p));
      const ok = reachAsk(p, self, r);
      log.info(`operator: ${cmd}: ${p.x} ${p.z} (${Math.round(Math.hypot(p.x + 0.5 - self.x, p.z + 0.5 - self.z))} blocks out): ${ok === undefined ? `no answer (${serverWords(r)})` : ok ? 'the server takes commands there' : `out of the server's reach (${r.messageId ?? ''})`}`);
      if (ok === false) return outOfReachWords(cmd, boxes, p, self);
    }
    return undefined;
  };

  /** The structures of undo entries pushed out of the book (and of an entry dropped), deleted from the world. */
  const deleteStructures = async (names: readonly string[]): Promise<void> => {
    for (const n of names) {
      const r = await send(deleteCommand(n));
      if (!r.ok) log.info(`operator: ${n} was not deleted: ${serverWords(r)}`);
    }
  };
  /**
   * Saves nobody needs any more, deleted after the job's end line: the runner sends at most 60 commands a minute, and
   * a busy minute would hold the end line for housekeeping (an undo of 3 parts waited 39 s for its 3 deletes).
   */
  const deleteLater = (names: readonly string[]): void => {
    if (names.length) void deleteStructures(names);
  };

  /** `x y z` of a player's feet cell. */
  const cellWords = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y + 1e-3)} ${Math.floor(p.z)}`;
  /**
   * Track B37: send `steps` in their order, except that a step with a player standing over its box is put aside, with
   * every later step that may not go before it (nextStep: the same cells, a copy of them, a later phase), and the rest
   * go on; the ones put aside go as soon as nobody stands in them. When every step left waits for a player the job
   * waits (the watchdog's clock stands still), says so once where the asker sees it, goes on by itself when they step
   * out (`going on` when the waiting was said), and ends after PLAYER_WAIT_MS of waiting with who stood where. `before`
   * runs before a step goes (a walk to within reach of it; the players are looked at again after it); `one` sends the
   * step. Either says why the job ends, else undefined; 'stopped' when the job was stopped. Track CB1: `inFlight` over
   * 1 lets that many steps' `one` run at once (each sent before the one before it is answered; the server runs them in
   * the order sent, so a step put aside is still sent after every step it may not overtake); the window is emptied
   * before a wait, a `before` and the end, and every answer of the steps already sent is waited for, also after the
   * first refusal, which is the one said.
   */
  const sendAround = async <S extends OpStep>(
    steps: readonly S[],
    gate: Gate,
    w: Waiter,
    one: (s: S) => Promise<string | undefined>,
    before?: (s: S) => Promise<string | undefined>,
    inFlight = 1,
  ): Promise<string | undefined> => {
    const sent = steps.map(() => false);
    const open: Promise<string | undefined>[] = [];
    /** The answers of the steps in flight down to `keep` unanswered; the first refusal among them. */
    const drain = async (keep: number): Promise<string | undefined> => {
      let why: string | undefined;
      while (open.length > keep) {
        const r = await open.shift()!;
        why ??= r;
      }
      return why;
    };
    const limit = o.playerWaitMs ?? PLAYER_WAIT_MS;
    let seen = players();
    const over = (s: S): { name: string; feet: Vec3 } | undefined => seen.find((q) => playerOver(s.box, [q.feet]));
    let waited = 0;
    let told = false;
    let who = '';
    try {
      for (;;) {
        const late = await drain(Math.max(0, inFlight - 1));
        if (late) return late;
        if (!(await gate.go())) return 'stopped';
        seen = players();
        const blocked = new Map<S, { name: string; feet: Vec3 } | undefined>();
        const nx = nextStep(steps, sent, (s) => {
          const pl = over(s);
          blocked.set(s, pl);
          return !!pl;
        });
        if (!nx) return await drain(0);
        if ('wait' in nx) {
          const late0 = await drain(0);
          if (late0) return late0;
          const pl = blocked.get(steps[nx.wait]!)!;
          const where = cellWords(pl.feet);
          const you = !!w.asker && pl.name.toLowerCase() === w.asker.toLowerCase();
          if (waited >= limit) return `${you ? 'you' : pl.name} stood where blocks go for ${secondsWords(limit / 1000)} (near ${where})`;
          who = pl.name;
          gate.wait(`waiting${waited >= 1000 ? ` ${secondsWords(waited / 1000)}` : ''} for ${pl.name} to step out of where blocks go (near ${where})`);
          if (!told && (w.saidAt === undefined || now() - w.saidAt >= WAIT_SAY_GAP_MS)) {
            told = true;
            w.saidAt = now();
            w.reply(`${w.head}: waiting for ${you ? 'you' : pl.name} to step out of where blocks go (near ${where})`, OPERATOR_ALERT);
          }
          if (waited === 0) log.info(`operator: ${w.head}: ${pl.name} stands where the next blocks go (near ${where}): waiting (at most ${secondsWords(limit / 1000)})`);
          const t = now();
          await new Promise((res) => setTimeout(res, o.playerPollMs ?? PLAYER_POLL_MS));
          waited += Math.max(1, now() - t);
          continue;
        }
        const s = steps[nx.go]!;
        if (before) {
          const late1 = await drain(0);
          if (late1) return late1;
          const why = await before(s);
          if (why) return why;
          seen = players();
          if (over(s)) continue; // (stepped in while the bot walked: put aside at the next look)
        }
        if (waited) {
          log.info(`operator: ${w.head}: ${who} stepped out after ${secondsWords(waited / 1000)}: going on`);
          gate.wait(undefined);
          if (told) w.reply(`${w.head}: going on`, 'normal');
          waited = 0;
          told = false;
        }
        if (inFlight > 1) {
          open.push(one(s));
          sent[nx.go] = true;
          continue;
        }
        const why = await one(s);
        sent[nx.go] = true;
        if (why) return why;
      }
    } finally {
      // (Track CB1: the steps already sent ran: their answers are counted before the job's end line)
      await Promise.all(open);
      gate.wait(undefined);
    }
  };

  /** Run a plan: save what is there for !undo, then the parts; the result in words. */
  const execute = async (plan: OpPlan, gate: Gate, w: Waiter): Promise<JobResult> => {
    const cmd = plan.command;
    const t0 = now();
    const notOp = await opCheck(cmd);
    if (notOp) return failed(notOp);
    // (Track B36: the undo of an instant build in parts goes to each part, as the build did)
    const walks = undoInParts(plan);
    const whole = walks ? boundsOf(plan.changes) : undefined;
    const far = walks ? undefined : await reachCheck(cmd, [...plan.changes, ...plan.reads]);
    if (far) return failed(far);
    const total = plan.saves.length + plan.steps.length;
    let sent = 0;
    // (Track RF13: a wait for the command rate said once)
    let rateSaid = false;
    const onWait = (ms: number): void => {
      if (rateSaid || ms < RATE_WAIT_SAY_MS) return;
      rateSaid = true;
      w.reply(`${cmd}: waiting ${secondsWords(ms / 1000)} for the command rate`, 'normal');
    };
    // 1. what is there, saved for !undo (a part at a time: one structure holds at most 64 x 384 x 64)
    let undoN: number | undefined;
    let names: string[] = [];
    let saveMs = 0;
    /** Track RF26: undo entries pushed out of the book by this job (said in its end line). */
    const dropped: UndoEntry[] = [];
    if (plan.saves.length) {
      undoN = book.takeNumber();
      names = undoNames(undoN, plan.saves.length);
      const ts = now();
      for (const [i, b] of plan.saves.entries()) {
        if (!(await gate.go())) return failed(`${cmd}: stopped before anything changed`);
        const r = await send(saveCommand(names[i]!, b), undefined, false, onWait);
        gate.step(++sent, total);
        if (!r.ok) {
          await deleteStructures(names.slice(0, i));
          return failed(`${cmd}: failed: what is there could not be saved for !undo (${serverWords(r)}); nothing was changed`);
        }
      }
      saveMs = now() - ts;
      const out = book.addUndo({
        n: undoN,
        label: plan.label,
        at: now(),
        parts: names.map((name, i) => ({
          name,
          min: plan.saves[i]!.min,
          max: plan.saves[i]!.max,
        })),
      });
      deleteLater(out.flatMap((e) => e.parts.map((p) => p.name)));
      dropped.push(...out);
    }
    // 2. the parts (Track B37: one a player stands in waits for them, the others go on)
    let changed = 0;
    let doneParts = 0;
    let lightSkipped = 0;
    // (Track RF26: the torches an instant `!light` set, its undo entry; a torch undo's cells no longer a torch)
    const torchesSet: Vec3[] = [];
    let torchesGone = 0;
    const torchUndo = plan.kind === 'undo' && !!plan.undo?.torches;
    const why = await sendAround(
      plan.steps,
      gate,
      w,
      async (s) => {
        // a fill part the world model says is already as asked is not sent (the game would refuse it: nothing to change)
        if (stepChanges(s, (p) => world.blockAt(p)) === 0) {
          doneParts++;
          gate.step(++sent, total);
          return undefined;
        }
        const r = await send(s.cmd, plan.build?.perMinute ?? plan.light?.perMinute, false, onWait);
        gate.step(++sent, total);
        // (Track LT1: a torch whose cell was taken since the plan is left out, `keep`: the rest go on)
        // (a missing answer or a lost op is no taken cell: it ends the run as any refusal)
        if (plan.light && !r.ok && !r.error && !/permission|unknown/i.test(r.messageId ?? '')) {
          lightSkipped++;
          doneParts++;
          return undefined;
        }
        if (plan.light && r.ok) torchesSet.push({ ...s.box.min });
        // (Track RF26: a torch taken away or replaced since: nothing to take away there, the rest go on)
        if (torchUndo && !r.ok && !r.error && !/permission|unknown/i.test(r.messageId ?? '')) {
          torchesGone++;
          doneParts++;
          return undefined;
        }
        // (Track B33: a build's command that found its cells as planned already changed nothing: no refusal)
        if (!r.ok && !(plan.build && unchanged(r))) return `the server refused ${plan.build ? `command ${doneParts + 1} (${s.cmd.split(' ')[0]})` : `part ${doneParts + 1}`}: ${serverWords(r)}`;
        changed += plan.kind === 'fill' ? changedOf(r) : 0;
        doneParts++;
        return undefined;
      },
      whole ? (s) => walkNear(s.box, `part ${doneParts + 1}`, whole, plan.label, '!undo yes', gate) : undefined,
    );
    // Track RF26: an instant `!light`'s undo is the torches it set (no structure saved, none pushed out)
    if (plan.light && torchesSet.length) {
      const out = book.addUndo({ n: book.takeNumber(), label: plan.label, at: now(), parts: [], torches: torchesSet });
      deleteLater(out.flatMap((e) => e.parts.map((p) => p.name)));
      dropped.push(...out);
    }
    const lost = droppedWords(dropped);
    if (lost) log.info(`operator: ${plan.label}: ${lost}`);
    const secs = ((now() - t0) / 1000).toFixed(1);
    const saved = plan.saves.length ? `; saving for !undo took ${(saveMs / 1000).toFixed(1)} s` : '';
    log.info(`operator: ${plan.label}: ${doneParts} of ${plural(plan.steps.length, 'part')}, ${plural(plan.saves.length, 'save')} in ${saveMs} ms, ${secs} s in all${why ? `; ${why}` : ''}`);
    const counts = { got: doneParts, wanted: plan.steps.length };
    if (plan.kind === 'undo') {
      const e = plan.undo!;
      if (!why) {
        book.dropUndo(e.n);
        deleteLater(e.parts.map((p) => p.name));
        if (torchUndo) return done(`undo: took away ${torchWords(plan.steps.length - torchesGone)} of ${e.label} in ${secs} s${torchesGone ? ` (${torchesGone} no longer there)` : ''}`, counts);
        return done(`undo: put back ${blocksWord(plan.blocks)} of ${e.label} in ${secs} s`, counts);
      }
      return doneParts ? partial(`undo: ${doneParts} of ${plural(plan.steps.length, 'part')} put back, then ${why}; !undo yes tries again`, counts) : failed(`undo: failed: ${why}`, counts);
    }
    const what = blocksWord(plan.kind === 'fill' ? changed || plan.blocks : plan.blocks);
    const lostNote = lost ? `; ${lost}` : '';
    if (!why && plan.light) return done(`light: done: ${torchWords(plan.steps.length - lightSkipped)} in ${secs} s${lightSkipped ? ` (${lightSkipped} left out: the cell was taken)` : ''}; !undo takes them away${lostNote}`, { got: plan.steps.length - lightSkipped, wanted: plan.steps.length });
    if (!why) return done(`${cmd}: done: ${what} in ${secs} s (${plan.steps.length} command${plan.steps.length === 1 ? '' : 's'}${saved}); !undo puts it back${lostNote}`, counts);
    if (doneParts === 0 && undoN !== undefined) {
      // nothing changed: the saves are not an undo
      book.dropUndo(undoN);
      deleteLater(names);
      return failed(`${cmd}: failed: ${why}; nothing was changed`, counts);
    }
    return doneParts ? partial(`${cmd}: ${doneParts} of ${plural(plan.steps.length, 'part')} done, then ${why}; !undo puts back what changed`, counts) : failed(`${cmd}: failed: ${why}`, counts);
  };

  /**
   * Start a job as the user process; its end line is said when it ends: done at the quiet level, a stop or a failure as
   * an alert (Track B37: it reaches the player first, as the survival builder's stops do).
   */
  const startJob = (name: OperatorCommand | 'build' | 'light', label: string, work: (g: Gate) => Promise<JobResult>, reply: Reply, stopped?: () => JobResult, progress?: () => string): void => {
    const p = new OperatorProcess(name, label, work, stopped, progress);
    proc = processes.add(p);
    void p.outcome.then((r) => reply(r.why ?? `${name}: ${r.state}`, r.state === 'failed' || r.state === 'partial' ? OPERATOR_ALERT : 'quiet'));
  };
  const busyLine = (cmd: string): string | undefined => {
    const b = live();
    return b ? `${cmd}: cannot run it now: ${b.status().line}: wait for it to end, or !stop it` : undefined;
  };

  /**
   * The preview of a plan (or, with `yes`, the plan run after its checks). `refused` (Track B37): the tag of a refusal
   * (an instant build's, said after its planning, where the player sees it).
   */
  const offer = (plan: OpPlan, yes: boolean, sender: Sender, reply: Reply, refused?: TagLike): void => {
    const cmd = plan.command;
    const key = keyOf(sender, cmd);
    pending.delete(key);
    const busy = busyLine(cmd);
    if (busy) return reply(busy, refused);
    const c = checkPlan(plan, facts());
    if (c.refusal) return reply(c.refusal, refused);
    const l = previewLines(plan, c, plan.undo ? agoWords(now() - plan.undo.at) : undefined);
    if (yes) {
      reply(l.summary);
      if (l.note) reply(l.note);
      if (l.careful) reply(l.careful);
      return runJob(plan, reply, askerOf(sender)); // the run asks the reach itself
    }
    // the reach before a `yes` is offered (the run's own check: one /testforblock per far corner, about 44 ms each, none
    // for a box near the bot): the Realm 2026-12-01 offered `!fill yes` for a box the server then refused
    const show = (): void => {
      reply(l.summary);
      if (l.note) reply(l.note);
      if (l.careful) reply(l.careful);
      pending.set(key, { plan, at: now() });
      reply(l.hint);
    };
    const boxes = [...plan.changes, ...plan.reads];
    const self = facts().self;
    // (Track B36: a build in parts takes the bot within reach of each part as it goes)
    if (!self || farCorners(boxes, self).length === 0 || (plan.build?.parts.length ?? 0) > 1 || undoInParts(plan)) return show(); // within the reach every server has: at once, nothing asked
    void reachCheck(cmd, boxes).then((far) => (far ? reply(far, refused) : show()), show); // no answer: the run asks again
  };

  const confirm = (cmd: OperatorCommand | 'build' | 'light', answer: 'yes' | 'no', sender: Sender, reply: Reply): void => {
    const key = keyOf(sender, cmd);
    const p = pending.get(key);
    pending.delete(key);
    const fresh = p && now() - p.at <= PREVIEW_TTL_MS ? p : undefined;
    if (answer === 'no') return reply(fresh ? `${cmd}: dropped; nothing was changed` : `${cmd}: nothing waits for a yes`);
    if (!fresh) return reply(`${cmd}: cannot run it: nothing waits for a yes (a preview is kept ${PREVIEW_TTL_MS / 60_000} minutes): type the whole command again`);
    const busy = busyLine(cmd);
    if (busy) return reply(busy);
    if (fresh.plan.undo && book.lastUndo()?.n !== fresh.plan.undo.n) return reply('undo: cannot run it: the list changed since the preview: !undo shows the last one again');
    // what may have moved since the preview: players, a build, the loaded chunks
    const c = checkPlan(fresh.plan, facts(), false);
    if (c.refusal) return reply(c.refusal);
    reply(`${cmd}: running ${fresh.plan.label}`);
    runJob(fresh.plan, reply, askerOf(sender));
  };

  const structureSave = (a: SaveAsk, reply: Reply): void => {
    const busy = busyLine('structure');
    if (busy) return reply(busy);
    const s = {
      x: a.box.max.x - a.box.min.x + 1,
      y: a.box.max.y - a.box.min.y + 1,
      z: a.box.max.z - a.box.min.z + 1,
    };
    if (s.x > STRUCTURE_MAX.x || s.y > STRUCTURE_MAX.y || s.z > STRUCTURE_MAX.z)
      return reply(`structure: cannot run it: ${sizeWords(a.box)} is larger than a structure holds (${STRUCTURE_MAX.x} x ${STRUCTURE_MAX.y} x ${STRUCTURE_MAX.z}): save it in smaller boxes`);
    if (book.structure(a.name)) return reply(`structure: cannot run it: ${a.name} is saved already: !structure delete ${a.name} first, or pick another name`);
    const u = unloadedIn(a.box, (p) => world.blockAt(p));
    if (u) return reply(`structure: cannot run it: ${notLoadedWords(u, facts().self)}`);
    reply(`structure: saving ${boxWords(a.box)} as ${a.name}`);
    startJob(
      'structure',
      `structure save ${a.name}`,
      async (g) => {
        const notOp = await opCheck('structure');
        if (notOp) return failed(notOp);
        const far = await reachCheck('structure', [a.box]);
        if (far) return failed(far.replace(/nothing was changed$/, 'nothing was saved'));
        if (!(await g.go())) return failed('structure: stopped before it was saved');
        const r = await send(saveCommand(a.name, a.box));
        g.step(1, 1);
        if (!r.ok) return failed(`structure: failed: ${a.name} was not saved (${serverWords(r)})`);
        book.putStructure({ name: a.name, size: s, from: a.box, at: now() });
        return done(`structure: saved ${a.name} (${sizeWords(a.box)}): !structure load ${a.name} <x y z> puts it down`);
      },
      reply,
    );
  };

  const structureDelete = (name: string, reply: Reply): void => {
    const busy = busyLine('structure');
    if (busy) return reply(busy);
    startJob(
      'structure',
      `structure delete ${name}`,
      async (g) => {
        const notOp = await opCheck('structure');
        if (notOp) return failed(notOp);
        if (!(await g.go())) return failed('structure: stopped before it was deleted');
        const known = !!book.structure(name);
        const r = await send(deleteCommand(name));
        g.step(1, 1);
        if (!r.ok && !known) return failed(`structure: failed: ${name} was not deleted (${serverWords(r)})`);
        book.dropStructure(name);
        return done(`structure: deleted ${name}${r.ok ? '' : ' from my list (the world did not have it)'}`);
      },
      reply,
    );
  };

  for (const name of OPERATOR_COMMANDS) {
    chat.register({
      name,
      group: 'work',
      help: HELP[name].help,
      example: HELP[name].example,
      run: ({ args, sender, reply }) => {
        const r = prepare(name, args);
        if ('error' in r) return reply(r.error);
        if ('lines' in r) {
          for (const l of r.lines) reply(l);
          return;
        }
        if ('confirm' in r) return confirm(name, r.confirm, sender, reply);
        if ('save' in r) return structureSave(r.save, reply);
        if ('del' in r) return structureDelete(r.del, reply);
        offer(r.plan, r.yes, sender, reply);
      },
    });
  }

  // ---- Track B33: instant builds; Track B36: in parts ----------------------------------------------------------------

  let planning: string | undefined;
  const nowCell = (p: { x: number; y: number; z: number }): NowCell | undefined => {
    const b = world.blockAt(p);
    if (!b || b.name === 'unknown') return undefined;
    const c = siteCellOf(asBlockInfo(b));
    return c ? { block: b, free: c.free, liquid: !!c.liquid, built: c.built } : undefined;
  };
  /**
   * Track B36: the bot within the server's reach of `box` and off it (a server that ticks farther than 4 chunks is asked
   * first); when not, a walk to beside it: beside the whole of `whole` first (no wall it puts up shuts the bot in), else
   * beside the box; `before` runs just before the walk. Why not, with what to do (`again` goes on after a !goto);
   * 'stopped' when the job was stopped. Track RF14 (F1): a walk cut short because the job lost the body (a guard fight,
   * the night, a flight) waits at the gate for the job's turn again and walks again from where the bot is then, as a
   * command does; only a walk the job kept the body through ends it.
   */
  const walkNear = async (box: Box, label: string, whole: Box, job: string, again: string, gate: Gate, before?: () => Promise<void>, perMinute?: number, later?: readonly Box[]): Promise<string | undefined> => {
    const ok = (s: Vec3 | undefined): boolean => !!s && boxInReach(box, s) && !playerOver(box, [s]);
    let beforeRan = false;
    for (;;) {
      const self = d.position();
      if (ok(self)) return undefined;
      if (self && !playerOver(box, [self])) {
        let all = true;
        for (const p of farCorners([box], self)) if (reachAsk(p, self, await send(reachCommand(p), perMinute)) !== true) all = false;
        if (all) return undefined;
      }
      const walk = o.walk ?? (d.skills ? (goal: NavGoal, opts: GotoOptions) => d.skills!.goto(goal, opts) : undefined);
      if (!walk || !self) return `${label} is out of my reach and I cannot walk there: !goto ${Math.floor((box.min.x + box.max.x) / 2)} ${Math.floor(self?.y ?? box.max.y)} ${Math.floor((box.min.z + box.max.z) / 2)}, then ${again}`;
      if (!beforeRan) {
        beforeRan = true;
        await before?.();
      }
      const stands = nearStands(box, whole, self);
      if (!stands.length) return `${label} is too far from anywhere I may stand`;
      // (Track RF18, F2: the places from which the most of the parts after this one are in the server's reach, as the
      // preview plans the walk; the rest of them only when no way to those is found)
      const ahead = later?.length ? walkGoals(box, whole, self, later, serverReach(reachSeen)) : stands;
      log.info(`operator: ${job}: walking to within the server's reach of ${label} (${plural(ahead.length, 'place')} beside it${ahead.length < stands.length ? `, the ${ahead.length === 1 ? 'one' : 'ones'} with the most parts after it in reach of ${stands.length}` : ''})`);
      const lost = gate.lost();
      const opts = { digWay: false, allowBreak: false, allowPlace: false, hurtFalls: false, timeoutTicks: 3600 };
      const goal = (q: readonly { x: number; z: number }[]): NavGoal => ({ type: 'any', goals: q.map((s) => ({ type: 'xz' as const, x: s.x, z: s.z })) });
      let res = await walk(goal(ahead), opts);
      if (!res.ok && ahead.length < stands.length && gate.lost() === lost && !ok(d.position())) res = await walk(goal(stands), opts);
      if (ok(d.position())) return undefined;
      if (gate.lost() !== lost) {
        // (the Realm 2026-12-11: a zombie's guard fight cut the undo's walk to part 4, and the job ended `I could not
        // get near part 4 (interrupted)` while its commands, cut the same way, went on after the fight)
        log.info(`operator: ${job}: the walk to ${label} was cut short (${res.ok ? 'ended' : res.reason}) while another job had the body: walking again when it is my turn`);
        if (!(await gate.go())) return 'stopped';
        continue;
      }
      const s = stands[0]!;
      return `I could not get near ${label} (${res.ok ? 'the walk ended out of reach' : reasonWords(res.reason)}): !goto ${s.x} ${Math.floor(self.y)} ${s.z}, then ${again}`;
    }
  };
  /** Track B36: a build's steps (no world in them), kept with its plan for the parts planned when the bot gets there. */
  const resolvedOf = new WeakMap<OpPlan, ResolvedBuild>();
  /**
   * Track RF18 (F2): the box a part's stage `k` sends commands to, as the preview's walks and the job's take it (none: the
   * stage sends nothing): its planned box, or its columns while not planned.
   */
  const sentBox = (p: InstantPart, k: number): Box[] => {
    const q = p.plan;
    if (k === 0) return p.actions.length && (!q || q.commands || p.holds) ? [q ? q.box : p.cut.box] : [];
    return q?.passes[k as 0 | 1 | 2].length ? [q.box] : [];
  };
  /** Track B36: the boxes a build changes: each part's that sets something (planned: its grid's box; not yet: its columns). */
  const partBoxes = (parts: readonly InstantPart[]): Box[] => parts.flatMap((p) => (p.plan ? (p.plan.commands || p.holds ? [p.plan.box] : []) : p.actions.length ? [p.cut.box] : []));
  /**
   * Track B36: a part's targets planned (its own grid, in slices; a build in parts without the random runs after the first
   * passes); Track B38: `touched`, the cells the build's own runs changed (never the ground).
   */
  const planOne = async (r: ResolvedBuild, p: InstantPart, many: boolean, touched?: Touched): Promise<PartPlan | Vec3> => {
    const t = targetsOf(r, nowCell, blockSchema(), p.actions, touched?.size ? (c) => touched.has(c) : undefined);
    if (t.unloaded) return t.unloaded;
    return (await planPart(t, many ? { budgetMs: 0 } : {})) ?? { box: p.cut.box, passes: [[], [], []], cells: 0, same: 0, replaced: new Map(), copies: 0, commands: 0, naive: 0, strategy: 'none', planMs: 0, left: t.left, kept: t.kept, check: [] };
  };
  /**
   * The build's parts and their plans as an OpPlan (each part planned a slice at a time: the bot keeps its ticks), or why
   * not; Track B38: `touched`, the cells a stopped run of it changed (its job goes on adding to them).
   */
  const planBuild = async (c: InstantCells, args: readonly string[], reply?: Reply, touched?: Touched): Promise<OpPlan | string> => {
    const no = (why: string): string => `build: cannot run it: ${why}`;
    const r = instantActions(c.cells);
    const box = actionsBox(r.actions);
    if (!box) return no(`${c.what} sets no block`);
    const size = { x: box.max.x - box.min.x + 1, y: box.max.y - box.min.y + 1, z: box.max.z - box.min.z + 1 };
    if (size.x > INSTANT_MAX.x || size.y > INSTANT_MAX.y || size.z > INSTANT_MAX.z)
      return no(`its box is ${size.x} x ${size.y} x ${size.z}, more than an instant build takes (${INSTANT_MAX.x} x ${INSTANT_MAX.y} x ${INSTANT_MAX.z}): ${c.again} places it by hand`);
    const cut = cutParts(box);
    const split = splitActions(r.actions, cut);
    const parts: InstantPart[] = cut.map((cc, i) => ({ cut: cc, actions: split.parts[i]!, holds: split.holds[i]! }));
    const many = cut.length > 1;
    if (many && reply) reply(`build: planning ${c.what} in ${plural(cut.length, 'part')}`, 'quiet');
    let unloaded: Vec3 | undefined;
    let empty = true;
    for (const p of parts) {
      if (!p.actions.length) continue;
      const q = await planOne(r, p, many, touched);
      if ('passes' in q) {
        p.plan = q;
        empty &&= q.commands === 0 && q.check.length === 0 && q.left.length === 0 && q.kept === 0;
      } else unloaded ??= q;
    }
    if (unloaded && parts.every((p) => !p.plan)) return no(notLoadedWords(unloaded, facts().self));
    if (empty && !unloaded) return no(`${c.what} sets no block`);
    const perMinute = d.settings.get('buildInstantRate');
    const inFlight = d.settings.get('buildInstantInFlight');
    const info = partsInfo(parts, { what: c.what, again: c.again, instant: c.instant, perMinute, ...(inFlight > 1 ? { inFlight } : {}), args, ...(c.note ? { note: c.note } : {}) }, box, r.refused);
    if (touched?.size) info.touched = touched;
    // (Track RF14, W2: the walks to the parts in the preview's time: on the Realm the walk to the first part was 13.3 s
    // of a build of 4 390 commands previewed at 28 s)
    const self = facts().self;
    if (many && self) {
      const order = stageOrder(parts.map((p) => p.cut)).flatMap(([i, k]) => sentBox(parts[i]!, k));
      // (Track RF15, F1: each walk planned by the navigator over the known world as walkNear walks it, else round the
      // build: the castle's preview said 30 s of walking by the straight lines and the bot walked 79 s round it)
      const nav = o.walkNav ?? d.skills?.nav;
      // (Track RF16, F8: within the reach the server shows, as walkNear asks it: a few corners asked here first, the
      // nearest first, to the first refusal. RC16: a castle previewed 77 s of walking, walked 13 s)
      for (const p of runner() ? reachProbes(order, self, reachSeen) : []) if (reachAsk(p, self, await send(reachCommand(p))) !== true) break;
      const reach = serverReach(reachSeen);
      // (Track RF17, F2: each walk with the walls of the parts sent before it up, as the job walks it; the walks logged)
      const legs: string[] = [];
      const blocks = await walkBlocks(order, box, self, nav ? probeLeg(nav, box) : undefined, reach, legs);
      log.info(`operator: build ${c.what}: about ${Math.round(blocks)} blocks of walking to the parts${legs.length ? ` (${legs.join(', ')})` : ''}, the server's reach ${reach.toFixed(2)} chunks`);
      if (blocks > 0) info.walkS = blocks / WALK_BLOCKS_PER_S;
    }
    const steps =parts.flatMap((p) => (p.plan ? [...p.plan.passes[0], ...p.plan.passes[1], ...p.plan.passes[2]] : []));
    const saves = parts.flatMap((p) => (p.plan && (p.plan.commands || p.holds) ? partSaves(p.plan.box) : []));
    log.info(
      `operator: build ${c.what}: ${plural(info.cells, 'cell')} to set in ${size.x} x ${size.y} x ${size.z}, ${plural(parts.length, 'part')}${info.unplanned ? ` (${info.unplanned} not loaded: about ${info.estimate} commands)` : ''}: ${plural(info.commands, 'command')} (${plural(info.copies, 'clone')}; naive ${info.naive}; ${info.strategy}) planned in ${info.planMs} ms`,
    );
    const plan: OpPlan = { kind: 'build', command: 'build', label: `build ${c.what} instantly`, changes: partBoxes(parts), reads: [], steps, saves, blocks: info.cells, build: info };
    resolvedOf.set(plan, r);
    return plan;
  };
  const buildCells = (args: readonly string[], touched?: Touched): InstantCells | string => {
    const bc = o.instantCells ? undefined : buildControllerOf(d.task);
    if (!bc && !o.instantCells) return 'cannot run it: the builder is not ready yet: try again in a moment';
    const t = touched?.size ? (p: Vec3): boolean => touched.has(p) : undefined;
    return o.instantCells ? o.instantCells(args, t) : bc!.instantCells(args, t);
  };
  /**
   * Track B38: the cells a stopped run of the build with these words changed (kept with its resume), so a plan of it
   * again (`!build resume`, or the same `!build ... instant`) takes what that run left as the build's own.
   */
  const touchedOf = (args: readonly string[]): Touched | undefined => {
    const rec = book.instantResume();
    if (!rec?.touched?.length || rec.args.join(' ').toLowerCase() !== args.join(' ').toLowerCase()) return undefined;
    return new Touched(rec.touched);
  };
  const buildAsk = (ask: InstantAsk, sender: Sender, reply: Reply): void => {
    if ('confirm' in ask) return confirm('build', ask.confirm, sender, reply);
    pending.delete(keyOf(sender, 'build'));
    const busy = busyLine('build');
    if (busy) return reply(busy);
    if (planning) return reply(`build: cannot run it now: I am planning ${planning}: ask again in a moment`);
    const touched = touchedOf(ask.args);
    const c = buildCells(ask.args, touched);
    if (typeof c === 'string') return reply(`build: ${c}`);
    planning = c.what;
    // (Track B37: a line said after the planning is no longer the handler's: untagged it would be `verbose`)
    const later: Reply = (m, t) => reply(m, t ?? 'normal');
    void planBuild(c, c.args ?? ask.args, reply, touched).then(
      (p) => {
        planning = undefined;
        if (typeof p === 'string') return reply(p, OPERATOR_REFUSED);
        offer(p, ask.yes, sender, later, OPERATOR_REFUSED);
      },
      (e: unknown) => {
        planning = undefined;
        reply(`build: cannot run it: ${e instanceof Error ? e.message : String(e)}`, OPERATOR_REFUSED);
      },
    );
  };

  /** Track B36: `!build resume` of an instant build that did not finish: planned again from its words, its done parts set nothing. */
  const resumeBuild = (sender: Sender, reply: Reply): boolean => {
    const rec = book.instantResume();
    if (!rec) return false;
    const busy = busyLine('build');
    if (busy) {
      reply(busy);
      return true;
    }
    if (planning) {
      reply(`build: cannot run it now: I am planning ${planning}: ask again in a moment`);
      return true;
    }
    const touched = touchedOf(rec.args);
    const c = buildCells(rec.args, touched);
    if (typeof c === 'string') {
      reply(`build: cannot resume ${rec.what}: ${c.replace(/^cannot run it: /, '')}`);
      return true;
    }
    planning = c.what;
    void planBuild(c, rec.args, reply, touched).then(
      (p) => {
        planning = undefined;
        if (typeof p === 'string') return reply(p.replace(/^build: cannot run it: /, `build: cannot resume ${rec.what}: `), OPERATOR_REFUSED);
        const ch = checkPlan(p, facts());
        if (ch.refusal && !ch.refusal.includes('nothing to change')) return reply(ch.refusal, OPERATOR_REFUSED);
        if (ch.refusal) {
          book.setInstantResume(undefined);
          return reply(`build: ${rec.what} is done already: every cell as planned; !undo puts it back`, 'quiet');
        }
        reply(`build: resuming ${p.build!.what} instantly: ${plural(p.build!.cells, 'block')} left to set, ${commandWords(p)}`, 'normal');
        pending.delete(keyOf(sender, 'build'));
        runJob(p, reply, askerOf(sender), rec.n);
      },
      (e: unknown) => {
        planning = undefined;
        reply(`build: cannot resume ${rec.what}: ${e instanceof Error ? e.message : String(e)}`, OPERATOR_REFUSED);
      },
    );
    return true;
  };

  /**
   * Track B36: an instant build's job: each part in the cut's order, the bot within the server's reach of it first (a
   * walk to beside it when it is not), the part saved for `!undo` just before its commands (one undo entry for the whole
   * build, its parts undone last first), its plain blocks; a part's hanging blocks and liquids once every part round it
   * has its plain blocks; each part read back once it and the parts round it are done. A part not loaded when the build
   * was shown is planned when the bot gets there.
   */
  const buildJob = (plan: OpPlan, w: Waiter, resumeOf?: number): { run: (gate: Gate) => Promise<JobResult>; stopped: () => JobResult; progress: () => string } => {
    const b = plan.build!;
    const head = `build: ${b.what}`;
    const parts = b.parts;
    const many = parts.length > 1;
    const r = resolvedOf.get(plan);
    const nb = partNeighbours(parts.map((p) => p.cut));
    const finished = new Set<number>();
    const st = { cmds: 0, saves: 0, saveMs: 0, part: 0, walking: false, again: 0 };
    const total = (): number => parts.reduce((n, p) => n + (p.plan ? p.plan.commands : 0), 0) + b.estimate;
    // (Track B37: counted in commands: `0 of 20 parts done` after 968 commands, every part's plain blocks still going
    // in, read as nothing done)
    const counts = (): { got: number; wanted: number } => ({ got: st.cmds, wanted: total() });
    const progress = (): string => (many ? `${finished.size} of ${plural(parts.length, 'part')} done (${st.cmds} of ${plural(total(), 'command')})` : `${st.cmds} of ${plural(total(), 'command')} sent`);
    /** Track B37: what the player reads: `968 of 5926 commands done (16%)`. */
    const doneWords = (): string => `${st.cmds} of ${plural(total(), 'command')} done (${total() ? Math.floor((100 * st.cmds) / total()) : 0}%)`;
    /** Track RF13: how far a stopped build got: `57 of 131 commands done (43%), 1 of 3 parts done`. */
    const howFar = (): string => `${doneWords()}${many ? `, ${finished.size} of ${plural(parts.length, 'part')} done` : ''}`;
    /**
     * Track B37: the status line: the commands done and the part the bot is at. Track RF14 (W4): the parts done as the
     * stop line counts them, then the part it walks to or sends (`3082 of 4390 commands done (70%), 10 of 20 parts done,
     * sending part 15`; it said `part 15 of 20` while the stop line said `10 of 20 parts done`: a part is done once its
     * hanging blocks are in, after the parts round it have their plain blocks).
     */
    const now_ = (): string => `${howFar()}${many ? `, ${st.walking ? 'walking to' : 'sending'} part ${st.part + 1}` : ''}`;
    /** Track B37: a stop in plain words, the cause first (cut to fit the chat's 200), then how far it got and what goes on. */
    const stopLine = (cause: string | undefined, tail: string): string => {
      const rest = `${howFar()}. ${tail}`;
      return cause ? `build stopped: ${cutWords(cause, Math.max(40, 200 - 'build stopped: . '.length - rest.length))}. ${rest}` : `build stopped: ${rest}`;
    };
    const resumeWords = '!build resume carries on, !undo puts back what changed';
    /** Track B37: the end's full words kept for the panel's build card and `!build more`. */
    const keepFull = (title: string, lines: string[]): void => buildControllerOf(d.task)?.keepFull('instant', title, lines);
    let undoN: number | undefined;
    /** Track B38: the cells this build's commands changed (its runs before, then this one's). */
    const touched = b.touched ?? new Touched();
    let t0 = 0;
    /** Track RF13: how far it got when it stopped (`!build status` says it while the build waits for a resume). */
    let stopWords: string | undefined;
    /** The build kept for `!build resume` with the cells its commands changed so far. */
    const keepResume = (): void =>
      book.setInstantResume({ args: [...b.args], what: b.what, ...(undoN !== undefined ? { n: undoN } : {}), at: t0, ...(touched.size ? { touched: touched.boxes() } : {}), ...(stopWords ? { stop: stopWords } : {}) });
    const run = async (gate: Gate): Promise<JobResult> => {
      t0 = now();
      const notOp = await opCheck('build');
      if (notOp) return failed(notOp);
      if (!many) {
        const far = await reachCheck('build', plan.changes);
        if (far) return failed(far);
      }
      // (Track CB1: with commands in flight their count sets the pace, and the saves and reach questions between them
      // go at the same rate, never waiting behind the minute's burst)
      const inFlight = Math.max(1, b.inFlight ?? 1);
      const perMinute = inFlight > 1 ? IN_FLIGHT_PER_MINUTE : b.perMinute;
      // a resumed build's saves go into its own undo entry while it is the newest (then !undo takes the whole build back)
      undoN = resumeOf !== undefined && book.lastUndo()?.n === resumeOf ? resumeOf : undefined;
      const madeHere: string[] = [];
      let g = Math.max(-1, ...(undoN !== undefined ? book.undoEntry(undoN)!.parts.map((p) => p.g ?? 0) : [])) + 1;
      let sent = 0;
      let why: string | undefined;
      const wrong: { pos: Vec3; want: string; have: string }[] = [];
      let checked = 0;
      let unseen = 0;
      const read = new Set<number>();
      /** The parts done whose neighbours are done too (a bed's foot set from the next part): read back after one wait. */
      const readBack = async (): Promise<void> => {
        const ready = [...finished].filter((i) => !read.has(i) && nb[i]!.every((j) => finished.has(j)));
        if (!ready.length) return;
        await new Promise((res) => setTimeout(res, o.readBackMs ?? READ_BACK_MS));
        for (const i of ready) {
          read.add(i);
          const check = parts[i]!.plan?.check ?? [];
          checked += check.length;
          for (const c of check) if (!world.blockAt(c.pos)) unseen++;
          wrong.push(...wrongAfter(check, (p) => world.blockAt(p)));
        }
      };
      /** The bot within the server's reach of `box` and off it; a walk to beside it when not (after reading back what is done here). */
      const near = async (i: number, box: Box, label: string, later?: readonly Box[]): Promise<string | undefined> => {
        // (Track RF14, W4: the status line names the part walked to)
        st.part = i;
        st.walking = true;
        try {
          return await walkNear(box, label, b.box, plan.label, '!build resume', gate, readBack, perMinute, later);
        } finally {
          st.walking = false;
        }
      };
      /** A part's plan (one not loaded when the build was shown: the bot goes near it, then reads it). */
      const planned = async (i: number, later?: readonly Box[]): Promise<PartPlan | string> => {
        const p = parts[i]!;
        if (p.plan) return p.plan;
        if (!r) return `part ${i + 1} was not planned`;
        const label = `part ${i + 1} (${p.cut.box.min.x} ${p.cut.box.min.z} to ${p.cut.box.max.x} ${p.cut.box.max.z})`;
        const far = await near(i, p.cut.box, label, later);
        if (far) return far;
        for (let waited = 0; ; waited += 500) {
          const q = await planOne(r, p, many, touched);
          if ('passes' in q) {
            p.plan = q;
            log.info(`operator: ${plan.label}: ${label} planned: ${plural(q.commands, 'command')} in ${q.planMs} ms`);
            return q;
          }
          if (waited >= (o.loadWaitMs ?? 15_000)) return `${label} is not loaded (${q.x} ${q.y} ${q.z})`;
          await new Promise((res) => setTimeout(res, 500));
        }
      };
      /** The part saved for !undo (into the build's entry). */
      const save = async (q: PartPlan): Promise<string | undefined> => {
        const boxes = partSaves(q.box);
        const first = undoN === undefined;
        undoN ??= book.takeNumber();
        const at0 = book.undoEntry(undoN)?.parts.length ?? 0;
        const one = first && !many && boxes.length === 1;
        const names = boxes.map((_, k) => (one ? `${UNDO_PREFIX}${undoN}` : `${UNDO_PREFIX}${undoN}_${at0 + k + 1}`));
        const ts = now();
        for (const [k, box] of boxes.entries()) {
          if (!(await gate.go())) {
            await deleteStructures(names.slice(0, k));
            return 'stopped';
          }
          const res = await send(saveCommand(names[k]!, box), perMinute);
          gate.step(++sent, total() + st.saves + boxes.length);
          if (!res.ok) {
            await deleteStructures(names.slice(0, k));
            return `what is there could not be saved for !undo (${serverWords(res)})`;
          }
        }
        st.saveMs += now() - ts;
        st.saves += boxes.length;
        madeHere.push(...names);
        const undoParts = boxes.map((box, k) => ({ name: names[k]!, min: box.min, max: box.max, ...(many || resumeOf !== undefined ? { g } : {}) }));
        g++;
        if (first) {
          const out = book.addUndo({ n: undoN, label: plan.label, at: now(), parts: undoParts });
          deleteLater(out.flatMap((e) => e.parts.map((p) => p.name)));
          // (Track RF26: an undo pushed out is said)
          const lost = droppedWords(out);
          if (lost) {
            log.info(`operator: ${plan.label}: ${lost}`);
            w.reply(`build: ${lost}`, 'quiet');
          }
        }
        else book.extendUndo(undoN, undoParts);
        keepResume();
        return undefined;
      };
      /**
       * One pass of a part's commands (Track B37: one with a player standing over its box waits for them while the
       * others go on; the pass ends when all are sent, so a part's hanging blocks still wait for its plain ones). Track
       * CB1: with `buildInstantInFlight` over 1, up to that many are sent before the first is answered (sendAround's
       * window; the server runs them in the order sent).
       */
      const pass = async (i: number, q: PartPlan, k: 0 | 1 | 2): Promise<string | undefined> => {
        st.part = i;
        // (in flight, the commands before this one may still be unanswered: its number is counted as it goes)
        let issued = st.cmds;
        return sendAround(
          q.passes[k],
          gate,
          w,
          async (s) => {
            const n = ++issued;
            const res = await send(s.cmd, perMinute, inFlight > 1);
            gate.step(++sent, total() + st.saves);
            // (a command that found its cells as planned already changed nothing: no refusal)
            if (!res.ok && !unchanged(res)) return `the server refused command ${n} (${s.cmd.split(' ')[0]})${many ? ` of part ${i + 1}` : ''}: ${serverWords(res)}`;
            st.cmds++;
            // (Track B38: what it changed is the build's own on a resume; kept in the book every so often, and at a stop.
            // Track CB1: in flight, every command sent is answered before the job ends, so each one that ran is in)
            touched.add(s.box);
            if (st.cmds % TOUCHED_KEEP_EVERY === 0) keepResume();
            return undefined;
          },
          undefined,
          inFlight,
        );
      };
      /**
       * Track BD2: the cells read back wrong set once more, each with its own `/setblock` (a door's or a bed's second
       * cell and more than SET_AGAIN_MAX cells are left to `!build ... [instant]`), part by part with the bot in reach,
       * the plain blocks first and from the bottom up; then read back again. The cells still wrong, and the commands sent.
       */
      const setAgain = async (bad: readonly { pos: Vec3; want: string; have: string }[]): Promise<{ wrong: { pos: Vec3; want: string; have: string }[]; sent: number } | 'stopped' | undefined> => {
        const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
        const want = new Map<string, { cell: CheckCell; part: number }>();
        parts.forEach((p, i) => {
          for (const c of p.plan?.check ?? []) want.set(key(c.pos), { cell: c, part: i });
        });
        const todo = bad.flatMap((w) => {
          const t = want.get(key(w.pos));
          return t && !twoCell(t.cell) ? [t] : [];
        });
        if (!todo.length || todo.length > SET_AGAIN_MAX) {
          if (todo.length) log.info(`operator: ${plan.label}: ${plural(todo.length, 'cell')} read back wrong: more than ${SET_AGAIN_MAX}, not set again`);
          return undefined;
        }
        todo.sort((a, b) => a.part - b.part || phaseOf(a.cell.name) - phaseOf(b.cell.name) || a.cell.pos.y - b.cell.pos.y);
        let sent = 0;
        let cut: string | undefined;
        const tried: CheckCell[] = [];
        for (let j = 0; j < todo.length && !cut; ) {
          const i = todo[j]!.part;
          const box = parts[i]!.plan!.box;
          if (many) {
            const far = await near(i, box, `part ${i + 1}`);
            if (far === 'stopped') return 'stopped';
            if (far) {
              cut = far;
              break;
            }
          }
          for (; j < todo.length && todo[j]!.part === i; j++) {
            if (!(await gate.go())) return 'stopped';
            const c = todo[j]!.cell;
            const res = await send(setblockCommand(c), perMinute);
            sent++;
            tried.push(c);
            touched.add({ min: c.pos, max: c.pos });
            if (!res.ok && !unchanged(res)) log.info(`operator: ${plan.label}: ${c.pos.x} ${c.pos.y} ${c.pos.z} ${c.name} set again: ${serverWords(res)}`);
          }
        }
        if (tried.length) await new Promise((res) => setTimeout(res, o.readBackMs ?? READ_BACK_MS));
        const still = wrongAfter(tried, (p) => world.blockAt(p));
        const triedAt = new Set(tried.map((c) => key(c.pos)));
        const left = [...bad.filter((w) => !triedAt.has(key(w.pos))), ...still];
        log.info(`operator: ${plan.label}: ${plural(bad.length, 'cell')} read back wrong; ${plural(tried.length, 'cell')} set again, ${still.length} still wrong${cut ? ` (${cut})` : ''}`);
        return { wrong: left, sent };
      };
      const stages = stageOrder(parts.map((p) => p.cut));
      // (Track RF18, F2: the boxes sent after stage `j`, as the preview's walks count them: a walk goes where the most
      // of them are in reach)
      const laterOf = (j: number): Box[] => stages.slice(j + 1).flatMap(([i, k]) => sentBox(parts[i]!, k));
      for (const [j, [i, k]] of stages.entries()) {
        const p = parts[i]!;
        if (k === 0 && p.actions.length) {
          const q = await planned(i, laterOf(j));
          if (typeof q === 'string') {
            why = q;
            break;
          }
          if (q.commands === 0 && !p.holds) continue;
          why = many ? await near(i, q.box, `part ${i + 1}`, laterOf(j)) : undefined;
          if (why) break;
          if (!(await gate.go())) {
            why = 'stopped';
            break;
          }
          why = await save(q);
          if (why) break;
          why = await pass(i, q, 0);
          if (why) break;
        } else if (k > 0) {
          const q = p.plan;
          if (q?.passes[k].length) {
            why = many ? await near(i, q.box, `part ${i + 1}`, laterOf(j)) : undefined;
            if (why) break;
            why = await pass(i, q, k);
            if (why) break;
          }
          if (k === 2) finished.add(i);
        }
      }
      // (Track RF13: an owner's stop is said as soon as the commands sent are answered: the resume reads the parts again)
      if (why !== 'stopped') await readBack();
      // (Track BD2: the cells read back wrong set again once, each by itself, the blocks first and what hangs on them
      // after, from the bottom up: on the Realm 16 wildflowers of a castle's 32 273 cells were air after its commands,
      // their dirt set after them, and a second instant pass set them)
      if (!why && wrong.length) {
        const again = await setAgain(wrong);
        if (again === 'stopped') why = 'stopped';
        else if (again) {
          wrong.splice(0, wrong.length, ...again.wrong);
          st.again = again.sent;
        }
      }
      const secs = ((now() - t0) / 1000).toFixed(1);
      log.info(`operator: ${plan.label}: ${progress()}, ${plural(st.saves, 'save')} in ${Math.round(st.saveMs)} ms, ${secs} s in all; read back ${plural(checked, 'cell')}${st.again ? ` (${st.again} set again)` : ''}, ${wrong.length} not as planned${unseen ? `, ${unseen} not seen` : ''}${wrong.length ? `: ${wrong.slice(0, 12).map((w) => `${w.pos.x} ${w.pos.y} ${w.pos.z} ${w.want} holds ${w.have}`).join(', ')}` : ''}${why ? `; ${why}` : ''}`);
      if (why && st.cmds === 0) {
        // nothing changed: this run's saves are no undo
        if (undoN !== undefined && madeHere.length) {
          // (a resumed build's entry keeps the saves of the runs before; a new one's goes, and nothing is left to resume)
          if (!book.dropUndoParts(undoN, madeHere)) {
            book.dropUndo(undoN);
            book.setInstantResume(undefined);
          }
          deleteLater(madeHere);
        }
        keepFull(`${b.what}: failed`, [`${head}: failed: ${why}; nothing was changed`]);
        return failed(`${head}: failed: ${why}; nothing was changed`, counts());
      }
      const wrongWords = wrong.length ? `${wrong[0]!.pos.x} ${wrong[0]!.pos.y} ${wrong[0]!.pos.z} ${wrong[0]!.want} holds ${wrong[0]!.have}${wrong.length > 1 ? `, +${wrong.length - 1} more` : ''}` : '';
      if (why) {
        stopWords = howFar();
        keepResume();
        // (Track B37: the chat's line plain and short, the cause first; the parts, the saves and the whole cause kept)
        const notAsPlanned = wrong.length ? `; ${plural(wrong.length, 'cell')} not as planned (${wrongWords})` : '';
        keepFull(`${b.what}: stopped`, [`${head}: stopped: ${why}`, `${progress()}, ${plural(st.saves, 'save')} for !undo, ${secs} s${notAsPlanned}`, resumeWords]);
        return partial(stopLine(why === 'stopped' ? undefined : why, resumeWords), counts());
      }
      book.setInstantResume(undefined);
      const savedWords = st.saves ? `; saving for !undo took ${(st.saveMs / 1000).toFixed(1)} s` : '';
      const sentWords = `${plural(b.cells, 'block')} in ${plural(st.cmds, 'command')}${many ? ` over ${plural(parts.length, 'part')}` : ''}, ${secs} s${savedWords}`;
      const notSeen = unseen ? ` (${plural(unseen, 'cell')} out of my sight not read)` : '';
      if (!wrong.length) return done(`${head}: done: ${sentWords}; read back: every cell as planned${st.again ? ` (${plural(st.again, 'cell')} set a second time)` : ''}${notSeen}; !undo puts it back`, counts());
      // (a job's why is cut at 200 characters: what fixes it first, the cells last)
      return partial(`${head}: built, but ${wrong.length} of ${plural(checked, 'cell')} ${checked === 1 ? 'is' : 'are'} not as planned: ${b.again} [instant] sets them again, !undo puts it all back (${wrongWords})`, counts());
    };
    const stopped = (): JobResult => {
      if (!st.cmds && !st.saves) return failed('build stopped: nothing was changed', counts());
      // (Track RF13: kept with the build to resume, for `!build status`)
      stopWords = howFar();
      if (book.instantResume()?.at === t0) keepResume();
      return failed(stopLine(undefined, resumeWords), counts());
    };
    return { run, stopped, progress: now_ };
  };

  /** Run a plan as the user process (an instant build as its job of parts); `asker` (Track B37): who the waiting calls `you`. */
  const runJob = (plan: OpPlan, reply: Reply, asker: string | undefined, resumeOf?: number): void => {
    const w: Waiter = { head: plan.command, asker, reply };
    if (!plan.build) return startJob(plan.command, plan.label, (g) => execute(plan, g, w), reply);
    const job = buildJob(plan, w, resumeOf);
    startJob('build', plan.label, (g) => job.run(g), reply, job.stopped, job.progress);
  };
  const askerOf = (s: Sender): string | undefined => (s.kind === 'player' ? s.name : undefined);

  const control: OperatorControl = {
    book,
    running: live,
    build: buildAsk,
    resume: resumeBuild,
    light: (ask, sender, reply) => ('confirm' in ask ? confirm('light', ask.confirm, sender, reply) : offer(ask.plan, ask.yes, sender, reply)),
    lightWaits: (sender) => {
      const p = pending.get(keyOf(sender, 'light'));
      return !!p && now() - p.at <= PREVIEW_TTL_MS;
    },
    preview: (text) => {
      const [w = '', ...args] = text.trim().replace(/^!/, '').split(/\s+/).filter(Boolean);
      const name = w.toLowerCase() as OperatorCommand;
      if (!OPERATOR_COMMANDS.includes(name)) return undefined;
      const r = prepare(name, args);
      if ('error' in r) return { ok: false, lines: [r.error] };
      if ('lines' in r) return { ok: true, lines: r.lines };
      if ('confirm' in r)
        return {
          ok: false,
          lines: [`${name}: the panel sends the whole command: type it with its box`],
        };
      if ('save' in r)
        return {
          ok: true,
          lines: [`structure: saves ${boxWords(r.save.box)} as ${r.save.name}`],
        };
      if ('del' in r) return { ok: true, lines: [`structure: deletes ${r.del}`] };
      const busy = busyLine(name);
      if (busy) return { ok: false, lines: [busy] };
      const c = checkPlan(r.plan, facts());
      if (c.refusal) return { ok: false, lines: [c.refusal] };
      const l = previewLines(r.plan, c, r.plan.undo ? agoWords(now() - r.plan.undo.at) : undefined);
      const parts = r.plan.steps.length > 1 ? ` It goes in ${plural(r.plan.steps.length, 'part')} of at most ${COMMAND_BLOCKS} blocks.` : '';
      const how =
        r.plan.kind === 'undo' ? `It loads what was saved (${r.plan.steps.length} part${r.plan.steps.length === 1 ? '' : 's'}).` : `What is there is saved first: !undo puts it back.${parts}`;
      return {
        ok: true,
        lines: [l.summary, ...(l.careful ? [l.careful] : []), how],
      };
    },
  };
  controls.set(d.task, control);
  log.info(`operator: !fill, !empty, !clone, !structure and !undo ready (undo book ${book.path ?? 'in memory'})`);
  return control;
}
