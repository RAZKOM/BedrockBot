// `!design`: Claude designs a structure for a site from the owner's words; the builder builds it (docs/build.md
// "Design", docs/dev/design.md, decision 0170 and its addendum: versions).
//
//   !design <words>                       a design for where the owner stands, its front facing them
//   !design at <waypoint|x y z> <words>   ... round a waypoint or a cell (from Discord or the panel: no one stands there)
//   !design change <name> <words>         the next version of a design: the current one changed as the words say
//   !design from <preset> [at <place>] [<words>]   a design of its own started from a preset (the preset stays as it is)
//   !design bridge <x y z|waypoint|here> to <x y z|waypoint|here> [using <segment>] [<words>]
//                                         a bridge between two points from copies of a span segment (decision 0170
//                                         addendum 2): drawn by the bot with no call; words beyond its supports (`no
//                                         supports`, `arches`, `cobblestone pillars`) go to one call
//   !design bill <name>                   what the current version still takes: the missing kinds first, with how the
//                                         bot gets them, then how many are at home or carried (Track DG6; the table is
//                                         the panel's)
//   !design swap <name> <block> with <block> [only structure|site]
//   !design swap <name> stored            a new version with every cell of a kind replaced (states kept where the new
//                                         kind has them; a material's full block takes its stairs, slabs and walls
//                                         along), or every missing kind for the closest stored kind of its shape that
//                                         holds the count: no call, checked like any design (decision 0170 addendum 4)
//   !design versions <name>               a design's versions and what was asked for each
//   !design use <name> v<n>               makes a version the current one (`!build design <name>` builds it)
//   !design list                          the saved designs
//   !design forget <name>                 removes one (every version)
//   !design presets                       the preset builds that ship with the bot (!build preset <name> builds one)
//   !design cost                          this month's spend against design.monthlyUsd
//   !design status                        Track DG7: the call running (what was asked, the model, the round, the time,
//                                         the answer's tokens so far), or how the last one ended
//   !design cancel                        Track DG7: the call running cut (what it spent is still paid, and said)
//   !design turn <name> 90|180|270        Track DG7: the next version turned clockwise about its footprint's middle,
//                                         no call (a change whose words ask only for a turn is done so too)
//
// The owner's alone (chat/roles.ts: each design is a paid call); `list`, `cost`, `presets` and `versions` a member's to
// read. One design at a time; the call runs beside whatever the bot does (no process: the body is not held), so
// `!design` answers `designing ...` at once and the design later. A design is two parts (decision 0170): the structure
// (a preset, or a new one) and the site work that fits it into the terrain. Nothing is built: the reply names
// `!build design <name>`, which digs what both parts dig, builds the site work, then the structure.
//
// The answer text is data: it is parsed and checked (skills/build/design/check.ts), and only the checked structure is
// ever saved and built. The site is read once and kept with the design (site.ts SiteSnapshot): a change is drawn and
// checked against the same site, wherever the bot is then and whether or not the design was built since.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { Logger } from '../log.ts';
import { loadApiKey, keyPlace, type KeyState } from '../nl/anthropic.ts';
import { NL_CONFIG_DIR_KEY } from '../nl/provider.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import type { Sender } from './chat.ts';
import type { TagLike } from '../core/levels.ts';
import { cutWords, plural } from '../core/style.ts';
import { currentScope } from '../core/scope.ts';
import { DESIGN_WORDS_MAX } from '../health/panel/shared.ts';
import { askerFacts, waypointStoreOf } from './commands-nav.ts';
import { buildControllerOf } from './commands-build.ts';
import { buildDirs, designDir, STRUCTURE_EXTENSIONS } from '../skills/build/formats/index.ts';
import { blockSchema, type BlockSchema } from '../skills/build/formats/java.ts';
import { viewCardinal, type Cardinal } from '../skills/build/states.ts';
import type { Bill } from '../skills/build/bill.ts';
import { blockId, type BuildBlock, type Cell } from '../skills/build/types.ts';
import { LINE_BYTES, REPLY_LINES, bytes, cutBytes, wrapAll } from '../skills/build/reply.ts';
import { callDesign, modelShort, usdText, type CallPhase, type DesignCall, type DesignRequest } from '../skills/build/design/api.ts';
import { frontOf, parseTurn, turnAnswer, turnAsked, turnBetween, turnCardinal, turnXZ, type TurnDeg } from '../skills/build/design/turn.ts'; // Track DG7
import { columnDepths, floorColumns, groundUnder, refitSite, seatDepth, sliceCells, sunkText } from '../skills/build/design/move.ts'; // Track BD2, RF56
import type { LegendValue } from '../skills/build/design/presets.ts';
import { durationText } from '../events/registry.ts';
import { DESIGN_FETCH_KEY, DESIGN_VALUE_KEY, resolveDesignConfig, type DesignConfig, type DesignJob } from '../skills/build/design/config.ts';
import { billShort, carriedShort, checkDesign, type CheckResult } from '../skills/build/design/check.ts';
import { runDesigner, type DesignOutcome } from '../skills/build/design/designer.ts';
import { DESIGN_KINDS, bridgeText, changeText, designSystem, fromPresetText, materialsText, requestText } from '../skills/build/design/prompt.ts';
import { presetStructure, shippedPresets, type Preset } from '../skills/build/design/presets.ts';
import { FULL_TEXT_SIDE, SITE_MAX_SIDE, SITE_MAX_TALL, readSite, rowsOf, siteCellOf, siteFromSnapshot, sitePlanFor, siteText, snapshotSite, unloadedPart, type SitePlan, type SiteReader, type SiteSlice, type SiteSnapshot } from '../skills/build/design/site.ts';
import { addSpend, cellBoxes, forgetDesign, freeName, listDesigns, loadDesign, monthByModel, monthSpend, spendFile } from '../skills/build/design/store.ts';
import { placeAnswer, siteGroups, type BridgeMeta, type DesignAnswer, type DesignFile, type DesignLimits, type PlacedDesign } from '../skills/build/design/answer.ts';
import { BRIDGE_LIMITS, bridgeAnswer, feetAt, planBridge, presetSegment, segmentOf, supportsOf, walkErrors, type Segment } from '../skills/build/design/bridge.ts';
import { answerOf, askOf, designDiff, diffText, keepFirst, listVersions, loadSite, nextRev, revOf, saveSite, saveVersion, useVersion, withoutDesign } from '../skills/build/design/versions.ts';
import { billWords, countedName, countName, designBillOf, materialsFact, num, plainName, type DesignBill } from '../skills/build/design/bom.ts'; // Track DG6
import { blockNamed, storedOffers, swapAnswer, swapPlan, swapSite, type SwapPart } from '../skills/build/design/swap.ts';
import { designPlaces, designSite } from '../skills/build/design/answer.ts';
import { designNeedAll, type DesignNeed } from '../skills/build/design/need.ts'; // Track PV1
import type { BlockReader } from '../skills/build/sim.ts';
import { DESIGN_LIMITS } from '../skills/build/design/answer.ts';

export const DESIGN_HELP = '<words> | at <waypoint|x y z> <words> | change <name> <words> | turn <name> 90|180|270 | from <preset> [at <place>] [<words>] | bridge <x y z|waypoint|here> to <x y z|waypoint|here> [using <segment>] [<words>] | bill <name> | swap <name> <block> with <block> [only structure|site] | swap <name> stored | versions <name> | use <name> v<n> | list | forget <name> | presets | cost | status | cancel (Claude designs a build for where you stand; !build design <name> builds it)';

/**
 * Track BD2: a line of the game's chat at most (characters): a longer one is cut by the game, so a `!design` line that
 * long from the game is not read as the words (the panel and POST /api/cmd take DESIGN_WORDS_MAX of words).
 */
export const CHAT_LINE_MAX = 256;

/** Track BD2: how many of a `!design` line's arguments come before its words (none: a form with no words). */
export function wordsStart(args: readonly string[]): number | undefined {
  const a = (args[0] ?? '').toLowerCase();
  const num = (s: string | undefined): boolean => s !== undefined && /^~?-?\d+(\.\d+)?$/.test(s);
  /** A place at i (`x y z` or one word: a waypoint, `here`): how many arguments it takes. */
  const place = (i: number): number => (num(args[i]) && num(args[i + 1]) && num(args[i + 2]) ? 3 : 1);
  if (['list', 'forget', 'cost', 'status', 'cancel', 'turn', 'presets', 'versions', 'bill', 'swap', 'use'].includes(a)) return undefined;
  if (a === 'change') return 2;
  if (a === 'at') return 1 + place(1);
  if (a === 'from') return (args[2] ?? '').toLowerCase() === 'at' ? 3 + place(3) : 2;
  if (a === 'bridge') {
    let i = 1 + place(1);
    if ((args[i] ?? '').toLowerCase() === 'to') i += 1 + place(i + 1);
    if ((args[i] ?? '').toLowerCase() === 'using') i += 2;
    return i;
  }
  return 0;
}

/**
 * Track BD2: a `!design` whose words are too long, said with how much fits, or undefined. From the game's chat (`via`
 * `chat`) the whole line must be under CHAT_LINE_MAX (a line that long was cut by the game: its words are not all
 * there); from anywhere else the words are at most DESIGN_WORDS_MAX.
 */
export function wordsTooLong(args: readonly string[], via: string | undefined): string | undefined {
  const at = wordsStart(args);
  if (at === undefined) return undefined;
  const head = `!design ${args.slice(0, at).join(' ')}${at ? ' ' : ''}`;
  const words = args.slice(at).join(' ');
  const line = head + words;
  if (via === 'chat' && line.length >= CHAT_LINE_MAX) {
    return `design: a game chat line holds ${CHAT_LINE_MAX} characters, and the game cuts a longer one: ${plural(Math.max(0, CHAT_LINE_MAX - 1 - head.length), 'character')} of words fit after "${head.trim()}" (these are ${plural(words.length, 'character')}); the panel takes ${DESIGN_WORDS_MAX}`;
  }
  if (words.length > DESIGN_WORDS_MAX) return `design: the words are ${plural(words.length, 'character')}: at most ${DESIGN_WORDS_MAX}`;
  return undefined;
}

/** decision 0170 addendum 5: a large site with more of it not loaded than this is refused, with where to go. */
const UNLOADED_MAX = 0.2;

/** "only what you carry", "using only the block types in your inventory": the carried counts are the limit. */
export const CARRIED_ONLY_RE = /\b(only|just)\b[^.]*\b(inventory|carry|carrying|carried|on you|you have|you've got)\b/i;
/**
 * Blocks a minute a design's build is told at (`about 12 min to build`): the builder's measured runs in docs/build.md
 * place 40 to 150, the walks and the scaffold included; what it must get first comes on top.
 */
export const DESIGN_BLOCKS_PER_MIN = 60;
/** The reply's level: the end line of a job (core/levels.ts). */
const RESULT: TagLike = 'quiet';

export interface DesignHost {
  config: DesignConfig;
  /** The designs folder (formats/index.ts designDir); none: `!design` needs the config folder. */
  dir: string | undefined;
  key(): KeyState;
  fetch?: typeof fetch | undefined;
  log: Logger;
  world(): SiteReader | undefined;
  /** The owner's feet and yaw when they stand near the bot (commands-nav.ts askerFacts). */
  asker(sender: Sender): { pos: { x: number; y: number; z: number }; yaw: number } | undefined;
  waypoint(name: string): Cell | undefined;
  dimension(): number | undefined;
  /** What the builder reads (BuildController); none: no builder in this task. */
  stock(): { carried: Map<string, number>; home: Map<string, number> } | undefined;
  canGet(items: readonly string[]): string[];
  bill(materials: Record<string, number>): Bill | undefined;
  /** Track DG6: a design's bill as the builder counts it now (BuildController.designBillOf); none: no builder. */
  designBill?(d: DesignFile): DesignBill | undefined;
  /** Track PV1: the world the builder's design need reads (need.ts designNeedNow); none: no builder. */
  designWorld?(): BlockReader | undefined;
  /** Track PV1: the builder's bill of a design's need counted elsewhere (the panel's worker); none: no builder. */
  designBillOfNeed?(n: DesignNeed): DesignBill | undefined;
  /** A structure file of this name is in a build folder (a design's name never shadows one). */
  taken(name: string): boolean;
  /** The presets a design may start from (presets.ts shippedPresets). */
  presets(): ReadonlyMap<string, Preset>;
  /** decision 0170 addendum 2: where the bot stands (`here` in `!design bridge`). */
  self?(): { x: number; y: number; z: number } | undefined;
  now(): number;
  schema?: BlockSchema | undefined;
}

/** What a design call in flight is (the panel's progress line). */
export interface DesignBusy {
  /** (`swap` and `turn` make no call: only a last line has them) */
  kind: 'new' | 'change' | 'from' | 'bridge' | 'swap' | 'turn';
  /** The design changed (`change`) or the preset started from (`from`). */
  name?: string;
  words: string;
  t0: number;
  /** The call's round (0 the first; 1 and 2 the repair rounds). */
  round: number;
  /** Track DG7: the model the round asked (none before the first call goes out). */
  model?: string;
  /** Track DG7: what the round's call is doing, and about how many tokens of its answer have come (thinking streams none). */
  phase: CallPhase;
  tokens: number;
}

/** How the last design call ended (the panel's line under the list). */
export interface DesignLast {
  at: number;
  ok: boolean;
  kind: DesignBusy['kind'];
  /** The design it made or changed. */
  name?: string;
  rev?: number;
  /** The reply's first lines, joined. */
  line: string;
  usd: number;
}

/** One call to make: the site, the prompt, and how the answer is saved. */
interface Job {
  kind: DesignBusy['kind'];
  words: string;
  /** The preset started from (`from`) or the design changed (`change`). */
  name?: string;
  slice: SiteSlice;
  snap: SiteSnapshot | undefined;
  /** The kept site's file when the design has one already (a change). */
  sliceRef?: string;
  feet: Cell;
  materials: string;
  request: string;
  carried: Map<string, number>;
  carriedOnly: boolean;
  /** A change: the version it starts from. */
  base?: DesignFile;
  /** A turn (Track DG7): the degrees clockwise; the owner's facing kept with it turns too (the panel's front). */
  turned?: TurnDeg;
  /** `from`: the preset the copy starts from. */
  basedOn?: string;
  /** decision 0170 addendum 2: a bridge's answer may be longer than a site's, and its deck must walk end to end. */
  limits?: DesignLimits;
  walk?: { from: Cell; to: Cell; turn?: Cell };
  bridge?: BridgeMeta & { steps: number; pillars: number; rise: number; notes: string[] };
  /** A bridge drawn with no call: its outcome is ready. */
  plain?: DesignOutcome;
  /** Track DG6: a swap: what it swapped (the reply's first line); Track DG7: a turn's, how it turned. */
  swapped?: string;
  /** Track BD2: a design moved (`!build design <name> at <place>`): where from (the file) and the reply's first line. */
  movedFrom?: NonNullable<DesignFile['movedFrom']>;
  moved?: string;
}

const tasks = new WeakMap<object, DesignCommand>();

/** The `!design` of a running task (the panel's Designs screen reads it). */
export function designCommandOf(task: object): DesignCommand | undefined {
  return tasks.get(task);
}

/** `!design`'s state: the design in flight, the last one's end, the changes the panel hears about. */
export class DesignCommand {
  private busy: DesignBusy | undefined;
  /** Track DG7: the owner's cancel of the call running. */
  private abort: AbortController | undefined;
  private ended: DesignLast | undefined;
  private revision = 0;
  private readonly listeners: (() => void)[] = [];
  private readonly h: DesignHost;

  constructor(h: DesignHost) {
    this.h = h;
  }

  /** The design in flight (tests). */
  get running(): boolean {
    return this.busy !== undefined;
  }

  /** The design call in flight, if any. */
  busyNow(): DesignBusy | undefined {
    return this.busy ? { ...this.busy } : undefined;
  }

  /** How the last call ended. */
  lastNow(): DesignLast | undefined {
    return this.ended ? { ...this.ended } : undefined;
  }

  /** Grows on every change of the designs, the call in flight or its round (the panel's topic compares it). */
  get rev(): number {
    return this.revision;
  }

  /** Hear every change (the panel's `designs` topic); returns the unsubscribe. */
  onChange(fn: () => void): () => void {
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  private changed(): void {
    this.revision++;
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch (e) {
        this.h.log.warn(`design: a listener threw: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  /** The designs folder (none: no config folder). */
  get dir(): string | undefined {
    return this.h.dir;
  }

  presets(): ReadonlyMap<string, Preset> {
    return this.h.presets();
  }

  /** This month's spend and the budget; none without the config folder. */
  spend(): { usd: number; calls: number; budget: number } | undefined {
    const f = this.file();
    if (!f) return undefined;
    return { ...monthSpend(f, this.h.now()), budget: this.h.config.monthlyUsd };
  }

  /** The bill of a need now (what the bot has, brings, makes); none without a builder. */
  billOf(need: ReadonlyMap<string, number>): { line: string; bill: Bill | undefined } {
    const b = this.h.bill(Object.fromEntries(need));
    return { line: billSummary(need, b), bill: b };
  }

  /**
   * Track DG6: a design's bill now, the builder's own (BuildController.designBillOf); without a builder (a test, a
   * task with none), what the stock covers of its saved need.
   */
  designBill(d: DesignFile): DesignBill {
    const b = this.h.designBill?.(d);
    if (b) return b;
    return this.billOfNeed(designNeedAll(d));
  }

  /** Track PV1: the world the builder's design need reads; none: no builder (the bill is then designNeedAll's). */
  designWorld(): BlockReader | undefined {
    return this.h.designWorld?.();
  }

  /** Track PV1: the bill of a design's need counted elsewhere (the panel's worker): designBill's after its need. */
  billOfNeed(n: DesignNeed): DesignBill {
    const b = this.h.designBillOfNeed?.(n);
    if (b) return b;
    return designBillOf(n.need, this.h.bill(Object.fromEntries(n.need)) ?? stockBill(n.need, this.h.stock(), (items) => this.h.canGet(items)), n.blocksOf);
  }

  /** Track DG6: what the bot carries and has at home together, by item (the screen's offers, `swap stored`). */
  stockAll(): Map<string, number> {
    const st = this.h.stock();
    const out = new Map<string, number>();
    for (const m of [st?.carried, st?.home]) for (const [k, n] of m ?? []) if (n > 0) out.set(blockId(k), (out.get(blockId(k)) ?? 0) + n);
    return out;
  }

  /** Track DG6: a number that changes when the stock does (the panel's bill refreshes on it). */
  stockKey(): number {
    let h = 2166136261;
    for (const [k, n] of [...this.stockAll()].sort((a, b) => a[0].localeCompare(b[0]))) {
      for (const ch of `${k}=${n};`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    }
    return h >>> 0;
  }

  /** The palette the checks and swaps read. */
  schema(): BlockSchema | undefined {
    return this.h.schema ?? blockSchema();
  }

  run(c: { sender: Sender; args: readonly string[]; reply: (m: string, tag?: TagLike) => void }): Promise<void> | void {
    const a = (c.args[0] ?? '').toLowerCase();
    if (c.args.length === 0) return c.reply(`usage: !design ${DESIGN_HELP}`);
    const long = wordsTooLong(c.args, currentScope()?.via);
    if (long) return c.reply(long);
    if (a === 'list' && c.args.length === 1) return this.list(c.reply);
    if (a === 'forget' && c.args.length === 2) return this.forget((c.args[1] ?? '').toLowerCase(), c.reply);
    if (a === 'cost' && c.args.length === 1) return c.reply(this.costLine());
    if (a === 'status' && c.args.length === 1) return c.reply(this.statusLine()); // Track DG7
    if (a === 'cancel' && c.args.length === 1) return c.reply(this.cancel());
    if (a === 'turn' && c.args.length === 3) {
      const deg = parseTurn(c.args[2] ?? '');
      if (!deg) return c.reply(`usage: !design turn ${USAGE.turn}`);
      return this.turn(c, (c.args[1] ?? '').toLowerCase(), { deg });
    }
    if (a === 'presets' && c.args.length === 1) {
      for (const l of fit([presetsLine(this.h.presets())])) c.reply(l);
      return;
    }
    if (a === 'versions' && c.args.length === 2) return this.versions((c.args[1] ?? '').toLowerCase(), c.reply);
    if (a === 'bill' && c.args.length === 2) return this.billReply((c.args[1] ?? '').toLowerCase(), c.reply);
    if (a === 'swap' && c.args.length >= 3) return this.swap(c, (c.args[1] ?? '').toLowerCase(), c.args.slice(2));
    if (a === 'use' && c.args.length === 3) return this.use((c.args[1] ?? '').toLowerCase(), c.args[2] ?? '', c.reply);
    if (a === 'change' && c.args.length >= 3) return this.change(c, (c.args[1] ?? '').toLowerCase(), c.args.slice(2).join(' ').trim());
    if (a === 'from' && c.args.length >= 2) return this.fromPreset(c, (c.args[1] ?? '').toLowerCase(), c.args.slice(2));
    if (a === 'bridge' && c.args.length >= 4) return this.bridge(c, c.args.slice(1));
    if (['change', 'versions', 'use', 'from', 'bridge', 'bill', 'swap', 'turn'].includes(a)) return c.reply(`usage: !design ${a} ${USAGE[a]}`);
    return this.design(c);
  }

  private file(): string | undefined {
    return this.h.dir ? spendFile(this.h.dir) : undefined;
  }

  costLine(): string {
    const f = this.file();
    if (!f) return 'design: needs the config folder (not with --no-config)';
    const m = monthSpend(f, this.h.now());
    const parts = monthByModel(f, this.h.now());
    // (a month whose calls were all counted before models were: no split to show)
    const by = parts.some((x) => x.model !== 'unknown') ? parts.map((x) => `${x.model === 'unknown' ? 'unnamed' : modelShort(x.model)} ${usdText(x.usd)} in ${x.calls}`) : [];
    return `designs this month: ${usdText(m.usd)} in ${m.calls} call${m.calls === 1 ? '' : 's'} of the ${usdText(this.h.config.monthlyUsd)} budget (design.monthlyUsd)${by.length ? `; by model: ${by.join(', ')}` : ''}`;
  }

  private list(reply: (m: string) => void): void {
    if (!this.h.dir) return reply('design: needs the config folder (not with --no-config)');
    const all = listDesigns(this.h.dir);
    if (all.length === 0) return reply('no designs yet (!design <words>)');
    const items = all.map((d) => `${d.name}${revOf(d) > 1 ? ` v${revOf(d)}` : ''} (${d.preset ? `${d.preset}${d.repeat ? ` x${d.repeat}` : ''}, ` : ''}${d.size.join('x')}, ${d.blocks + d.siteBlocks} blocks${d.digs.length ? `, ${d.digs.length} dug` : ''})`);
    for (const l of fit([`designs (${all.length}, newest first; !build design <name> builds one): ${items.join(', ')}`])) reply(l);
  }

  private forget(name: string, reply: (m: string) => void): void {
    if (!this.h.dir) return reply('design: needs the config folder (not with --no-config)');
    const gone = forgetDesign(this.h.dir, name);
    reply(gone ? `design ${name} forgotten` : `no design ${name} (!design list)`);
    if (gone) this.changed();
  }

  /** `!design versions <name>`: every version, what was asked for it and what it cost. */
  private versions(name: string, reply: (m: string) => void): void {
    if (!this.h.dir) return reply('design: needs the config folder (not with --no-config)');
    const vs = listVersions(this.h.dir, name);
    if (!vs.length) return reply(`no design ${name} (!design list)`);
    const items = vs.map((v) => `v${v.rev}${v.current ? ' current' : ''} "${short(v.ask, 60)}" (${v.blocks + v.siteBlocks} blocks, ${usdText(v.usd)})`);
    for (const l of fit([`${name}: ${items.join(', ')}; !design use ${name} v<n> makes one current, !design change ${name} <words> makes the next`])) reply(l);
  }

  /** `!design use <name> v<n>`: an earlier (or later) version becomes the current one. */
  private use(name: string, which: string, reply: (m: string) => void): void {
    if (!this.h.dir) return reply('design: needs the config folder (not with --no-config)');
    const m = /^v?(\d{1,4})$/i.exec(which.trim());
    if (!m) return reply(`usage: !design use ${USAGE.use}`);
    const rev = Number(m[1]);
    const cur = loadDesign(this.h.dir, name);
    if (!cur) return reply(`no design ${name} (!design list)`);
    if (revOf(cur) === rev) return reply(`design ${name}: v${rev} is the current version already`);
    if (this.busy?.kind === 'change' && this.busy.name === name) return reply(`design ${name}: a change is being designed (wait for it, then !design use)`);
    const d = useVersion(this.h.dir, name, rev);
    if (!d) return reply(`design ${name} has no v${rev} (!design versions ${name})`);
    this.changed();
    reply(`design ${name}: v${rev} is the current version now ("${short(askOf(d), 60)}", ${d.blocks + d.siteBlocks} blocks); !build design ${name} builds it`);
  }

  /** Why a call cannot be made now (the folder, the key, the month's budget, one at a time). */
  private refuse(): string | undefined {
    if (this.busy) return `design: one at a time: ${this.busyWhat(this.busy)} for ${durationText((this.h.now() - this.busy.t0) / 1000)} (!design status; !design cancel stops it)`;
    if (!this.h.dir || !this.file()) return 'design: needs the config folder (not with --no-config)';
    const key = this.h.key();
    if (key.state !== 'set') return key.state === 'unset' ? 'design: no Claude API key: put it in ANTHROPIC_API_KEY or anthropic-api.key in the config folder (docs/natural-language.md "Setup with the Claude API")' : `design: the Claude API key is refused (${keyPlace(key.source)}: ${key.why})`;
    const month = monthSpend(this.file()!, this.h.now());
    if (month.usd >= this.h.config.monthlyUsd) return `design: this month's designs cost ${usdText(month.usd)} of the ${usdText(this.h.config.monthlyUsd)} budget (design.monthlyUsd): no more this month`;
    return undefined;
  }

  /** Where: `at <waypoint|x y z>` (centred there) or the asker's feet (ahead of them); the args after the place. */
  private place(sender: Sender, args: readonly string[]): { feet: Cell; facing: Cardinal; centred: boolean; rest: string[] } | string {
    let rest = [...args];
    let facing: Cardinal = 'south';
    const asker = this.h.asker(sender);
    if (asker) facing = viewCardinal(asker.yaw);
    if ((rest[0] ?? '').toLowerCase() === 'at') {
      const xyz = rest.slice(1, 4).map(Number);
      if (rest.length >= 4 && xyz.every((v) => Number.isFinite(v))) {
        const feet = { x: Math.floor(xyz[0]!), y: Math.floor(xyz[1]!), z: Math.floor(xyz[2]!) };
        return { feet, facing, centred: true, rest: rest.slice(4) };
      }
      const w = this.h.waypoint(rest[1] ?? '');
      if (!w) return `usage: !design at <waypoint|x y z> <words>${rest[1] ? ` (no waypoint ${rest[1]})` : ''}`;
      rest = rest.slice(2);
      return { feet: { x: Math.floor(w.x), y: Math.floor(w.y), z: Math.floor(w.z) }, facing, centred: true, rest };
    }
    if (asker) return { feet: { x: Math.floor(asker.pos.x), y: Math.floor(asker.pos.y), z: Math.floor(asker.pos.z) }, facing, centred: false, rest };
    return 'where? stand near me in the game, or say !design at <waypoint|x y z> <words>';
  }

  /** The materials block and what it was made of (`words` decide "only what you carry"). */
  private materials(words: string): { text: string; carried: Map<string, number>; carriedOnly: boolean } | string {
    const stock = this.h.stock();
    if (!stock) return 'design: needs a task with a world and the builder';
    const schema = this.h.schema ?? blockSchema();
    const isBlock = (k: string): boolean => !schema || schema.has(blockId(k));
    const carriedOnly = CARRIED_ONLY_RE.test(words);
    const blocks = (m: Map<string, number>) => new Map([...m].filter(([k, n]) => n > 0 && isBlock(k) && !k.endsWith('shulker_box')));
    const carried = blocks(stock.carried);
    const home = blocks(stock.home);
    const canGet = carriedOnly ? [] : this.h.canGet(DESIGN_KINDS.filter((k) => isBlock(k) && !carried.has(k) && !home.has(k)));
    return { text: materialsText({ carried, home, canGet, carriedOnly }), carried, carriedOnly };
  }

  /** Read the site and keep it (the checks read the kept copy: what is saved is what was checked). */
  private site(feet: Cell, facing: Cardinal, plan: SitePlan, centred: boolean, reader?: SiteReader): { slice: SiteSlice; snap: SiteSnapshot } | string {
    const world = reader ?? this.h.world();
    if (!world || !this.h.stock()) return 'design: needs a task with a world and the builder';
    const read = readSite(world, feet, facing, plan, { centred });
    if (read.unknown === read.side * read.side) return 'design: the site is not loaded (I must be near it)';
    // decision 0170 addendum 5: a large site mostly loaded or not at all (the part to go to first)
    const far = read.side > FULL_TEXT_SIDE ? unloadedPart(read) : undefined;
    if (far && far.share > UNLOADED_MAX) return `design: ${Math.round(far.share * 100)}% of the ${read.side} x ${read.side} site is not loaded, round ${read.origin.x + far.middle.x} ${read.origin.z + far.middle.z}: bring me nearer (!goto) or ask for something smaller`;
    const snap = snapshotSite(read);
    return { slice: siteFromSnapshot(snap), snap };
  }

  /** `!design [at <place>] <words>`: the site read, the call made, the answer checked and saved. */
  private design(c: { sender: Sender; args: readonly string[]; reply: (m: string, tag?: TagLike) => void }): Promise<void> | void {
    const no = this.refuse();
    if (no) return c.reply(no);
    const where = this.place(c.sender, c.args);
    if (typeof where === 'string') return c.reply(`design: ${where}`);
    const words = where.rest.join(' ').trim();
    if (!words) return c.reply(`usage: !design ${DESIGN_HELP}`);
    const mats = this.materials(words);
    if (typeof mats === 'string') return c.reply(mats);
    const site = this.site(where.feet, where.facing, sitePlanFor(words), where.centred);
    if (typeof site === 'string') return c.reply(site);
    c.reply(`designing "${short(words)}" (about a minute or more; the design comes in a later line)`);
    return this.start({ kind: 'new', words, slice: site.slice, snap: site.snap, feet: where.feet, materials: mats.text, request: requestText(siteText(site.slice), words), carried: mats.carried, carriedOnly: mats.carriedOnly }, c.reply);
  }

  /** `!design change <name> <words>`: the next version, drawn from the current one at its kept site. */
  private change(c: { sender: Sender; reply: (m: string, tag?: TagLike) => void }, name: string, words: string): Promise<void> | void {
    // Track DG7: words that ask only for a turn are a turn: no call
    const turn = this.h.dir && loadDesign(this.h.dir, name) ? turnAsked(words) : undefined;
    if (turn) return this.turn(c, name, turn, words);
    const no = this.refuse();
    if (no) return c.reply(no);
    const dir = this.h.dir!;
    const cur = loadDesign(dir, name);
    if (!cur) return c.reply(`design: no design ${name} (!design list)`);
    const mats = this.materials(words);
    if (typeof mats === 'string') return c.reply(mats);
    const ks = this.keptSite(name, cur);
    if (typeof ks === 'string') return c.reply(ks);
    const { slice, snap, sliceRef } = ks;
    const presets = this.h.presets();
    const current = expandPreset(answerOf(cur, slice.origin), presets);
    const br = cur.bridge;
    const bridgeNote = br ? `

This is a bridge (${plural(br.length, 'block')} along): its structure may be that long, and the bot must still walk its deck from one end (x ${br.from[0] - slice.origin.x}, z ${br.from[2] - slice.origin.z}, y ${br.from[1] - slice.origin.y}) to the other (x ${br.to[0] - slice.origin.x}, z ${br.to[2] - slice.origin.z}, y ${br.to[1] - slice.origin.y}): each step at most one up or down, two free cells over every floor block on the way.` : '';
    const request = changeText(siteText(slice), JSON.stringify(current), { name, rev: revOf(cur), about: cur.about, words }) + bridgeNote;
    c.reply(`designing v${nextRevOf(dir, name)} of ${name}: "${short(words)}" (about a minute or more; it comes in a later line)`);
    const walk = br ? { limits: BRIDGE_LIMITS, walk: { from: { x: br.from[0], y: br.from[1], z: br.from[2] }, to: { x: br.to[0], y: br.to[1], z: br.to[2] }, ...(br.turn ? { turn: { x: br.turn[0], y: br.turn[1], z: br.turn[2] } } : {}) } } : {};
    return this.start({ kind: 'change', name, words, slice, snap, ...(sliceRef ? { sliceRef } : {}), feet: { x: cur.asked.x, y: cur.asked.y, z: cur.asked.z }, materials: mats.text, request, carried: mats.carried, carriedOnly: mats.carriedOnly, base: cur, ...walk }, c.reply);
  }

  /** The site a design was checked against: the kept one, else (made before versions) read again round it, its own blocks as air. */
  private keptSite(name: string, cur: DesignFile): { slice: SiteSlice; snap?: SiteSnapshot; sliceRef?: string } | string {
    const kept = loadSite(this.h.dir!, name, cur.slice);
    if (kept && cur.slice) return { slice: siteFromSnapshot(kept), sliceRef: cur.slice };
    const world = this.h.world();
    if (!world) return 'design: needs a task with a world and the builder';
    const centre = { x: Math.floor(cur.at[0] + cur.size[0] / 2), y: cur.asked.y, z: Math.floor(cur.at[2] + cur.size[2] / 2) };
    const facing = (['north', 'south', 'east', 'west'] as const).find((f) => f === cur.asked.facing) ?? 'south';
    const site = this.site(centre, facing, sitePlanFor(cur.request), true, withoutDesign(world, cur));
    if (typeof site === 'string') return site === 'design: the site is not loaded (I must be near it)' ? `design: ${name} was made before designs kept their site, and its site is not loaded: I must be near it` : site;
    return { slice: site.slice, snap: site.snap };
  }

  /** `!design bill <name>`: brief, the missing kinds first with how they are got, then how many are at home (Track DG6). */
  private billReply(name: string, reply: (m: string) => void): void {
    if (!this.h.dir) return reply('design: needs the config folder (not with --no-config)');
    const d = loadDesign(this.h.dir, name);
    if (!d) return reply(`no design ${name} (!design list)`);
    for (const l of fit([billWords(`${name}${revOf(d) > 1 ? ` v${revOf(d)}` : ''}`, this.designBill(d).rows)])) reply(l);
  }

  /**
   * `!design swap <name> <block> with <block> [only structure|site]` and `!design swap <name> stored` (Track DG6,
   * decision 0170 addendum 4): the next version with the kinds swapped in its answer (skills/build/design/swap.ts), placed
   * and checked at its kept site like a change, saved and said like one; no call, no cost.
   */
  private swap(c: { reply: (m: string, tag?: TagLike) => void }, name: string, args: readonly string[]): Promise<void> | void {
    if (!this.h.dir) return c.reply('design: needs the config folder (not with --no-config)');
    const cur = loadDesign(this.h.dir, name);
    if (!cur) return c.reply(`design: no design ${name} (!design list)`);
    if (this.busy?.kind === 'change' && this.busy.name === name) return c.reply(`design ${name}: a change is being designed (wait for it, then swap)`);
    const schema = this.schema();
    if (!schema) return c.reply('design: swap: the block palette of this game version is not installed');
    const words = args.map((w) => w.toLowerCase());
    let part: SwapPart = 'all';
    const only = words.lastIndexOf('only');
    if (only > 0 && only === words.length - 2) {
      const p = words[only + 1];
      if (p !== 'structure' && p !== 'site') return c.reply(`usage: !design swap ${USAGE.swap}`);
      part = p;
      words.splice(only);
    }
    const ks = this.keptSite(name, cur);
    if (typeof ks === 'string') return c.reply(ks);
    const presets = this.h.presets();
    const base = expandPreset(answerOf(cur, ks.slice.origin), presets);
    // the kinds of the part swapped, and how many cells each has
    const cells: BuildBlock[] = part === 'site' ? designSite(cur) : part === 'structure' ? designPlaces(cur) : [...designSite(cur), ...designPlaces(cur)];
    const count = new Map<string, number>();
    for (const b of cells) count.set(blockId(b.name), (count.get(blockId(b.name)) ?? 0) + 1);
    const kinds = new Set(count.keys());
    let map: Map<string, string>;
    const notes: string[] = [];
    if (words.length === 1 && words[0] === 'stored') {
      const bill = this.designBill(cur);
      const stock = this.stockAll();
      const used = new Map(bill.need);
      map = new Map();
      for (const r of bill.rows.filter((x) => x.missing > 0)) {
        let done = false;
        for (const k of r.blocks.filter((b) => kinds.has(b))) {
          const o = storedOffers(k, r.need, stock, schema, used, 1)[0];
          if (!o || o.have < r.need) continue;
          map.set(k, o.block);
          used.set(o.block, (used.get(o.block) ?? 0) + r.need);
          done = true;
        }
        if (!done) notes.push(`${plainName(r.item)}: no stored kind of its shape holds ${num(r.need)}`);
      }
      if (!map.size) return c.reply(bill.rows.some((x) => x.missing > 0) ? `design ${name}: no stored kind holds what is missing (${notes.slice(0, 3).join('; ')}); the panel's Designs offers other kinds` : `design ${name}: nothing is missing, nothing to swap`);
    } else {
      const w = words.indexOf('with');
      if (w <= 0 || w === words.length - 1) return c.reply(`usage: !design swap ${USAGE.swap}`);
      const plan = swapPlan(words.slice(0, w).join(' '), words.slice(w + 1).join(' '), kinds, schema);
      if (typeof plan === 'string') return c.reply(`design ${name}: swap: ${plan}`);
      map = plan.map;
      for (const k of plan.kept) notes.push(`${plainName(k)} kept (no such shape of ${plainName(blockNamed(words.slice(w + 1).join(' '), schema) ?? '')})`);
    }
    const answer = swapAnswer(base, map, part, schema);
    const limits = cur.bridge ? BRIDGE_LIMITS : DESIGN_LIMITS;
    // (Track RF14, F2: the structure placed from the swapped answer, the site work the saved one with its kinds swapped:
    // placed again from the answer, a `level` or a `footing` (a design from a preset on hills) needs the ground read,
    // and every swap of such a design was refused, `only structure` too)
    const placed = placeAnswer({ ...answer, site: undefined }, ks.slice.origin, presets, limits);
    if (!placed.ok) return c.reply(`design ${name}: the swap does not place: ${placed.errors.slice(0, 3).join('; ')}`);
    placed.placed.site = {
      places: swapSite(designSite(cur), map, part, schema).map((b) => ({ ...b, mode: 'set' as const })),
      digs: cur.digs.map(([x, y, z]) => ({ x, y, z })),
    };
    const br = cur.bridge;
    const said = [...map].map(([f, t]) => `${countName(count.get(f) ?? 0, f)} for ${countedName(count.get(f) ?? 0, t)}`);
    const job: Job = {
      kind: 'swap',
      name,
      words: `swap ${[...map].map(([f, t]) => `${f} with ${t}`).join(', ')}${part !== 'all' ? ` (only the ${part === 'site' ? 'site work' : 'structure'})` : ''}`,
      slice: ks.slice,
      snap: ks.snap,
      ...(ks.sliceRef ? { sliceRef: ks.sliceRef } : {}),
      feet: { x: cur.asked.x, y: cur.asked.y, z: cur.asked.z },
      materials: '',
      request: '',
      carried: new Map(),
      carriedOnly: false,
      base: cur,
      swapped: '',
      ...(br ? { limits: BRIDGE_LIMITS, walk: { from: { x: br.from[0], y: br.from[1], z: br.from[2] }, to: { x: br.to[0], y: br.to[1], z: br.to[2] }, ...(br.turn ? { turn: { x: br.turn[0], y: br.turn[1], z: br.turn[2] } } : {}) } } : {}),
    };
    // (Track RF13, W5: a kind the bot cannot get is no refusal of a design: an instant build sets it; only a survival
    // build of it is refused for lack of it, so the swap says once that one would need it given)
    const given: string[] = [];
    const result = this.checkJob(job, placed.placed, (need) => {
      for (const x of this.h.bill(Object.fromEntries(need))?.cannot ?? []) given.push(countName(x.n, x.item));
    });
    if (result.errors.length) return c.reply(`design ${name}: the swap does not pass the checks, nothing saved: ${result.errors.slice(0, 3).join('; ')}`);
    if (given.length) notes.push(`a survival build needs ${given.join(', ')} given: I cannot get ${given.length === 1 && given[0]!.startsWith('1 ') ? 'it' : 'them'}`);
    job.swapped = `swapped ${said.join(', ')}${notes.length ? ` (${notes.join('; ')})` : ''}`;
    return this.finish({ ...job, plain: { kind: 'ok', answer, placed: placed.placed, result, usd: 0, estimated: false, calls: 0, model: cur.model, models: [], repairs: 0 } }, c.reply);
  }

  /** `!design from <preset> [at <place>] [<words>]`: a design of its own, the preset's structure copied and changed. */
  private fromPreset(c: { sender: Sender; reply: (m: string, tag?: TagLike) => void }, presetName: string, args: readonly string[]): Promise<void> | void {
    const p = this.h.presets().get(presetName);
    if (!p) return c.reply(`design: no preset ${presetName} (!design presets)`);
    const no = this.refuse();
    if (no) return c.reply(no);
    const where = this.place(c.sender, args);
    if (typeof where === 'string') return c.reply(`design: ${where}`);
    const words = where.rest.join(' ').trim();
    const mats = this.materials(words);
    if (typeof mats === 'string') return c.reply(mats);
    const site = this.site(where.feet, where.facing, planForPreset(p, words), where.centred);
    if (typeof site === 'string') return c.reply(site);
    const t = presetStructure(p, 1);
    // (decision 0170 addendum 5: a preset drawn as a program is changed as its program)
    const structure = JSON.stringify(p.program ? { program: p.program } : { layers: t.layers, legend: t.legend, ...(t.clear.length ? { clear: t.clear } : {}) });
    const request = fromPresetText(siteText(site.slice), p.name, structure, { about: p.about, words });
    c.reply(`designing from ${p.name}${words ? `: "${short(words)}"` : ''} (about a minute or more; the design comes in a later line)`);
    return this.start({ kind: 'from', name: p.name, words: words || `the preset ${p.name} as it is`, slice: site.slice, snap: site.snap, feet: where.feet, materials: mats.text, request, carried: mats.carried, carriedOnly: mats.carriedOnly, basedOn: p.name }, c.reply);
  }

  /** The checks of a job's answer: the design checks, and a bridge's walk from one end to the other. */
  /**
   * `given` (Track RF13, W5): what the bill cannot get is told to it, not an error (a swap: the design may hold a kind
   * only an instant build or a gift brings).
   */
  private checkJob(job: Job, p: PlacedDesign, given?: (need: ReadonlyMap<string, number>) => void): CheckResult {
    const res = checkDesign(p, {
      slice: job.slice,
      schema: this.h.schema ?? blockSchema(),
      bill: (need) => {
        if (job.carriedOnly) return carriedShort(need, job.carried);
        if (!given) return billShort(this.h.bill(Object.fromEntries(need)));
        given(need);
        return [];
      },
    });
    if (!job.walk) return res;
    const walk = walkErrors(p, res, job.slice, job.walk.from, job.walk.to, job.walk.turn);
    return walk.length ? { ...res, errors: [...res.errors, ...walk] } : res;
  }

  /** A point of `!design bridge`: x y z, a waypoint, or `here` (where the bot stands); the args after it. */
  private point(args: readonly string[]): { at: Cell; rest: string[] } | string {
    const first = (args[0] ?? '').toLowerCase();
    if (first === 'here') {
      const p = this.h.self?.();
      if (!p) return 'where the bot stands is not known';
      return { at: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, rest: args.slice(1) };
    }
    if (args.length >= 3 && args.slice(0, 3).every((t) => /^-?\d+(\.\d+)?$/.test(t))) {
      const [x, y, z] = args.slice(0, 3).map(Number) as [number, number, number];
      return { at: { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) }, rest: args.slice(3) };
    }
    const w = first ? this.h.waypoint(first) : undefined;
    if (w) return { at: { x: Math.floor(w.x), y: Math.floor(w.y), z: Math.floor(w.z) }, rest: args.slice(1) };
    return first ? `no waypoint ${first} (a point is x y z, a waypoint or here)` : 'a point is x y z, a waypoint or here';
  }

  /** The segment a bridge copies: a span preset, or a saved design made from one. */
  private segment(name: string): { segment: Segment; using: string } | string {
    const p = this.h.presets().get(name);
    if (p) {
      const seg = presetSegment(p);
      return typeof seg === 'string' ? seg : { segment: seg, using: p.name };
    }
    const d = this.h.dir ? loadDesign(this.h.dir, name) : undefined;
    if (!d) return `no span preset or design ${name} (!design presets)`;
    const base = this.h.presets().get(d.preset ?? d.basedOn ?? '');
    if (d.bridge || base?.ground !== 'span') return `${name} is no bridge segment (a bridge copies a span preset or a design made from one)`;
    // a copy of a span preset repeats along the preset's axis, by its own length along it
    const alongX = !!base.repeat && base.repeat[0] !== 0;
    const len = alongX ? Math.max(...d.layers.flatMap((l) => l.map((r) => [...r].length))) : Math.max(...d.layers.map((l) => l.length));
    const seg = segmentOf(d.name, d.layers, d.legend, alongX ? [len, 0, 0] : [0, 0, len]);
    return typeof seg === 'string' ? seg : { segment: seg, using: d.name };
  }

  /** `!design bridge <a> to <b> [using <segment>] [<words>]` (decision 0170 addendum 2). */
  private bridge(c: { sender: Sender; reply: (m: string, tag?: TagLike) => void }, args: readonly string[]): Promise<void> | void {
    if (!this.h.dir) return c.reply('design: needs the config folder (not with --no-config)');
    const world = this.h.world();
    if (!world || !this.h.stock()) return c.reply('design: needs a task with a world and the builder');
    const a = this.point(args);
    if (typeof a === 'string') return c.reply(`design: bridge: ${a}`);
    if ((a.rest[0] ?? '').toLowerCase() !== 'to') return c.reply(`usage: !design bridge ${USAGE.bridge}`);
    const b = this.point(a.rest.slice(1));
    if (typeof b === 'string') return c.reply(`design: bridge: ${b}`);
    let rest = b.rest;
    let using = 'bridge_segment';
    if ((rest[0] ?? '').toLowerCase() === 'using') {
      using = (rest[1] ?? '').toLowerCase();
      rest = rest.slice(2);
    }
    const seg = this.segment(using);
    if (typeof seg === 'string') return c.reply(`design: bridge: ${seg}`);
    const schema = this.h.schema ?? blockSchema();
    const words = rest.join(' ').trim();
    const { supports, rest: more } = supportsOf(words, schema);
    const from = feetAt(world, a.at);
    const to = feetAt(world, b.at);
    const r = planBridge(world, { from, to, segment: seg.segment, supports, schema });
    if (!r.ok) return c.reply(`design: no bridge: ${r.why}`);
    const plan = r.plan;
    // the strip is kept with the design; the checks read the kept copy (what is saved is what was checked)
    const snap = snapshotSite(plan.slice);
    const slice = siteFromSnapshot(snap);
    const dir = this.h.dir;
    const base = seg.using === 'bridge_segment' ? 'bridge' : `${seg.using.slice(0, 33)}_bridge`;
    const name = freeName(base, (n) => this.h.taken(n) || existsSync(join(dir, `${n}.json`)));
    const about = `a ${plan.length}-block bridge of ${seg.using} from ${from.x} ${from.y} ${from.z} to ${to.x} ${to.y} ${to.z}${plan.rise ? `, rising ${plan.rise}` : ''}`;
    const answer = bridgeAnswer(plan, name, about);
    const meta: NonNullable<Job['bridge']> = {
      from: [from.x, from.y, from.z],
      to: [to.x, to.y, to.z],
      using: seg.using,
      supports: supports.kind,
      ...(supports.block ? { supportBlock: supports.block } : {}),
      length: plan.length,
      copies: plan.copies,
      ...(plan.corner ? { turn: [plan.corner.x, plan.corner.y, plan.corner.z] as [number, number, number] } : {}),
      steps: plan.steps,
      pillars: plan.pillars,
      rise: plan.rise,
      notes: plan.notes,
    };
    const job: Job = { kind: 'bridge', name: seg.using, words: words || `a bridge of ${seg.using}`, slice, snap, feet: from, materials: '', request: '', carried: new Map(), carriedOnly: false, limits: BRIDGE_LIMITS, walk: { from, to, ...(plan.corner ? { turn: plan.corner } : {}) }, bridge: meta };
    if (!more) {
      // the plain bridge: placed and checked like any answer, no call
      const placed = placeAnswer(answer, slice.origin, this.h.presets(), BRIDGE_LIMITS);
      if (!placed.ok) return c.reply(`design: no bridge: ${placed.errors.slice(0, 3).join('; ')}`);
      const result = this.checkJob(job, placed.placed);
      if (result.errors.length) return c.reply(`design: no bridge: ${result.errors.slice(0, 3).join('; ')}`);
      return this.finish({ ...job, plain: { kind: 'ok', answer, placed: placed.placed, result, usd: 0, estimated: false, calls: 0, model: 'none', models: [], repairs: 0 } }, c.reply);
    }
    // more than the plain plan: one call with the strip, the segment and the plan
    const no = this.refuse();
    if (no) return c.reply(no);
    const planText = JSON.stringify(answer);
    if (planText.length > BRIDGE_CALL_CHARS) return c.reply(`design: bridge: "${short(words)}" needs a call, and this bridge is too large to draw in one (its plan is ${plural(planText.length, 'character')}, ${BRIDGE_CALL_CHARS} at most): ask without it, or for a shorter bridge or one with no turn`);
    const mats = this.materials(words);
    if (typeof mats === 'string') return c.reply(mats);
    const request = bridgeText(siteText(slice), { segment: seg.using, segmentJson: JSON.stringify(segmentJson(seg.segment)), plan: planText, words, long: plan.length });
    c.reply(`designing a bridge of ${seg.using}, ${plural(plan.length, 'block')} along: "${short(words)}" (about a minute or more; it comes in a later line)`);
    return this.start({ ...job, words, materials: mats.text, request, carried: mats.carried, carriedOnly: mats.carriedOnly }, c.reply);
  }

  private start(job: Job, reply: (m: string, tag?: TagLike) => void): Promise<void> {
    this.busy = { kind: job.kind, ...(job.name ? { name: job.name } : {}), words: job.words, t0: this.h.now(), round: 0, phase: 'waiting', tokens: 0 };
    this.abort = new AbortController();
    this.changed();
    return this.finish(job, reply).finally(() => {
      this.busy = undefined;
      this.abort = undefined;
      this.changed();
    });
  }

  /** Track DG7: `designing v2 of hut ("add a chimney")`, `designing ("a small house")` (the status line and a refusal). */
  private busyWhat(b: DesignBusy): string {
    const what = b.kind === 'change' ? `v${this.h.dir && b.name ? nextRevOf(this.h.dir, b.name) : '?'} of ${b.name ?? '?'} ` : b.kind === 'from' ? `from ${b.name ?? '?'} ` : b.kind === 'bridge' ? 'a bridge ' : '';
    return `designing ${what}("${short(b.words)}")`;
  }

  /** Track DG7: `!design status`: the call running in one line, or how the last one ended. */
  statusLine(): string {
    const b = this.busy;
    if (!b) {
      const l = this.ended;
      return l ? `design: no call running; the last (${durationText((this.h.now() - l.at) / 1000)} ago): ${short(l.line, 160)}` : 'design: no call running';
    }
    const doing = b.phase === 'writing' ? `writing its answer, about ${num(b.tokens)} tokens so far` : b.phase === 'thinking' ? 'thinking (nothing comes until it writes)' : 'asking';
    return `design: ${this.busyWhat(b)} for ${durationText((this.h.now() - b.t0) / 1000)}: ${b.round ? `repair round ${b.round}` : 'round 1'}${b.model ? ` by ${modelShort(b.model)}` : ''}, ${doing}; !design cancel stops it`;
  }

  /** Track DG7: `!design cancel`: the call running is cut; its end line says what it spent. */
  cancel(): string {
    if (!this.busy || !this.abort) return 'design: no call running';
    if (this.abort.signal.aborted) return 'design: cancelling already';
    this.abort.abort();
    return `design: cancelling ${this.busyWhat(this.busy)} (what it spent is still paid; the end line says how much)`;
  }

  /**
   * Track DG7: `!design turn <name> 90|180|270`, and a change whose words ask only for a turn: the next version turned
   * clockwise about its footprint's middle on its kept site, its site work with it where the ground allows
   * (skills/build/design/turn.ts), placed and checked like any version, saved and said like a swap: no call, no cost.
   */
  private turn(c: { reply: (m: string, tag?: TagLike) => void }, name: string, ask: { deg: TurnDeg } | { to: Cardinal }, words?: string): Promise<void> | void {
    if (!this.h.dir) return c.reply('design: needs the config folder (not with --no-config)');
    const cur = loadDesign(this.h.dir, name);
    if (!cur) return c.reply(`design: no design ${name} (!design list)`);
    if (this.busy?.kind === 'change' && this.busy.name === name) return c.reply(`design ${name}: a change is being designed (wait for it, then turn)`);
    if (cur.bridge) return c.reply(`design ${name}: a bridge lies between its ends: draw another with !design bridge`);
    const ks = this.keptSite(name, cur);
    if (typeof ks === 'string') return c.reply(ks);
    const presets = this.h.presets();
    const base = answerOf(cur, ks.slice.origin);
    let deg: TurnDeg;
    let how: string;
    if ('to' in ask) {
      const front = frontOf(designPlaces(cur), { x: cur.at[0], y: cur.at[1], z: cur.at[2] }, { x: cur.size[0], y: cur.size[1], z: cur.size[2] }, (['north', 'south', 'east', 'west'] as const).find((f) => f === cur.asked.facing));
      const d = turnBetween(front.side, ask.to);
      const its = front.door ? 'its entrance' : 'its front';
      if (!d) return c.reply(`design ${name}: ${its} faces ${ask.to} already; nothing turned`);
      deg = d;
      how = `turned ${deg}, ${its} from ${front.side} to ${ask.to}`;
    } else {
      deg = ask.deg;
      how = `turned ${deg} clockwise about its middle`;
    }
    const callOffer = `!design change ${name} turn it ${deg} and fit the ground work again asks the model (a paid call)`;
    const t = turnAnswer(base, deg, ks.slice.origin, ks.slice, presets, DESIGN_LIMITS);
    if (!t.ok) return c.reply(`design ${name}: not turned: ${t.why}; ${callOffer}`);
    const placed = placeAnswer(t.answer, ks.slice.origin, presets, DESIGN_LIMITS, { slice: ks.slice });
    if (!placed.ok) return c.reply(`design ${name}: not turned: ${placed.errors.slice(0, 2).join('; ')}; ${callOffer}`);
    const job: Job = {
      kind: 'turn',
      name,
      words: words ?? `turn ${deg}`,
      slice: ks.slice,
      snap: ks.snap,
      ...(ks.sliceRef ? { sliceRef: ks.sliceRef } : {}),
      feet: { x: cur.asked.x, y: cur.asked.y, z: cur.asked.z },
      materials: '',
      request: '',
      carried: new Map(),
      carriedOnly: false,
      base: cur,
      turned: deg,
      swapped: `${how}${words ? ' (the words asked only for a turn: done with no call)' : ''}`,
    };
    const result = this.checkJob(job, placed.placed);
    if (result.errors.length) return c.reply(`design ${name}: turned, it does not pass the checks, nothing saved: ${result.errors.slice(0, 2).join('; ')}; ${callOffer}`);
    return this.finish({ ...job, plain: { kind: 'ok', answer: t.answer, placed: placed.placed, result, usd: 0, estimated: false, calls: 0, model: cur.model, models: [], repairs: 0 } }, c.reply);
  }

  /**
   * Track BD2 (decision 0170 addendum 7, skills/build/design/move.ts): `!build design <name> at <place> [turn]`: the
   * design as a copy at `place` (x y z, a waypoint, `here`) turned `turn` more, its site work fitted to the ground there,
   * saved (no call, no cost) under `<name>_at_<waypoint>` or `<name>_at_<x>_<z>`; the copy's name, or why not. A copy
   * made before from the same version, place and turn is the one built (nothing is saved again).
   */
  async placeAt(name: string, where: readonly string[], turn: 0 | TurnDeg, reply: (m: string, tag?: TagLike) => void): Promise<{ name: string } | string> {
    if (!this.h.dir) return 'designs need the config folder (not with --no-config)';
    const dir = this.h.dir;
    const cur = loadDesign(dir, name);
    if (!cur) return `no design ${name} (!design list)`;
    if (cur.bridge) return `design ${name} is a bridge between its ends: draw another with !design bridge`;
    const pt = this.point([...where]);
    if (typeof pt === 'string') return pt;
    if (pt.rest.length) return `usage: !build design <name> at <x y z|waypoint|here> [0|90|180|270] [instant]`;
    const at = pt.at;
    const rev = revOf(cur);
    const place = where.length === 1 && !/^here$/i.test(where[0] ?? '') ? (where[0] ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '') : `${at.x}_${at.z}`.replace(/-/g, 'm');
    // (Track RF56: the place kept whole, the design's name shortened by whole words when the two are over 40: a name cut
    // inside its place would be another place's copy)
    const suffix = `_at_${place}`;
    const room = 40 - suffix.length;
    const stem = name.length <= room ? name : room > 0 ? name.slice(0, room).replace(/_[^_]*$/, '') || name.slice(0, room) : '';
    const wanted = `${stem}${suffix}`.replace(/^_+/, '').slice(0, 40).replace(/_+$/, '');
    const same = (d: DesignFile | undefined): boolean => !!d?.movedFrom && d.movedFrom.name === name && d.movedFrom.rev === rev && d.movedFrom.turn === turn && d.movedFrom.at.join(' ') === `${at.x} ${at.y} ${at.z}`;
    const before = loadDesign(dir, wanted);
    if (same(before)) return { name: wanted };
    const made = listDesigns(dir).find(same); // (made before under a free name)
    if (made) return { name: made.name };
    const ks = this.keptSite(name, cur);
    if (typeof ks === 'string') return ks.replace(/^design: /, '');
    const presets = this.h.presets();
    const base = answerOf(cur, ks.slice.origin);
    // the structure alone turned: its size, then its min corner so its middle is over x z
    const rot = ((base.rotation + turn) % 360) as DesignAnswer['rotation'];
    const bare: DesignAnswer = { name: wanted, about: base.about, structure: base.structure, origin: base.origin, rotation: rot };
    const probe = placeAnswer(bare, ks.slice.origin, presets, DESIGN_LIMITS);
    if (!probe.ok) return `design ${name} does not place turned (${probe.errors.slice(0, 2).join('; ')})`;
    const s1 = probe.placed.size;
    const old = { places: designPlaces(cur), digs: cur.digs.map(([x, y, z]) => ({ x, y, z })), site: designSite(cur), slice: ks.slice };
    // Track RF56 (move.ts seatDepth, groundUnder): seated on the ground there, as deep into it as the design went into
    // its old ground on its least buried side; the ground read near the y given under the moved footprint (before: its
    // lowest layer as high over the y given as over the feet it was asked at, so a house drawn 5 under the asker's feet
    // on a hillside went 5 into a flat meadow)
    const ax = at.x - Math.floor((s1.x - 1) / 2);
    const az = at.z - Math.floor((s1.z - 1) / 2);
    const seat = seatDepth(old) ?? cur.asked.y - cur.at[1];
    const world = this.h.world();
    const cols = floorColumns(probe.placed.places).map((c) => ({ x: ax + c.x - probe.placed.at.x, z: az + c.z - probe.placed.at.z }));
    const ground = world ? groundUnder((x, y, z) => siteCellOf(world.blockAt({ x, y, z })), cols, at.y) : undefined;
    const a1 = { x: ax, y: (ground ?? at.y) - seat, z: az };
    // the old columns to the new: turned about the old footprint, then to the new corner
    const a0 = { x: cur.at[0], y: cur.at[1], z: cur.at[2] };
    const map = (x: number, z: number): [number, number] => {
      const [lx, lz] = turn ? turnXZ(x - a0.x, z - a0.z, cur.size[0], cur.size[2], turn) : [x - a0.x, z - a0.z];
      return [a1.x + lx, a1.z + lz];
    };
    // the new site: round the moved footprint and the moved site work, read as a design's is
    let r = 0;
    for (const c of [...old.places.map((b) => b.pos), ...old.digs, ...old.site.map((b) => b.pos)]) {
      const [nx, nz] = map(c.x, c.z);
      r = Math.max(r, Math.abs(nx - at.x), Math.abs(nz - at.z));
    }
    const side = 2 * r + 3;
    if (side > SITE_MAX_SIDE) return `design ${name} with its site work is ${side} across: at most ${SITE_MAX_SIDE}`;
    const feet = { x: at.x, y: a1.y, z: at.z };
    const plan: SitePlan = { kind: 'surface', side, depth: 8, up: Math.min(SITE_MAX_TALL, s1.y + 8) };
    const site = this.site(feet, ks.slice.facing, plan, true);
    if (typeof site === 'string') return site === 'design: the site is not loaded (I must be near it)' ? `the place ${at.x} ${at.y} ${at.z} is not loaded: I must be near it (!goto ${at.x} ${at.y} ${at.z})` : site.replace(/^design: /, '');
    const ns = site.slice;
    const placed0 = placeAnswer(bare, ns.origin, presets, DESIGN_LIMITS);
    if (!placed0.ok) return `design ${name} does not place there (${placed0.errors.slice(0, 2).join('; ')})`;
    const shift = { x: a1.x - placed0.placed.at.x, y: a1.y - placed0.placed.at.y, z: a1.z - placed0.placed.at.z };
    const answer0: DesignAnswer = { ...bare, origin: [bare.origin[0] + shift.x, bare.origin[1] + shift.y, bare.origin[2] + shift.z] };
    const placed1 = placeAnswer(answer0, ns.origin, presets, DESIGN_LIMITS);
    if (!placed1.ok) return `design ${name} does not place there (${placed1.errors.slice(0, 2).join('; ')})`;
    const fit = refitSite(old, { places: placed1.placed.places, clears: placed1.placed.clears, slice: ns }, map, a1.y - a0.y, turn);
    const placed: PlacedDesign = { ...placed1.placed, site: { places: fit.places, digs: fit.digs } };
    // the answer kept with it: the structure and the new site work as boxes in the new site's frame
    const rel = (c: Cell): Cell => ({ x: c.x - ns.origin.x, y: c.y - ns.origin.y, z: c.z - ns.origin.z });
    const boxes = (cells: readonly Cell[]) => cellBoxes(cells.map(rel));
    const byBlock = (mode: 'fill' | 'set') => {
      const g = new Map<string, { block: LegendValue; cells: Cell[] }>();
      for (const b of fit.places) {
        if (b.mode !== mode) continue;
        const k = `${b.name}|${JSON.stringify(b.states ?? {})}`;
        const e = g.get(k) ?? { block: b.states ? { name: b.name, states: b.states as Record<string, string | number | boolean> } : b.name, cells: [] };
        e.cells.push(b.pos);
        g.set(k, e);
      }
      return [...g.values()].flatMap((e) => boxes(e.cells).map((box) => ({ box, block: e.block })));
    };
    const dig = boxes(fit.digs);
    const fill = byBlock('fill');
    const set = byBlock('set');
    const answer: DesignAnswer = { ...answer0, ...(dig.length || fill.length || set.length ? { site: { ...(dig.length ? { dig } : {}), ...(fill.length ? { fill } : {}), ...(set.length ? { set } : {}) } } : {}) };
    const words = `${name} at ${where.join(' ')}${turn ? ` turned ${turn}` : ''}`;
    // Track RF56: how deep it goes into the ground there, said (the Realm's house 5 into a meadow was not)
    const sunk = sunkText(columnDepths(sliceCells(ns), placed1.placed.places));
    const fitted = `${sunk ? `${sunk}, ` : ''}${plural(fit.columns, 'column')} of ground fitted (${fit.cut} cut down, ${fit.filled} filled up)${fit.unknown ? `, ${fit.unknown} not known` : ''}`;
    const job: Job = {
      kind: 'turn',
      words,
      slice: ns,
      snap: site.snap,
      feet: at,
      materials: '',
      request: '',
      carried: new Map(),
      carriedOnly: false,
      movedFrom: { name, rev, at: [at.x, at.y, at.z], turn },
      // (Track RF56: short: the second line says `no call, no cost`, and a structure moved is kept)
      moved: `${name} v${rev} moved to ${at.x} ${at.y} ${at.z}${turn ? `, turned ${turn}` : ''}: ${fitted}`,
    };
    const result = this.checkJob(job, placed);
    if (result.errors.length) return `design ${name} does not fit at ${at.x} ${at.y} ${at.z}: ${result.errors.slice(0, 2).join('; ')}`;
    const ended = this.ended;
    await this.finish({ ...job, plain: { kind: 'ok', answer, placed, result, usd: 0, estimated: false, calls: 0, model: cur.model, models: [], repairs: 0 } }, reply);
    if (this.ended === ended || !this.ended?.ok || !this.ended.name) return `design ${name}: the copy was not saved`;
    return { name: this.ended.name };
  }

  private async finish(job: Job, reply: (m: string, tag?: TagLike) => void): Promise<void> {
    const cfg = this.h.config;
    const dir = this.h.dir!;
    const spent = this.file()!;
    const presets = this.h.presets();
    const key = this.h.key();
    const abort = this.abort;
    const t0 = this.busy?.t0 ?? this.h.now();
    const said: string[] = [];
    const say = (lines: readonly string[], ok = false, usd = 0, saved?: { name: string; rev: number }) => {
      for (const l of fit(lines)) {
        reply(l, RESULT);
        said.push(l);
      }
      this.ended = { at: this.h.now(), ok, kind: job.kind, ...(saved ? { name: saved.name, rev: saved.rev } : job.kind === 'change' && job.name ? { name: job.name } : {}), line: said.join(' ').slice(0, 600), usd };
    };
    let out: DesignOutcome;
    if (job.plain) out = job.plain;
    else {
      if (key.state !== 'set') return say(['design: no Claude API key']);
      try {
        out = await runDesigner(job.materials, job.request, {
          call: (r: DesignRequest): Promise<DesignCall> =>
            callDesign(r, {
              key: key.key,
              keySource: key.source,
              ...(this.h.fetch ? { fetch: this.h.fetch } : {}),
              log: this.h.log,
              now: () => this.h.now(),
              ...(abort ? { signal: abort.signal } : {}),
              // Track DG7: the card's phase and tokens (the topic samples them every 2 s)
              onProgress: (p) => {
                if (this.busy) {
                  this.busy.phase = p.phase;
                  this.busy.tokens = p.tokens;
                }
              },
            }),
          cancelled: () => abort?.signal.aborted === true,
          check: (p) => this.checkJob(job, p),
          system: designSystem(presets),
        presets,
        origin: job.slice.origin,
        slice: job.slice,
        spent: (usd, model) => {
          try {
            addSpend(spent, usd, this.h.now(), model);
          } catch (e) {
            this.h.log.warn(`design: the spend was not written: ${e instanceof Error ? e.message : String(e)}`);
          }
        },
        mayCall: () => monthSpend(spent, this.h.now()).usd < cfg.monthlyUsd,
        onRound: (round, model) => {
          if (this.busy) {
            this.busy.round = round;
            this.busy.model = model;
            this.busy.phase = 'waiting';
            this.busy.tokens = 0;
            this.changed();
          }
        },
        model: cfg.models[JOB_OF[job.kind]],
        repairModel: cfg.models.repair,
        // (decision 0170 addendum 5: a large site's call thinks at its own effort)
        effort: Math.max(job.slice.side, rowsOf(job.slice)) > FULL_TEXT_SIDE && !job.slice.inside ? cfg.largeEffort : cfg.effort,
        maxTokens: cfg.maxTokens,
        timeoutMs: cfg.timeoutMs,
        log: this.h.log,
        ...(job.limits ? { limits: job.limits } : {}),
      });
      } catch (e) {
        return say([`design: ${e instanceof Error ? e.message : String(e)}`]);
      }
    }
    const cost = `${usdText(out.usd)}${out.estimated ? ' (estimated)' : ''}${out.calls ? ` by ${modelsText(out.models)}` : ''}`;
    const by = 'fallback' in out && out.fallback ? `; answered by ${out.fallback} (the server's fallback)` : '';
    this.h.log.info(`design: ${job.kind} "${short(job.words, 80)}": ${out.kind} after ${out.calls} call${out.calls === 1 ? '' : 's'}, ${cost}${by}`);
    const what = job.kind === 'change' ? `the change to ${job.name}` : job.kind === 'bridge' ? 'bridge' : 'design';
    switch (out.kind) {
      case 'error':
        // Track DG7: a cancel says what it spent (at least: a cut call's thinking is paid and not told)
        if (out.cancelled) return say([`design: cancelled after ${durationText((this.h.now() - t0) / 1000)}; nothing saved; spent ${out.usd > 0 ? `at least ${usdText(out.usd)}${out.calls ? ` by ${modelsText(out.models)}` : ''} (the thinking of a cut call is paid too and not told)` : 'nothing'}`], false, out.usd);
        return say([`design: ${out.message}${out.usd > 0 ? ` (${cost})` : ''}`], false, out.usd);
      case 'refused':
        return say([`design: the model declined this request${out.category ? ` (${out.category})` : ''}; nothing saved (${cost}${by})`], false, out.usd);
      case 'cut':
        return say([`design: the answer was cut off at ${out.maxTokens} tokens; nothing saved (${cost}): ask for something smaller`], false, out.usd);
      case 'failed':
        return say([`design: no buildable ${what === 'design' || what === 'bridge' ? what : `version (${what})`} after ${out.calls} round${out.calls === 1 ? '' : 's'} (${cost}${by})${out.why ? `: ${out.why}` : ''}; what was wrong: ${out.errors.slice(0, 3).join('; ')}`], false, out.usd);
      case 'ok':
        break;
    }
    const base = job.base;
    const name = base ? base.name : freeName(out.answer.name, (n) => this.h.taken(n) || existsSync(join(dir, `${n}.json`)));
    const rev = base ? nextRevOf(dir, name) : 1;
    const p = out.placed;
    let sliceRef = job.sliceRef;
    try {
      if (!sliceRef && job.snap) sliceRef = saveSite(dir, name, job.snap);
    } catch (e) {
      this.h.log.warn(`design: the site was not kept: ${e instanceof Error ? e.message : String(e)}`);
    }
    const answer: DesignAnswer = { ...out.answer, name };
    const file: DesignFile = {
      format: 'bedrockbot-design',
      version: 2,
      name,
      about: out.answer.about,
      ...(p.preset ? { preset: p.preset, ...(p.repeat ? { repeat: p.repeat } : {}) } : {}),
      layers: p.layers,
      legend: p.legend,
      at: [p.at.x, p.at.y, p.at.z],
      rotation: p.rotation,
      size: [p.size.x, p.size.y, p.size.z],
      digs: out.result.digs.map((c) => [c.x, c.y, c.z]),
      site: siteGroups(out.result.site),
      asked: base ? (job.turned ? { ...base.asked, facing: turnFacing(base.asked.facing, job.turned) } : base.asked) : { x: job.feet.x, y: job.feet.y, z: job.feet.z, facing: job.slice.facing, ...(this.h.dimension() !== undefined ? { dimension: this.h.dimension() } : {}) },
      request: base ? base.request : job.words,
      model: out.model,
      usd: Math.round(out.usd * 10_000) / 10_000,
      created: new Date(this.h.now()).toISOString(),
      blocks: out.result.blocks,
      siteBlocks: out.result.site.length,
      rev,
      ...(base ? { from: revOf(base), change: job.words } : {}),
      ...(job.basedOn ?? base?.basedOn ? { basedOn: job.basedOn ?? base?.basedOn } : {}),
      answer,
      ...(sliceRef ? { slice: sliceRef } : {}),
      need: Object.fromEntries(out.result.need),
      ...(job.bridge ? { bridge: bridgeMetaOf(job.bridge) } : base?.bridge ? { bridge: base.bridge } : {}),
      ...(job.movedFrom ? { movedFrom: job.movedFrom } : base?.movedFrom ? { movedFrom: base.movedFrom } : {}),
    };
    try {
      if (base) keepFirst(dir, name);
      saveVersion(dir, file);
    } catch (e) {
      return say([`design: ${name} was not saved: ${e instanceof Error ? e.message : String(e)} (${cost})`], false, out.usd);
    }
    this.changed();
    // Track DG6 (the owner, 2026-12-10: the chat says little, the panel the rest): one line of what it is, one of its
    // size in words, the one materials fact, the cost, and where the details are; the bill is the builder's own
    const rounds = out.repairs ? ` after ${out.repairs + 1} rounds` : '';
    const from = file.preset ? ` (preset ${file.preset}${file.repeat ? ` x${file.repeat}` : ''})` : file.basedOn && !base ? ` (from the preset ${file.basedOn})` : '';
    const fact = job.carriedOnly ? 'built from what I carry' : materialsFact(this.designBill(file).rows);
    const size = `${sizeWords(file.size)}: ${num(file.blocks)} blocks${file.siteBlocks ? ` + ${num(file.siteBlocks)} for the ground work` : ''}`;
    // (Track RF58: a copy moved and built at once says nothing of a cost, it made no call: a shorter line)
    const paid = out.calls ? `this design cost ${cost}${rounds}${by}` : job.movedFrom ? '' : 'no call, no cost';
    const notes = [...(job.bridge?.notes ?? []), ...out.result.notes];
    let first: string;
    const extra: string[] = [];
    if (job.swapped && base) {
      first = `design ${name} v${rev} (from v${revOf(base)}): ${job.swapped}`;
      extra.push(`!design use ${name} v${revOf(base)} goes back`);
    } else if (base) {
      first = `design ${name} v${rev} (from v${revOf(base)}): ${diffText(designDiff(base, file)) || 'no block changed'}`;
      extra.push(`!design use ${name} v${revOf(base)} goes back`);
    } else if (job.bridge) {
      const b = job.bridge;
      const rise = b.rise ? `, a rise of ${Math.abs(b.rise)}${b.steps ? ` by ${plural(b.steps, 'step')}` : ''}` : '';
      const sup = b.supports === 'none' ? ', no supports' : `, ${plural(b.pillars, 'pillar')}${b.supports === 'arches' ? ' with arches' : ''}`;
      first = `design ${name}: a bridge of ${b.using}, ${plural(b.length, 'block')} along${rise}${sup}${b.turn ? `, turning at ${b.turn[0]} ${b.turn[2]}` : ''}${out.calls ? `: ${out.answer.about}` : ''}`;
    } else if (job.moved) first = `design ${job.moved}`; // (Track RF58: the copy's name carries the place the line says)
    else first = `design ${name}${from}: ${out.answer.about}`;
    if (notes.length) this.h.log.info(`design: ${name} v${rev}: ${notes.join('; ')}`);
    // Track RF56: a copy made by `!build design <name> at <place>` is built right after: no hint to run what runs; a line
    // too long is cut between words, never inside a name
    const run = job.movedFrom ? [] : [`!build design ${name} builds it`];
    say([cutWords(first, LINE_BYTES, bytes), replyLine([size, fact, paid].filter(Boolean), [DETAILS, ...run, ...extra])], true, out.usd, { name, rev });
    if (notes.length && this.ended) this.ended.line = `${this.ended.line} (${notes.join('; ')})`.slice(0, 600);
  }
}

/** Where the details of a design are (Track DG6: the chat says little). */
export const DETAILS = 'details and materials in the panel (Designs)';

/** `13 wide, 25 tall, 13 deep` (x, y, z). */
export function sizeWords(size: readonly number[]): string {
  return `${num(size[0] ?? 0)} wide, ${num(size[1] ?? 0)} tall, ${num(size[2] ?? 0)} deep`;
}

/** The parts joined by `; ` with as many of the optional ones (in order) as fit one chat line; the needed ones cut last. */
export function replyLine(needed: readonly string[], optional: readonly string[], max = LINE_BYTES): string {
  let line = needed.join('; ');
  for (const o of optional) {
    const next = `${line}; ${o}`;
    if (Buffer.byteLength(next, 'utf8') <= max) line = next;
  }
  return cutWords(line, max, bytes);
}

/** Track DG6: what the stock covers of a need when no builder counts it (a test, a task with none); the rest is got (`canGet`: the host's rule) or cannot be. */
export function stockBill(need: ReadonlyMap<string, number>, stock: { carried: ReadonlyMap<string, number>; home: ReadonlyMap<string, number> } | undefined, canGet: (items: string[]) => readonly string[] = () => []): Bill {
  const gets = new Set(canGet([...need.keys()]));
  const items = [...need].map(([item, n]) => {
    const loose = Math.min(n, stock?.carried.get(item) ?? 0);
    const home = Math.min(n - loose, stock?.home.get(item) ?? 0);
    const left = n - loose - home;
    return { item, need: n, loose, boxed: 0, home, make: gets.has(item) ? left : 0, short: gets.has(item) ? 0 : left };
  });
  const cannot = items.filter((i) => i.short > 0).map((i) => ({ item: i.item, n: i.short, why: 'not in my stock' }));
  return { items, bring: [], unbox: [], crafts: [], smelts: [], furnace: false, fuel: [], get: [], cannot, ok: cannot.length === 0 && items.every((i) => i.home === 0) };
}

const USAGE: Record<string, string> = {
  bill: '<name> (what its blocks take: the missing kinds and how I get them; the table is in the panel, Designs)',
  swap: '<name> <block> with <block> [only structure|site], or <name> stored (!design swap hut cobbled deepslate stairs with stone brick stairs)',
  bridge: '<x y z|waypoint|here> to <x y z|waypoint|here> [using <segment>] [<words>] (!design bridge here to 140 70 -20 using bridge_segment)',
  change: '<name> <words> (the next version of a design: !design change oak_cottage add a chimney)',
  versions: '<name>',
  use: '<name> v<n> (!design versions <name> lists them)',
  turn: '<name> 90|180|270 (clockwise from above, about its middle; no call, no cost)',
  from: '<preset> [at <waypoint|x y z>] [<words>] (!design presets lists them)',
};

const nextRevOf = (dir: string, name: string): number => nextRev(dir, name);

/** decision 0170 addendum 3: the job a call does (its model: `design.models.<job>`; a repair round's: `repair`). */
export const JOB_OF: Readonly<Record<DesignBusy['kind'], DesignJob>> = { new: 'draw', from: 'fit', bridge: 'bridge', change: 'change', swap: 'change', turn: 'change' }; // (a swap and a turn make no call)

/** `Sonnet 5.5`, `Fable 5.2, then Sonnet 5.5` (each model once, in the order the rounds asked them). */
export function modelsText(models: readonly string[]): string {
  const seen: string[] = [];
  for (const m of models) if (!seen.includes(m)) seen.push(m);
  return seen.map(modelShort).join(', then ');
}

/** A bridge's plan in characters at most for a call (the model writes the whole bridge again). */
export const BRIDGE_CALL_CHARS = 24_000;

/** The bridge's metadata the design file keeps. */
function bridgeMetaOf(b: NonNullable<Job['bridge']>): BridgeMeta {
  return { from: b.from, to: b.to, using: b.using, supports: b.supports, ...(b.supportBlock ? { supportBlock: b.supportBlock } : {}), length: b.length, copies: b.copies, ...(b.turn ? { turn: b.turn } : {}) };
}

/** A segment as the bridge call shows it: its layers along +z and its legend. */
function segmentJson(seg: Segment): { layers: string[][]; legend: Record<string, unknown> } {
  const chars = new Map<string, string>();
  const legend: Record<string, unknown> = {};
  const POOL = 'abcdefghijklmnopqrstuvwxyz';
  const grid = Array.from({ length: seg.height }, () => Array.from({ length: seg.step }, () => Array.from({ length: seg.width }, () => '.')));
  seg.slices.forEach((sl, z) => {
    for (const { y, c, b } of sl) {
      const key = `${b.name}|${JSON.stringify(b.states ?? {})}`;
      let ch = chars.get(key);
      if (!ch) {
        ch = POOL[chars.size] ?? '?';
        chars.set(key, ch);
        legend[ch] = b.states && Object.keys(b.states).length ? { name: b.name, states: b.states } : b.name;
      }
      grid[y]![z]![c] = ch;
    }
  });
  return { layers: grid.map((l) => l.map((r) => r.join(''))), legend };
}

/** A design's structure that names a preset, drawn out as the preset's layers (a change may then change it). */
function expandPreset(a: DesignAnswer, presets: ReadonlyMap<string, Preset>): DesignAnswer {
  const name = a.structure.preset;
  const p = name ? presets.get(name) : undefined;
  if (!p) return a;
  const t = presetStructure(p, a.structure.repeat ?? 1);
  return { ...a, structure: { layers: t.layers, legend: t.legend, ...(t.clear.length ? { clear: t.clear } : {}) } };
}

/** The site a preset copy needs: dug in for a buried one, across a gap for a span, round its footprint for the rest. */
export function planForPreset(p: Preset, words: string): SitePlan {
  if (p.ground === 'buried') return sitePlanFor(`underground ${words}`);
  if (p.ground === 'span') return sitePlanFor(`bridge ${words}`);
  const base = sitePlanFor(words);
  const foot = Math.max(p.size[0], p.size[2]);
  const side = Math.min(48, Math.max(base.side, foot * 2 + 8));
  return { kind: 'surface', side, depth: Math.max(base.depth, 8), up: Math.min(32, Math.max(base.up, p.size[1] + 8)) };
}

/** `presets (8; ...): starter_house (7x6x7, 180 blocks), ...`. */
export function presetsLine(presets: ReadonlyMap<string, Preset>): string {
  if (presets.size === 0) return 'no presets ship with this bot';
  const items = [...presets.values()].map((p) => `${p.name} (${p.size.join('x')}, ${Object.values(p.bill).reduce((a, b) => a + b, 0)} items${p.repeat ? ', repeats' : ''}${p.ground === 'buried' ? ', dug in' : ''})`);
  return `presets (${presets.size}; !build preset <name> [x y z] [rotation] builds one, !design from <preset> <words> copies one to change): ${items.join(', ')}`;
}

/** The lines in REPLY_LINES of LINE_BYTES at most (the last one cut). */
function fit(lines: readonly string[]): string[] {
  const all = wrapAll(lines, LINE_BYTES);
  if (all.length <= REPLY_LINES) return all;
  return [...all.slice(0, REPLY_LINES - 1), cutBytes(all.slice(REPLY_LINES - 1).join(' '), LINE_BYTES)];
}

function short(words: string, n = 40): string {
  return words.length <= n ? words : `${words.slice(0, n - 3)}...`;
}

/** `all carried` / `has 3 of 5 kinds; from home 20 oak_planks; to get 120 cobblestone, 12 glass` (the bill's steps, short). */
export function billSummary(need: ReadonlyMap<string, number>, b: Bill | undefined): string {
  if (!b) return `all ${need.size} kind${need.size === 1 ? '' : 's'} carried`;
  if (b.ok) return 'every block carried';
  const have = b.items.filter((i) => i.loose + i.boxed >= i.need).length;
  const parts = [`has ${have} of ${plural(b.items.length, 'kind')}`];
  const home = b.items.filter((i) => i.home > 0).map((i) => `${i.home} ${i.item}`);
  if (home.length) parts.push(`from home ${home.join(', ')}`);
  const make = b.items.filter((i) => i.make > 0).map((i) => `${i.make} ${i.item}`);
  if (make.length) parts.push(`to get ${make.join(', ')}`);
  if (b.cannot.length) parts.push(`cannot get ${b.cannot.map((c) => `${c.n} ${c.item}`).join(', ')}`);
  return parts.join('; ');
}

/** The host on a running task. */
function hostOf(d: CommandDeps, values: Readonly<Record<string, unknown>>): DesignHost {
  const cfg = (values[DESIGN_VALUE_KEY] as DesignConfig | undefined) ?? resolveDesignConfig(undefined);
  const cfgDir = values[NL_CONFIG_DIR_KEY];
  const fetchValue = values[DESIGN_FETCH_KEY];
  const dirs = buildDirs(values);
  const dir = designDir(values);
  return {
    config: cfg,
    dir,
    key: () => loadApiKey({ env: process.env, configDir: typeof cfgDir === 'string' ? cfgDir : undefined }),
    fetch: typeof fetchValue === 'function' ? (fetchValue as typeof fetch) : undefined,
    log: d.log,
    world: () => d.world,
    asker: (s) => askerFacts(d.mobility, s),
    waypoint: (n) => {
      const w = waypointStoreOf(d.task)?.get(n);
      return w && typeof w.y === 'number' ? { x: w.x, y: w.y, z: w.z } : undefined; // (a waypoint with no height: none)
    },
    dimension: () => d.world?.self.dimension,
    stock: () => buildControllerOf(d.task)?.designStock(),
    canGet: (items) => buildControllerOf(d.task)?.canGet(items) ?? [],
    bill: (m) => buildControllerOf(d.task)?.designBill(m),
    designBill: (file) => buildControllerOf(d.task)?.designBillOf(file), // Track DG6
    designWorld: () => buildControllerOf(d.task)?.designWorld(), // Track PV1
    designBillOfNeed: (n) => buildControllerOf(d.task)?.designBillOfNeed(n),
    taken: (n) => shippedPresets().has(n) || dirs.filter((x) => x !== dir).some((x) => STRUCTURE_EXTENSIONS.some(([e]) => existsSync(join(x, `${n}${e}`)))),
    presets: () => shippedPresets(),
    self: () => d.world?.self.pos,
    now: () => Date.now(),
  };
}

/** Registers `!design` (after `!build`: it reads the builder). */
export function registerDesignCommands(d: CommandDeps, values: Readonly<Record<string, unknown>> = {}): DesignCommand {
  const host = hostOf(d, values);
  const c = new DesignCommand(host);
  tasks.set(d.task, c);
  d.log.info(`design: !design ready (${host.dir ? `designs in ${host.dir}, models ${Object.entries(host.config.models).map(([j, m]) => `${j} ${m}`).join(', ')}` : 'off: no config folder'})`);
  d.chat.register({
    name: 'design',
    group: 'work',
    example: '!design a small oak house',
    help: DESIGN_HELP,
    run: ({ sender, args, reply }) => {
      void Promise.resolve(c.run({ sender, args, reply })).catch((e: unknown) => reply(`design: ${e instanceof Error ? e.message : String(e)}`));
    },
  });
  return c;
}

/** The owner's facing kept with a design, turned with it (one not a side stays as it is). */
function turnFacing(f: string, deg: TurnDeg): string {
  const side = (['north', 'south', 'east', 'west'] as const).find((c) => c === f);
  return side ? turnCardinal(side, deg) : f;
}
