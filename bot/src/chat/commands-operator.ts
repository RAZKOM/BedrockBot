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
import type { TagLike } from './levels.ts';
import { entityFeet, isPlayerEntity } from '../skills/combat/hostiles.ts';
import { buildProgressFile, loadProgress } from '../skills/build/progress.ts';
import { asBlockInfo, siteCellOf } from '../skills/build/design/site.ts';
import { blockSchema } from '../skills/build/formats/java.ts';
import { gridBox, gridOf, instantInfo, instantTargets, planInstantAsync, wrongAfter, type BuildCells, type NowCell } from '../skills/operator/instant.ts';
import type { BuildSpec } from '../skills/build/types.ts';
import { playerOver, type Box } from '../skills/mine/quarry.ts';
import {
  agoWords,
  boxWords,
  changedOf,
  checkPlan,
  clonePlan,
  COMMAND_BLOCKS,
  deleteCommand,
  farCorners,
  fillPlan,
  loadPlan,
  OperatorBook,
  operatorFile,
  OPERATOR_COMMANDS,
  OPERATOR_MAX_BLOCKS,
  parseCloneArgs,
  parseFillArgs,
  parseStructureArgs,
  parseUndoArgs,
  PREVIEW_TTL_MS,
  previewLines,
  reachCommand,
  reachOf,
  outOfReachWords,
  splitBox,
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
  type Answer,
  type Facts,
  type OperatorCommand,
  type OpPlan,
  type ParseCtx,
  type SaveAsk,
  type Site,
} from '../skills/operator/operator.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from '../tasks/process/manager.ts';
import { done, failed, partial, type JobResult } from '../tasks/process/result.ts';
import { plural } from './style.ts';

/** What operator mode needs from the game: cheats on and the bot op'd. */
export const OP_NEEDED = "operator commands need cheats on and me op'd (/op <my name> in the server console)";

/** The gate a job's work waits at between commands: false once it was stopped. */
interface Gate {
  go(): Promise<boolean>;
  /** One more command done (the watchdog's signal, the status line). */
  step(i: number, of: number): void;
}

/**
 * One operator job as a user process: `work` sends the commands, waiting at `gate.go()` before each one while the
 * process does not have control (a pause, the night, a flight), and ends when it returns its result.
 */
export class OperatorProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: OperatorCommand | 'build';
  readonly label: string;
  readonly result: Promise<JobResult>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: JobResult) => void;
  private started = false;
  private wake: ((on: boolean) => void) | undefined;
  private at = 0;
  private of = 0;
  private readonly work: (gate: Gate) => Promise<JobResult>;

  constructor(name: OperatorCommand | 'build', label: string, work: (gate: Gate) => Promise<JobResult>) {
    super();
    this.name = name;
    this.label = label;
    this.work = work;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => r);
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
    };
    void this.work(gate).then(
      (r) => {
        if (this.done) return;
        this.finish();
        this.resolve(r);
      },
      (e: unknown) => {
        if (this.done) return;
        this.finish();
        this.resolve(failed(`${this.name}: ${e instanceof Error ? e.message : String(e)}`));
      },
    );
  }

  protected halt(): void {
    // a command already sent ends by itself; the next one waits at the gate
  }

  protected override onStopped(_reason: StopReason): void {
    this.wake?.(false);
    this.wake = undefined;
    this.resolve(
      failed(`${this.name}: stopped after ${this.at} of ${this.of} commands`, {
        got: this.at,
        wanted: this.of,
      }),
    );
  }

  stallSignal(): { value: number } {
    return { value: this.at };
  }

  status(): ProcessStatus {
    return {
      line: `${this.label}: ${this.of ? `command ${Math.min(this.at + 1, this.of)} of ${this.of}` : 'starting'}${this.controlled ? '' : ' (waiting)'}`,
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

/**
 * Track B33: the most cells an instant build's box holds (the planner's grid, saved whole for !undo): the limit of one
 * operator change. The owner's 2 x 2 map art (65 792 blocks in a box 256 x 145 x 257 for its steps) is over it.
 */
export const INSTANT_BOX_MAX = OPERATOR_MAX_BLOCKS;

const controls = new WeakMap<object, OperatorControl>();

/** The operator commands' control by task (the panel's preview route, tests). */
export function operatorOf(task: object): OperatorControl | undefined {
  return controls.get(task);
}

/** What sends the commands and tells whether the bot is op'd. */
export interface OperatorPorts {
  runner: {
    /** `perMinute`: a rate of the command's own (Track B33: an instant build's, buildInstantRate) over the runner's. */
    run(cmd: string, o?: { pace?: boolean; perMinute?: number }): Promise<Answer & { ms: number }>;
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
  instantCells?: (args: readonly string[]) => InstantCells | string;
}

/** Track B33: what an instant build sets (BuildController.instantCells): its words for the lines and its cells. */
export interface InstantCells {
  what: string;
  again: string;
  instant: string;
  cells: BuildCells;
}

/** Track B33: the wait before an instant build's cells are read back. */
export const READ_BACK_MS = 1500;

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
  const facts = (): Facts => ({
    blockAt: (p) => world.blockAt(p),
    players: [...world.entities.values()].filter((e) => isPlayerEntity(e) && (e.username ?? '').toLowerCase() !== self()).map((e) => ({ name: e.username ?? 'a player', feet: entityFeet(e) })),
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
  const send = async (cmd: string, perMinute?: number): Promise<Answer> => {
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
    const r = await c.runner.run(cmd, { pace: true, ...(perMinute ? { perMinute } : {}) });
    log.debug(`operator: ${cmd}: ${r.ok ? 'ok' : 'refused'} ${r.messageId ?? r.error ?? ''} [${r.params.join(', ')}] ${r.ms} ms`);
    return r;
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
      const ok = reachOf(r);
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

  /** Run a plan: save what is there for !undo, then the parts; the result in words. */
  const execute = async (plan: OpPlan, gate: Gate): Promise<JobResult> => {
    const cmd = plan.command;
    const t0 = now();
    const notOp = await opCheck(cmd);
    if (notOp) return failed(notOp);
    const far = await reachCheck(cmd, [...plan.changes, ...plan.reads]);
    if (far) return failed(far);
    const total = plan.saves.length + plan.steps.length;
    let sent = 0;
    // 1. what is there, saved for !undo (a part at a time: one structure holds at most 64 x 384 x 64)
    let undoN: number | undefined;
    let names: string[] = [];
    let saveMs = 0;
    if (plan.saves.length) {
      undoN = book.takeNumber();
      names = undoNames(undoN, plan.saves.length);
      const ts = now();
      for (const [i, b] of plan.saves.entries()) {
        if (!(await gate.go())) return failed(`${cmd}: stopped before anything changed`);
        const r = await send(saveCommand(names[i]!, b));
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
    }
    // 2. the parts
    let changed = 0;
    let doneParts = 0;
    let why: string | undefined;
    const others = () => facts().players;
    for (const s of plan.steps) {
      if (!(await gate.go())) {
        why = 'stopped';
        break;
      }
      const pl = others().find((q) => playerOver(s.box, [q.feet]));
      if (pl) {
        why = `${pl.name} stepped into the box`;
        break;
      }
      // a fill part the world model says is already as asked is not sent (the game would refuse it: nothing to change)
      if (stepChanges(s, (p) => world.blockAt(p)) === 0) {
        doneParts++;
        gate.step(++sent, total);
        continue;
      }
      const r = await send(s.cmd, plan.build?.perMinute);
      gate.step(++sent, total);
      // (Track B33: a build's command that found its cells as planned already changed nothing: no refusal)
      if (!r.ok && !(plan.build && unchanged(r))) {
        why = `the server refused ${plan.build ? `command ${doneParts + 1} (${s.cmd.split(' ')[0]})` : `part ${doneParts + 1}`}: ${serverWords(r)}`;
        break;
      }
      changed += plan.kind === 'fill' ? changedOf(r) : 0;
      doneParts++;
    }
    const secs = ((now() - t0) / 1000).toFixed(1);
    const saved = plan.saves.length ? `; saving for !undo took ${(saveMs / 1000).toFixed(1)} s` : '';
    log.info(`operator: ${plan.label}: ${doneParts} of ${plural(plan.steps.length, 'part')}, ${plural(plan.saves.length, 'save')} in ${saveMs} ms, ${secs} s in all${why ? `; ${why}` : ''}`);
    const counts = { got: doneParts, wanted: plan.steps.length };
    if (plan.build) return await buildEnd(plan, { doneParts, why, secs, saveMs, undoN, names }, counts);
    if (plan.kind === 'undo') {
      const e = plan.undo!;
      if (!why) {
        book.dropUndo(e.n);
        deleteLater(e.parts.map((p) => p.name));
        return done(`undo: put back ${blocksWord(plan.blocks)} of ${e.label} in ${secs} s`, counts);
      }
      return doneParts ? partial(`undo: ${doneParts} of ${plural(plan.steps.length, 'part')} put back, then ${why}; !undo yes tries again`, counts) : failed(`undo: failed: ${why}`, counts);
    }
    const what = blocksWord(plan.kind === 'fill' ? changed || plan.blocks : plan.blocks);
    if (!why) return done(`${cmd}: done: ${what} in ${secs} s (${plan.steps.length} command${plan.steps.length === 1 ? '' : 's'}${saved}); !undo puts it back`, counts);
    if (doneParts === 0 && undoN !== undefined) {
      // nothing changed: the saves are not an undo
      book.dropUndo(undoN);
      deleteLater(names);
      return failed(`${cmd}: failed: ${why}; nothing was changed`, counts);
    }
    return doneParts ? partial(`${cmd}: ${doneParts} of ${plural(plan.steps.length, 'part')} done, then ${why}; !undo puts back what changed`, counts) : failed(`${cmd}: failed: ${why}`, counts);
  };

  /** Start a job as the user process; its end line is said when it ends. */
  const startJob = (name: OperatorCommand | 'build', label: string, work: (g: Gate) => Promise<JobResult>, reply: Reply): void => {
    const p = new OperatorProcess(name, label, work);
    proc = processes.add(p);
    void p.outcome.then((r) => reply(r.why ?? `${name}: ${r.state}`, 'quiet'));
  };
  const busyLine = (cmd: string): string | undefined => {
    const b = live();
    return b ? `${cmd}: cannot run it now: ${b.status().line}: wait for it to end, or !stop it` : undefined;
  };

  /** The preview of a plan (or, with `yes`, the plan run after its checks). */
  const offer = (plan: OpPlan, yes: boolean, sender: Sender, reply: Reply): void => {
    const cmd = plan.command;
    const key = keyOf(sender, cmd);
    pending.delete(key);
    const busy = busyLine(cmd);
    if (busy) return reply(busy);
    const c = checkPlan(plan, facts());
    if (c.refusal) return reply(c.refusal);
    const l = previewLines(plan, c, plan.undo ? agoWords(now() - plan.undo.at) : undefined);
    if (yes) {
      reply(l.summary);
      if (l.careful) reply(l.careful);
      return startJob(cmd, plan.label, (g) => execute(plan, g), reply); // the run asks the reach itself
    }
    // the reach before a `yes` is offered (the run's own check: one /testforblock per far corner, about 44 ms each, none
    // for a box near the bot): the Realm 2026-12-01 offered `!fill yes` for a box the server then refused
    const show = (): void => {
      reply(l.summary);
      if (l.careful) reply(l.careful);
      pending.set(key, { plan, at: now() });
      reply(l.hint);
    };
    const boxes = [...plan.changes, ...plan.reads];
    const self = facts().self;
    if (!self || farCorners(boxes, self).length === 0) return show(); // within the reach every server has: at once, nothing asked
    void reachCheck(cmd, boxes).then((far) => (far ? reply(far) : show()), show); // no answer: the run asks again
  };

  const confirm = (cmd: OperatorCommand | 'build', answer: 'yes' | 'no', sender: Sender, reply: Reply): void => {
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
    startJob(cmd, fresh.plan.label, (g) => execute(fresh.plan, g), reply);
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

  // ---- Track B33: instant builds ------------------------------------------------------------------------------------

  let planning: string | undefined;
  const nowCell = (p: { x: number; y: number; z: number }): NowCell | undefined => {
    const b = world.blockAt(p);
    if (!b || b.name === 'unknown') return undefined;
    const c = siteCellOf(asBlockInfo(b));
    return c ? { block: b, free: c.free, liquid: !!c.liquid, built: c.built } : undefined;
  };
  /** The build's grid and plan as an OpPlan (planned a slice at a time: the bot keeps its ticks), or why not. */
  const planBuild = async (c: InstantCells): Promise<OpPlan | string> => {
    const no = (why: string): string => `build: cannot run it: ${why}`;
    const t = instantTargets(c.cells, nowCell, blockSchema());
    if (t.unloaded) return no(notLoadedWords(t.unloaded, facts().self));
    if (t.input.targets.length === 0) return no(`${c.what} sets no block`);
    const g = gridOf(t.input, INSTANT_BOX_MAX);
    if ('error' in g) {
      if (g.error === 'unloaded' && g.at) return no(notLoadedWords(g.at, facts().self));
      if (g.error === 'too_big') return no(`its box is more than one go takes (${INSTANT_BOX_MAX} blocks): ${c.again} places it by hand`);
      return no(`${c.what} sets no block`);
    }
    const r = await planInstantAsync(g);
    const perMinute = d.settings.get('buildInstantRate');
    const { info, steps } = instantInfo(g, r, t, { what: c.what, again: c.again, instant: c.instant, perMinute });
    const box = gridBox(g);
    log.info(`operator: build ${c.what}: ${plural(r.cells, 'cell')} to set in ${box.max.x - box.min.x + 1} x ${box.max.y - box.min.y + 1} x ${box.max.z - box.min.z + 1}: ${plural(r.ops.length, 'command')} (${plural(r.clones, 'clone')}; naive ${r.naive}; ${r.strategy}: ${Object.entries(r.tried).map(([k, v]) => `${k} ${v}`).join(', ')}) planned in ${r.ms} ms`);
    return { kind: 'build', command: 'build', label: `build ${c.what} instantly`, changes: [box], reads: [], steps, saves: splitBox(box, false), blocks: r.cells, build: info };
  };
  const buildAsk = (ask: InstantAsk, sender: Sender, reply: Reply): void => {
    if ('confirm' in ask) return confirm('build', ask.confirm, sender, reply);
    pending.delete(keyOf(sender, 'build'));
    const busy = busyLine('build');
    if (busy) return reply(busy);
    if (planning) return reply(`build: cannot run it now: I am planning ${planning}: ask again in a moment`);
    const bc = o.instantCells ? undefined : buildControllerOf(d.task);
    if (!bc && !o.instantCells) return reply('build: cannot run it: the builder is not ready yet: try again in a moment');
    const c = o.instantCells ? o.instantCells(ask.args) : bc!.instantCells(ask.args);
    if (typeof c === 'string') return reply(`build: ${c}`);
    planning = c.what;
    void planBuild(c).then(
      (p) => {
        planning = undefined;
        if (typeof p === 'string') return reply(p);
        offer(p, ask.yes, sender, reply);
      },
      (e: unknown) => {
        planning = undefined;
        reply(`build: cannot run it: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  /** An instant build's end line: what was sent, the time, the cells read back (the wrong ones named, with what fixes them). */
  const buildEnd = async (plan: OpPlan, x: { doneParts: number; why: string | undefined; secs: string; saveMs: number; undoN: number | undefined; names: string[] }, counts: { got: number; wanted: number }): Promise<JobResult> => {
    const b = plan.build!;
    const head = `build: ${b.what}`;
    if (x.why && x.doneParts === 0) {
      if (x.undoN !== undefined) {
        book.dropUndo(x.undoN);
        deleteLater(x.names);
      }
      return failed(`${head}: failed: ${x.why}; nothing was changed`, counts);
    }
    await new Promise((r) => setTimeout(r, o.readBackMs ?? READ_BACK_MS));
    const wrong = wrongAfter(b.check, (p) => world.blockAt(p));
    // (the first one named, the rest counted: the line stays within a chat line; the log names 12)
    const where = wrong.length ? `${wrong[0]!.pos.x} ${wrong[0]!.pos.y} ${wrong[0]!.pos.z} ${wrong[0]!.want} holds ${wrong[0]!.have}${wrong.length > 1 ? `, +${wrong.length - 1} more` : ''}` : '';
    log.info(`operator: ${plan.label}: read back ${plural(b.check.length, 'cell')}, ${wrong.length} not as planned${wrong.length ? `: ${wrong.slice(0, 12).map((w) => `${w.pos.x} ${w.pos.y} ${w.pos.z} ${w.want} holds ${w.have}`).join(', ')}` : ''}`);
    if (x.why) return partial(`${head}: ${x.doneParts} of ${plural(plan.steps.length, 'command')} sent, then ${x.why}; !undo puts back what changed${wrong.length ? ` (${plural(wrong.length, 'cell')} not as planned)` : ''}`, counts);
    const saved = plan.saves.length ? `; saving for !undo took ${(x.saveMs / 1000).toFixed(1)} s` : '';
    const sent = `${plural(b.cells, 'block')} in ${plural(plan.steps.length, 'command')}, ${x.secs} s${saved}`;
    if (!wrong.length) return done(`${head}: done: ${sent}; read back: every cell as planned; !undo puts it back`, counts);
    // (a job's why is cut at 200 characters: what fixes it first, the cells last)
    return partial(`${head}: built, but ${wrong.length} of ${plural(b.check.length, 'cell')} ${b.check.length === 1 ? 'is' : 'are'} not as planned: ${b.again} [instant] sets them again, !undo puts it all back (${where})`, counts);
  };

  const control: OperatorControl = {
    book,
    running: live,
    build: buildAsk,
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
