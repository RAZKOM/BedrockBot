// `!design`: Claude designs a structure for a site from the owner's words; the builder builds it (docs/build.md
// "Design", docs/dev/design.md, decision 0170).
//
//   !design <words>                       a design for where the owner stands, its front facing them
//   !design at <waypoint|x y z> <words>   ... round a waypoint or a cell (from Discord or the panel: no one stands there)
//   !design list                          the saved designs
//   !design forget <name>                 removes one
//   !design presets                       the preset builds that ship with the bot (!build preset <name> builds one)
//   !design cost                          this month's spend against design.monthlyUsd
//
// The owner's alone (chat/roles.ts: each design is a paid call). One design at a time; the call runs beside whatever the
// bot does (no process: the body is not held), so `!design` answers `designing ...` at once and the design later.
// A design is two parts (decision 0170): the structure (a preset, or a new one) and the site work that fits it into the
// terrain. Nothing is built: the reply names `!build design <name>`, which digs what both parts dig, builds the site
// work, then the structure.
//
// The answer text is data: it is parsed and checked (skills/build/design/check.ts), and only the checked structure is
// ever saved and built.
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
import { DESIGN_KINDS, designSystem, materialsText, requestText } from '../skills/build/design/prompt.ts';
import { shippedPresets, type Preset } from '../skills/build/design/presets.ts';
import { readSite, sitePlanFor, siteText, type SiteReader, type SiteSlice } from '../skills/build/design/site.ts';
import { addSpend, forgetDesign, freeName, listDesigns, monthSpend, saveDesign, spendFile } from '../skills/build/design/store.ts';
import { siteGroups, type DesignFile } from '../skills/build/design/answer.ts';

export const DESIGN_HELP = '<words> | at <waypoint|x y z> <words> | list | forget <name> | presets | cost (Claude designs a build for where you stand; !build design <name> builds it)';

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

interface Busy {
  words: string;
  t0: number;
}

/** `!design`'s state: the design in flight. */
export class DesignCommand {
  private busy: Busy | undefined;
  private readonly h: DesignHost;

  constructor(h: DesignHost) {
    this.h = h;
  }

  /** The design in flight (tests). */
  get running(): boolean {
    return this.busy !== undefined;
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
    const items = all.map((d) => `${d.name} (${d.preset ? `${d.preset}${d.repeat ? ` x${d.repeat}` : ''}, ` : ''}${d.size.join('x')}, ${d.blocks + d.siteBlocks} blocks${d.digs.length ? `, ${d.digs.length} dug` : ''})`);
    for (const l of fit([`designs (${all.length}, newest first; !build design <name> builds one): ${items.join(', ')}`])) reply(l);
  }

  private forget(name: string, reply: (m: string) => void): void {
    if (!this.h.dir) return reply('design: needs the config folder (not with --no-config)');
    reply(forgetDesign(this.h.dir, name) ? `design ${name} forgotten` : `no design ${name} (!design list)`);
  }

  /** `!design [at <place>] <words>`: the site read, the call made, the answer checked and saved. */
  private design(c: { sender: Sender; args: readonly string[]; reply: (m: string, tag?: TagLike) => void }): Promise<void> | void {
    const reply = c.reply;
    if (this.busy) return reply(`design: one at a time (designing "${short(this.busy.words)}" for ${Math.round((this.h.now() - this.busy.t0) / 1000)} s)`);
    const dir = this.h.dir;
    const spent = this.file();
    if (!dir || !spent) return reply('design: needs the config folder (not with --no-config)');
    const key = this.h.key();
    if (key.state !== 'set') return reply(key.state === 'unset' ? 'design: no Claude API key: put it in ANTHROPIC_API_KEY or anthropic-api.key in the config folder (docs/natural-language.md "Setup with the Claude API")' : `design: the Claude API key is refused (${keyPlace(key.source)}: ${key.why})`);
    const month = monthSpend(spent, this.h.now());
    if (month.usd >= this.h.config.monthlyUsd) return reply(`design: this month's designs cost ${usdText(month.usd)} of the ${usdText(this.h.config.monthlyUsd)} budget (design.monthlyUsd): no more this month`);
    // the site
    let args = [...c.args];
    let feet: Cell | undefined;
    let facing: Cardinal = 'south';
    let centred = false;
    const asker = this.h.asker(c.sender);
    if (asker) facing = viewCardinal(asker.yaw);
    if ((args[0] ?? '').toLowerCase() === 'at') {
      const xyz = args.slice(1, 4).map(Number);
      if (args.length >= 5 && xyz.every((v) => Number.isFinite(v))) {
        feet = { x: Math.floor(xyz[0]!), y: Math.floor(xyz[1]!), z: Math.floor(xyz[2]!) };
        args = args.slice(4);
      } else {
        const w = this.h.waypoint(args[1] ?? '');
        if (!w || args.length < 3) return reply(`design: usage: !design at <waypoint|x y z> <words>${w ? '' : args[1] ? ` (no waypoint ${args[1]})` : ''}`);
        feet = { x: Math.floor(w.x), y: Math.floor(w.y), z: Math.floor(w.z) };
        args = args.slice(2);
      }
      centred = true;
    } else if (asker) feet = { x: Math.floor(asker.pos.x), y: Math.floor(asker.pos.y), z: Math.floor(asker.pos.z) };
    else return reply('design: where? stand near me in the game, or say !design at <waypoint|x y z> <words>');
    const words = args.join(' ').trim();
    if (!words) return reply(`usage: !design ${DESIGN_HELP}`);
    const world = this.h.world();
    const stock = this.h.stock();
    if (!world || !stock) return reply('design: needs a task with a world and the builder');
    const plan = sitePlanFor(words);
    const slice = readSite(world, feet, facing, plan, { centred });
    if (slice.unknown === slice.side * slice.side) return reply('design: the site is not loaded (I must be near it)');
    const schema = this.h.schema ?? blockSchema();
    const isBlock = (k: string): boolean => !schema || schema.has(blockId(k));
    const carriedOnly = CARRIED_ONLY_RE.test(words);
    const blocks = (m: Map<string, number>) => new Map([...m].filter(([k, n]) => n > 0 && isBlock(k) && !k.endsWith('shulker_box')));
    const carried = blocks(stock.carried);
    const home = blocks(stock.home);
    const canGet = carriedOnly ? [] : this.h.canGet(DESIGN_KINDS.filter((k) => isBlock(k) && !carried.has(k) && !home.has(k)));
    const materials = materialsText({ carried, home, canGet, carriedOnly });
    const request = requestText(siteText(slice), words);
    const presets = this.h.presets();
    this.busy = { words, t0: this.h.now() };
    reply(`designing "${short(words)}" (about a minute or more; the design comes in a later line)`);
    return this.finish(words, slice, feet, materials, request, { key: key.key, keySource: key.source, carried, carriedOnly, schema, spent, presets }, reply).finally(() => {
      this.busy = undefined;
    });
  }

  private async finish(
    words: string,
    slice: SiteSlice,
    feet: Cell,
    materials: string,
    request: string,
    o: { key: string; keySource: 'env' | 'file'; carried: Map<string, number>; carriedOnly: boolean; schema: BlockSchema | undefined; spent: string; presets: ReadonlyMap<string, Preset> },
    reply: (m: string, tag?: TagLike) => void,
  ): Promise<void> {
    const cfg = this.h.config;
    const say = (lines: readonly string[]) => {
      for (const l of fit(lines)) reply(l, RESULT);
    };
    let out: DesignOutcome;
    try {
      out = await runDesigner(materials, request, {
        call: (r: DesignRequest): Promise<DesignCall> => callDesign(r, { key: o.key, keySource: o.keySource, ...(this.h.fetch ? { fetch: this.h.fetch } : {}), log: this.h.log, now: () => this.h.now() }),
        check: (p) =>
          checkDesign(p, {
            slice,
            schema: o.schema,
            bill: (need) => (o.carriedOnly ? carriedShort(need, o.carried) : billShort(this.h.bill(Object.fromEntries(need)))),
          }),
        system: designSystem(o.presets),
        presets: o.presets,
        origin: slice.origin,
        spent: (usd) => {
          try {
            addSpend(o.spent, usd, this.h.now());
          } catch (e) {
            this.h.log.warn(`design: the spend was not written: ${e instanceof Error ? e.message : String(e)}`);
          }
        },
        mayCall: () => monthSpend(o.spent, this.h.now()).usd < cfg.monthlyUsd,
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
    this.h.log.info(`design: "${short(words, 80)}": ${out.kind} after ${out.calls} call${out.calls === 1 ? '' : 's'}, ${cost}${by}`);
    switch (out.kind) {
      case 'error':
        return say([`design: ${out.message}${out.usd > 0 ? ` (${cost})` : ''}`]);
      case 'refused':
        return say([`design: the model declined this request${out.category ? ` (${out.category})` : ''}; nothing saved (${cost}${by})`]);
      case 'cut':
        return say([`design: the answer was cut off at ${out.maxTokens} tokens; nothing saved (${cost}): ask for something smaller`]);
      case 'failed':
        return say([`design: no buildable design after ${out.calls} round${out.calls === 1 ? '' : 's'} (${cost}${by})${out.why ? `: ${out.why}` : ''}; what was wrong: ${out.errors.slice(0, 3).join('; ')}`]);
      case 'ok':
        break;
    }
    const dir = this.h.dir!;
    const name = freeName(out.answer.name, (n) => this.h.taken(n) || existsSync(join(dir, `${n}.json`)));
    const p = out.placed;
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
      asked: { x: feet.x, y: feet.y, z: feet.z, facing: slice.facing, ...(this.h.dimension() !== undefined ? { dimension: this.h.dimension() } : {}) },
      request: words,
      model: out.model,
      usd: Math.round(out.usd * 10_000) / 10_000,
      created: new Date(this.h.now()).toISOString(),
      blocks: out.result.blocks,
      siteBlocks: out.result.site.length,
    };
    try {
      saveDesign(dir, file);
    } catch (e) {
      return say([`design: ${name} was not saved: ${e instanceof Error ? e.message : String(e)} (${cost})`]);
    }
    const mins = Math.max(1, Math.round((file.blocks + file.siteBlocks + file.digs.length) / DESIGN_BLOCKS_PER_MIN));
    const work = [file.siteBlocks ? `${file.siteBlocks} of site work` : '', file.digs.length ? `${plural(file.digs.length, 'cell')} dug` : ''].filter(Boolean).join(', ');
    const rounds = out.repairs ? ` (${out.repairs + 1} rounds)` : '';
    const from = file.preset ? ` (preset ${file.preset}${file.repeat ? ` x${file.repeat}` : ''})` : '';
    say([
      `design ${name}${from}: ${out.answer.about}`,
      `${file.size.join('x')} at ${file.at.join(' ')}, ${file.blocks} blocks${work ? ` + ${work}` : ''}; ${billSummary(out.result.need, o.carriedOnly ? undefined : this.h.bill(Object.fromEntries(out.result.need)))}; about ${mins} min to build`,
      `cost ${cost}${rounds}${by}; !build design ${name} builds it${out.result.notes.length ? ` (${out.result.notes.join('; ')})` : ''}`,
    ]);
  }
}

/** `presets (8; ...): starter_house (7x6x7, 180 blocks), ...`. */
export function presetsLine(presets: ReadonlyMap<string, Preset>): string {
  if (presets.size === 0) return 'no presets ship with this bot';
  const items = [...presets.values()].map((p) => `${p.name} (${p.size.join('x')}, ${Object.values(p.bill).reduce((a, b) => a + b, 0)} items${p.repeat ? ', repeats' : ''}${p.ground === 'buried' ? ', dug in' : ''})`);
  return `presets (${presets.size}; !build preset <name> [x y z] [rotation] builds one, !design may start from one): ${items.join(', ')}`;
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
