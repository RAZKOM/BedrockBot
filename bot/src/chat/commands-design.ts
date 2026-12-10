// `!design`: Claude designs a structure for a site from the owner's words; the builder builds it (docs/build.md
// "Design", docs/dev/design.md, decision 0170 and its addendum: versions).
//
//   !design <words>                       a design for where the owner stands, its front facing them
//   !design at <waypoint|x y z> <words>   ... round a waypoint or a cell (from Discord or the panel: no one stands there)
//   !design change <name> <words>         the next version of a design: the current one changed as the words say
//   !design from <preset> [at <place>] [<words>]   a design of its own started from a preset (the preset stays as it is)
//   !design versions <name>               a design's versions and what was asked for each
//   !design use <name> v<n>               makes a version the current one (`!build design <name>` builds it)
//   !design list                          the saved designs
//   !design forget <name>                 removes one (every version)
//   !design presets                       the preset builds that ship with the bot (!build preset <name> builds one)
//   !design cost                          this month's spend against design.monthlyUsd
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
import type { TagLike } from './levels.ts';
import { plural } from './style.ts';
import { askerFacts, waypointStoreOf } from './commands-nav.ts';
import { buildControllerOf } from './commands-build.ts';
import { buildDirs, designDir, STRUCTURE_EXTENSIONS } from '../skills/build/formats/index.ts';
import { blockSchema, type BlockSchema } from '../skills/build/formats/java.ts';
import { viewCardinal, type Cardinal } from '../skills/build/states.ts';
import type { Bill } from '../skills/build/bill.ts';
import { blockId, type Cell } from '../skills/build/types.ts';
import { LINE_BYTES, REPLY_LINES, cutBytes, wrapAll } from '../skills/build/reply.ts';
import { callDesign, usdText, type DesignCall, type DesignRequest } from '../skills/build/design/api.ts';
import { DESIGN_FETCH_KEY, DESIGN_VALUE_KEY, resolveDesignConfig, type DesignConfig } from '../skills/build/design/config.ts';
import { billShort, carriedShort, checkDesign } from '../skills/build/design/check.ts';
import { runDesigner, type DesignOutcome } from '../skills/build/design/designer.ts';
import { DESIGN_KINDS, changeText, designSystem, fromPresetText, materialsText, requestText } from '../skills/build/design/prompt.ts';
import { presetStructure, shippedPresets, type Preset } from '../skills/build/design/presets.ts';
import { readSite, siteFromSnapshot, sitePlanFor, siteText, snapshotSite, type SitePlan, type SiteReader, type SiteSlice, type SiteSnapshot } from '../skills/build/design/site.ts';
import { addSpend, forgetDesign, freeName, listDesigns, loadDesign, monthSpend, spendFile } from '../skills/build/design/store.ts';
import { siteGroups, type DesignAnswer, type DesignFile } from '../skills/build/design/answer.ts';
import { answerOf, askOf, designDiff, diffText, keepFirst, listVersions, loadSite, nextRev, revOf, saveSite, saveVersion, useVersion, withoutDesign } from '../skills/build/design/versions.ts';

export const DESIGN_HELP = '<words> | at <waypoint|x y z> <words> | change <name> <words> | from <preset> [at <place>] [<words>] | versions <name> | use <name> v<n> | list | forget <name> | presets | cost (Claude designs a build for where you stand; !build design <name> builds it)';

/** "only what you carry", "using only the block types in your inventory": the carried counts are the limit. */
export const CARRIED_ONLY_RE = /\b(only|just)\b[^.]*\b(inventory|carry|carrying|carried|on you|you have|you've got)\b/i;
/**
 * Blocks a minute a design's build is told at (`about 12 min to build`): the builder's measured runs in docs/build.md
 * place 40 to 150, the walks and the scaffold included; what it must get first comes on top.
 */
export const DESIGN_BLOCKS_PER_MIN = 60;
/** The reply's level: the end line of a job (chat/levels.ts). */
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
  /** A structure file of this name is in a build folder (a design's name never shadows one). */
  taken(name: string): boolean;
  /** The presets a design may start from (presets.ts shippedPresets). */
  presets(): ReadonlyMap<string, Preset>;
  now(): number;
  schema?: BlockSchema | undefined;
}

/** What a design call in flight is (the panel's progress line). */
export interface DesignBusy {
  kind: 'new' | 'change' | 'from';
  /** The design changed (`change`) or the preset started from (`from`). */
  name?: string;
  words: string;
  t0: number;
  /** The call's round (0 the first; 1 and 2 the repair rounds). */
  round: number;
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
  /** `from`: the preset the copy starts from. */
  basedOn?: string;
}

const tasks = new WeakMap<object, DesignCommand>();

/** The `!design` of a running task (the panel's Designs screen reads it). */
export function designCommandOf(task: object): DesignCommand | undefined {
  return tasks.get(task);
}

/** `!design`'s state: the design in flight, the last one's end, the changes the panel hears about. */
export class DesignCommand {
  private busy: DesignBusy | undefined;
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

  run(c: { sender: Sender; args: readonly string[]; reply: (m: string, tag?: TagLike) => void }): Promise<void> | void {
    const a = (c.args[0] ?? '').toLowerCase();
    if (c.args.length === 0) return c.reply(`usage: !design ${DESIGN_HELP}`);
    if (a === 'list' && c.args.length === 1) return this.list(c.reply);
    if (a === 'forget' && c.args.length === 2) return this.forget((c.args[1] ?? '').toLowerCase(), c.reply);
    if (a === 'cost' && c.args.length === 1) return c.reply(this.costLine());
    if (a === 'presets' && c.args.length === 1) {
      for (const l of fit([presetsLine(this.h.presets())])) c.reply(l);
      return;
    }
    if (a === 'versions' && c.args.length === 2) return this.versions((c.args[1] ?? '').toLowerCase(), c.reply);
    if (a === 'use' && c.args.length === 3) return this.use((c.args[1] ?? '').toLowerCase(), c.args[2] ?? '', c.reply);
    if (a === 'change' && c.args.length >= 3) return this.change(c, (c.args[1] ?? '').toLowerCase(), c.args.slice(2).join(' ').trim());
    if (a === 'from' && c.args.length >= 2) return this.fromPreset(c, (c.args[1] ?? '').toLowerCase(), c.args.slice(2));
    if (['change', 'versions', 'use', 'from'].includes(a)) return c.reply(`usage: !design ${a} ${USAGE[a]}`);
    return this.design(c);
  }

  private file(): string | undefined {
    return this.h.dir ? spendFile(this.h.dir) : undefined;
  }

  costLine(): string {
    const f = this.file();
    if (!f) return 'design: needs the config folder (not with --no-config)';
    const m = monthSpend(f, this.h.now());
    return `designs this month: ${usdText(m.usd)} in ${m.calls} call${m.calls === 1 ? '' : 's'} of the ${usdText(this.h.config.monthlyUsd)} budget (design.monthlyUsd)`;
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
    if (this.busy) return `design: one at a time (designing "${short(this.busy.words)}" for ${Math.round((this.h.now() - this.busy.t0) / 1000)} s)`;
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
    const no = this.refuse();
    if (no) return c.reply(no);
    const dir = this.h.dir!;
    const cur = loadDesign(dir, name);
    if (!cur) return c.reply(`design: no design ${name} (!design list)`);
    const mats = this.materials(words);
    if (typeof mats === 'string') return c.reply(mats);
    let slice: SiteSlice;
    let snap: SiteSnapshot | undefined;
    let sliceRef: string | undefined;
    const kept = loadSite(dir, name, cur.slice);
    if (kept) {
      slice = siteFromSnapshot(kept);
      sliceRef = cur.slice;
    } else {
      // a design made before versions keeps no site: read it again round the design, its own blocks as air
      const world = this.h.world();
      if (!world) return c.reply('design: needs a task with a world and the builder');
      const centre = { x: Math.floor(cur.at[0] + cur.size[0] / 2), y: cur.asked.y, z: Math.floor(cur.at[2] + cur.size[2] / 2) };
      const facing = (['north', 'south', 'east', 'west'] as const).find((f) => f === cur.asked.facing) ?? 'south';
      const site = this.site(centre, facing, sitePlanFor(cur.request), true, withoutDesign(world, cur));
      if (typeof site === 'string') return c.reply(site === 'design: the site is not loaded (I must be near it)' ? `design: ${name} was made before designs kept their site, and its site is not loaded: I must be near it` : site);
      slice = site.slice;
      snap = site.snap;
    }
    const presets = this.h.presets();
    const current = expandPreset(answerOf(cur, slice.origin), presets);
    const request = changeText(siteText(slice), JSON.stringify(current), { name, rev: revOf(cur), about: cur.about, words });
    c.reply(`designing v${nextRevOf(dir, name)} of ${name}: "${short(words)}" (about a minute or more; it comes in a later line)`);
    return this.start({ kind: 'change', name, words, slice, snap, ...(sliceRef ? { sliceRef } : {}), feet: { x: cur.asked.x, y: cur.asked.y, z: cur.asked.z }, materials: mats.text, request, carried: mats.carried, carriedOnly: mats.carriedOnly, base: cur }, c.reply);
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
    const structure = JSON.stringify({ layers: t.layers, legend: t.legend, ...(t.clear.length ? { clear: t.clear } : {}) });
    const request = fromPresetText(siteText(site.slice), p.name, structure, { about: p.about, words });
    c.reply(`designing from ${p.name}${words ? `: "${short(words)}"` : ''} (about a minute or more; the design comes in a later line)`);
    return this.start({ kind: 'from', name: p.name, words: words || `the preset ${p.name} as it is`, slice: site.slice, snap: site.snap, feet: where.feet, materials: mats.text, request, carried: mats.carried, carriedOnly: mats.carriedOnly, basedOn: p.name }, c.reply);
  }

  private start(job: Job, reply: (m: string, tag?: TagLike) => void): Promise<void> {
    this.busy = { kind: job.kind, ...(job.name ? { name: job.name } : {}), words: job.words, t0: this.h.now(), round: 0 };
    this.changed();
    return this.finish(job, reply).finally(() => {
      this.busy = undefined;
      this.changed();
    });
  }

  private async finish(job: Job, reply: (m: string, tag?: TagLike) => void): Promise<void> {
    const cfg = this.h.config;
    const dir = this.h.dir!;
    const spent = this.file()!;
    const schema = this.h.schema ?? blockSchema();
    const presets = this.h.presets();
    const key = this.h.key();
    const said: string[] = [];
    const say = (lines: readonly string[], ok = false, usd = 0, saved?: { name: string; rev: number }) => {
      for (const l of fit(lines)) {
        reply(l, RESULT);
        said.push(l);
      }
      this.ended = { at: this.h.now(), ok, kind: job.kind, ...(saved ? { name: saved.name, rev: saved.rev } : job.kind === 'change' && job.name ? { name: job.name } : {}), line: said.join(' ').slice(0, 600), usd };
    };
    if (key.state !== 'set') return say(['design: no Claude API key']);
    let out: DesignOutcome;
    try {
      out = await runDesigner(job.materials, job.request, {
        call: (r: DesignRequest): Promise<DesignCall> => callDesign(r, { key: key.key, keySource: key.source, ...(this.h.fetch ? { fetch: this.h.fetch } : {}), log: this.h.log, now: () => this.h.now() }),
        check: (p) =>
          checkDesign(p, {
            slice: job.slice,
            schema,
            bill: (need) => (job.carriedOnly ? carriedShort(need, job.carried) : billShort(this.h.bill(Object.fromEntries(need)))),
          }),
        system: designSystem(presets),
        presets,
        origin: job.slice.origin,
        spent: (usd) => {
          try {
            addSpend(spent, usd, this.h.now());
          } catch (e) {
            this.h.log.warn(`design: the spend was not written: ${e instanceof Error ? e.message : String(e)}`);
          }
        },
        mayCall: () => monthSpend(spent, this.h.now()).usd < cfg.monthlyUsd,
        onRound: (round) => {
          if (this.busy) {
            this.busy.round = round;
            this.changed();
          }
        },
        model: cfg.model,
        effort: cfg.effort,
        maxTokens: cfg.maxTokens,
        timeoutMs: cfg.timeoutMs,
        log: this.h.log,
      });
    } catch (e) {
      return say([`design: ${e instanceof Error ? e.message : String(e)}`]);
    }
    const cost = `${usdText(out.usd)}${out.estimated ? ' (estimated)' : ''}`;
    const by = 'fallback' in out && out.fallback ? `; answered by ${out.fallback} (the server's fallback)` : '';
    this.h.log.info(`design: ${job.kind} "${short(job.words, 80)}": ${out.kind} after ${out.calls} call${out.calls === 1 ? '' : 's'}, ${cost}${by}`);
    const what = job.kind === 'change' ? `the change to ${job.name}` : 'design';
    switch (out.kind) {
      case 'error':
        return say([`design: ${out.message}${out.usd > 0 ? ` (${cost})` : ''}`], false, out.usd);
      case 'refused':
        return say([`design: the model declined this request${out.category ? ` (${out.category})` : ''}; nothing saved (${cost}${by})`], false, out.usd);
      case 'cut':
        return say([`design: the answer was cut off at ${out.maxTokens} tokens; nothing saved (${cost}): ask for something smaller`], false, out.usd);
      case 'failed':
        return say([`design: no buildable ${what === 'design' ? 'design' : `version (${what})`} after ${out.calls} round${out.calls === 1 ? '' : 's'} (${cost}${by})${out.why ? `: ${out.why}` : ''}; what was wrong: ${out.errors.slice(0, 3).join('; ')}`], false, out.usd);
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
      asked: base ? base.asked : { x: job.feet.x, y: job.feet.y, z: job.feet.z, facing: job.slice.facing, ...(this.h.dimension() !== undefined ? { dimension: this.h.dimension() } : {}) },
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
    };
    try {
      if (base) keepFirst(dir, name);
      saveVersion(dir, file);
    } catch (e) {
      return say([`design: ${name} was not saved: ${e instanceof Error ? e.message : String(e)} (${cost})`], false, out.usd);
    }
    this.changed();
    const mins = Math.max(1, Math.round((file.blocks + file.siteBlocks + file.digs.length) / DESIGN_BLOCKS_PER_MIN));
    const work = [file.siteBlocks ? `${file.siteBlocks} of site work` : '', file.digs.length ? `${plural(file.digs.length, 'cell')} dug` : ''].filter(Boolean).join(', ');
    const rounds = out.repairs ? ` (${out.repairs + 1} rounds)` : '';
    const from = file.preset ? ` (preset ${file.preset}${file.repeat ? ` x${file.repeat}` : ''})` : file.basedOn && !base ? ` (from the preset ${file.basedOn})` : '';
    const bill = billSummary(out.result.need, job.carriedOnly ? undefined : this.h.bill(Object.fromEntries(out.result.need)));
    if (base) {
      const changed = diffText(designDiff(base, file)) || 'no block changed';
      say(
        [
          `design ${name} v${rev} (from v${revOf(base)}): ${out.answer.about}`,
          `${changed}; ${file.size.join('x')} at ${file.at.join(' ')}, ${file.blocks} blocks${work ? ` + ${work}` : ''}; ${bill}; about ${mins} min to build`,
          `cost ${cost}${rounds}${by}; !build design ${name} builds it, !design use ${name} v${revOf(base)} goes back${out.result.notes.length ? ` (${out.result.notes.join('; ')})` : ''}`,
        ],
        true,
        out.usd,
        { name, rev },
      );
      return;
    }
    say(
      [
        `design ${name}${from}: ${out.answer.about}`,
        `${file.size.join('x')} at ${file.at.join(' ')}, ${file.blocks} blocks${work ? ` + ${work}` : ''}; ${bill}; about ${mins} min to build`,
        `cost ${cost}${rounds}${by}; !build design ${name} builds it${out.result.notes.length ? ` (${out.result.notes.join('; ')})` : ''}`,
      ],
      true,
      out.usd,
      { name, rev },
    );
  }
}

const USAGE: Record<string, string> = {
  change: '<name> <words> (the next version of a design: !design change oak_cottage add a chimney)',
  versions: '<name>',
  use: '<name> v<n> (!design versions <name> lists them)',
  from: '<preset> [at <waypoint|x y z>] [<words>] (!design presets lists them)',
};

const nextRevOf = (dir: string, name: string): number => nextRev(dir, name);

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
    taken: (n) => shippedPresets().has(n) || dirs.filter((x) => x !== dir).some((x) => STRUCTURE_EXTENSIONS.some(([e]) => existsSync(join(x, `${n}${e}`)))),
    presets: () => shippedPresets(),
    now: () => Date.now(),
  };
}

/** Registers `!design` (after `!build`: it reads the builder). */
export function registerDesignCommands(d: CommandDeps, values: Readonly<Record<string, unknown>> = {}): DesignCommand {
  const host = hostOf(d, values);
  const c = new DesignCommand(host);
  tasks.set(d.task, c);
  d.log.info(`design: !design ready (${host.dir ? `designs in ${host.dir}, model ${host.config.model}` : 'off: no config folder'})`);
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
