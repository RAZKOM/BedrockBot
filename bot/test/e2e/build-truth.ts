// Helpers for the builder e2e tests (docs/build.md) against bds-build (udp/19200,
// flat world, DIFFICULTY peaceful, truth pack with truth:blocksdiff; docker/compose.build.yml). Each
// test file runs the real afk task (tasks/registry.ts, wired by tasks/context.ts like the CLI) on its
// own connection with a unique name, waypoints and settings in memory (--no-config), structure files
// from its own temporary folder, in its own random area, and removes what it built at the end.
//
// Env: BUILD_BDS_HOST (127.0.0.1), BUILD_BDS_PORT (19200), BUILD_BDS_CONTAINER (bds-build); game version
// and transport from env.ts (BOT_VERSION, BDS_TRANSPORT); BUILD_VERBOSE=1 logs the bot's lines; BUILD_LIVE_NAV=1 walks
// with the owner's live settings (allowBreak, allowPlace, digPenalty 500) where the test sets none of them.
import { randomInt } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chat, parseOwners } from '../../src/chat/chat.ts';
import { registerBuiltinCommands } from '../../src/chat/commands.ts';
import { buildControllerOf, type BuildController } from '../../src/chat/commands-build.ts';
import { RuntimeSettings, SETTINGS_VALUE_KEY } from '../../src/config/settings.ts';
import { Connection } from '../../src/connection/connection.ts';
import { Metrics } from '../../src/connection/metrics.ts';
import type { ConnectTarget, Vec3 } from '../../src/connection/types.ts';
import { createLogger, silentLogger } from '../../src/log.ts';
import { attachCoarseLayer } from '../../src/skills/coarse/index.ts';
import type { Corridor, PlanRequest } from '../../src/skills/coarse/types.ts';
import type { CommonTaskOptions } from '../../src/tasks/base.ts';
import { buildTaskContext, type BuiltContext } from '../../src/tasks/context.ts';
import type { ProcessManager } from '../../src/tasks/process/manager.ts';
import { afkTask, type WalkingTask } from '../../src/tasks/registry.ts';
import { openWorldCache } from '../../src/world/cache/index.ts';
import { bdsTarget, E2E_VERSION } from './env.ts';
import { PveTruth } from './pve-truth.ts';
import { consoleCommand } from './skills-truth.ts';

export const E2E = process.env.BDS_E2E === '1';
export const BUILD_HOST = process.env.BUILD_BDS_HOST ?? '127.0.0.1';
export const BUILD_PORT = Number(process.env.BUILD_BDS_PORT ?? 19200);
export const BUILD_CONTAINER = process.env.BUILD_BDS_CONTAINER ?? 'bds-build';
export const BUILD_TARGET: ConnectTarget = bdsTarget(BUILD_HOST, BUILD_PORT);
export const VERBOSE = process.env.BUILD_VERBOSE === '1';
/** Flat world: grass top at y = -61, feet at -60. */
export const FEET_Y = -60;

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const hdist = (a: Vec3, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);

export function uniqueName(prefix: string): string {
  return `${prefix.slice(0, 9)}${Math.random().toString(36).slice(2, 8)}`;
}

/** This run's private area: a cell of a 256-block grid starting at x, z = 36864 (8 x 8 cells). */
export function privateArea(): { x: number; z: number; cell: number } {
  const cell = randomInt(64);
  return { cell, x: 36864 + 256 * (cell % 8) + 128, z: 36864 + 256 * Math.floor(cell / 8) + 128 };
}

export function buildCmd(...words: string[]): Promise<void> {
  return consoleCommand(BUILD_CONTAINER, ...words);
}

/** Peaceful, frozen clock at noon, no weather, no natural spawns, block drops on. */
export async function prepareServer(): Promise<void> {
  for (const c of [
    ['difficulty', 'peaceful'],
    ['gamerule', 'dodaylightcycle', 'false'],
    ['gamerule', 'doweathercycle', 'false'],
    ['gamerule', 'domobspawning', 'false'],
    ['gamerule', 'dotiledrops', 'true'],
    ['time', 'set', 'noon'],
    ['weather', 'clear'],
  ]) {
    await buildCmd(...c);
  }
}

export interface Diff {
  count: number;
  diffs: number;
  first: { x: number; y: number; z: number; expected: string; actual: string }[];
  actual: Record<string, number>;
}

/** truth:* for the builder (packs/truth/src/build.ts) on top of the PvE commands. */
export class BuildTruth extends PveTruth {
  /**
   * truth:blocksdiff over the box min..max against `expected(cell)` (a block id, `air`, or `*` for any),
   * sent as palette + runs in the canonical order (y, then z, then x innermost).
   */
  blocksDiff(min: Vec3, max: Vec3, expected: (c: Vec3) => string): Promise<Diff> {
    const palette: string[] = [];
    const runs: [number, number][] = [];
    for (let y = min.y; y <= max.y; y++) {
      for (let z = min.z; z <= max.z; z++) {
        for (let x = min.x; x <= max.x; x++) {
          const n = expected({ x, y, z });
          let i = palette.indexOf(n);
          if (i < 0) i = palette.push(n) - 1;
          const last = runs[runs.length - 1];
          if (last?.[0] === i) last[1]++;
          else runs.push([i, 1]);
        }
      }
    }
    return this.ok<Diff>('blocksdiff', [min.x, min.y, min.z, max.x, max.y, max.z, palette.join(','), runs.map(([i, n]) => `${i}*${n}`).join(',')], 20_000);
  }

  async counts(name: string): Promise<Record<string, number>> {
    const inv = await this.ok<{ counts: Record<string, number> }>('inv', [name]);
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(inv.counts)) out[k.replace(/^minecraft:/, '')] = v;
    return out;
  }
}

export interface BuildBot {
  name: string;
  conn: Connection;
  chat: Chat;
  task: WalkingTask;
  processes: ProcessManager;
  settings: RuntimeSettings;
  built: BuiltContext;
  truth: BuildTruth;
  build: BuildController;
  /** The bot's chat lines (its replies), newest last. */
  said: string[];
  /** Log lines of the build scope, newest last. */
  logs: string[];
  /** Send a command as the console (an owner): `tell <bot> !...`. */
  command(text: string): Promise<void>;
  /** Wait for a reply (after `from` lines) that matches. */
  reply(match: (s: string) => boolean, from: number, timeoutMs?: number): Promise<string>;
  stop(): Promise<void>;
}

/** BUILD_LOG_FILE=<file>: every captured line appended to it as it comes (vitest holds a test's console until it ends). */
const LOG_FILE = process.env.BUILD_LOG_FILE;

function capture(scope: string, into: string[]) {
  const base = VERBOSE ? createLogger('info', scope) : silentLogger;
  const keep = (lvl: string) => (msg: string) => {
    into.push(`${scope} ${lvl} ${msg}`);
    if (LOG_FILE) appendFileSync(LOG_FILE, `${new Date().toISOString()} ${scope} ${lvl} ${msg}\n`);
  };
  return {
    ...base,
    debug: (m: string) => base.debug(m),
    info: (m: string) => {
      keep('info')(m);
      base.info(m);
    },
    warn: (m: string) => {
      keep('warn')(m);
      base.warn(m);
    },
    error: (m: string) => {
      keep('error')(m);
      base.error(m);
    },
  };
}

/** more for a bot: its name (a restart reconnects as the same player), CLI values, settings set before it connects. */
export interface BuildBotExtra {
  name?: string;
  values?: Record<string, unknown>;
  settings?: Record<string, boolean | number | string>;
  /** Called with the bot's context before it connects (a world cache attached, as the CLI does). */
  attach?: (built: BuiltContext) => void;
  /**
   * put the bot here as soon as it has spawned (a server keeps a returning player where it left; the test
   * server's offline players come back at the world spawn).
   */
  at?: Vec3;
  /** reconnect after a kick or a drop (a short backoff); off by default, as before. */
  reconnect?: boolean;
  /** Track B30: the chunk radius the bot asks for (the connection's default, 10, when absent). */
  viewDistance?: number;
}

/** Connect a bot running the afk task (walking on), wired like the CLI (index.ts). */
export async function startBuildBot(prefix: string, builds: string, options: Partial<CommonTaskOptions> = {}, extra: BuildBotExtra = {}): Promise<BuildBot> {
  const name = extra.name ?? uniqueName(prefix);
  const log = VERBOSE ? createLogger('info', name) : silentLogger;
  const conn = new Connection({ version: E2E_VERSION, username: name, logger: log, reconnect: extra.reconnect ? { baseMs: 1000, capMs: 4000, jitter: 0.2 } : false, ...(extra.viewDistance ? { viewDistance: extra.viewDistance } : {}) });
  const metrics = new Metrics();
  metrics.attach(conn);
  const chat = new Chat(conn, { log, owners: parseOwners([]), maxReplies: 50 });
  const common: CommonTaskOptions = { nudgeIntervalS: 240, heartbeat: false, home: undefined, shelter: undefined, walk: true, respawnDelayMs: 1000, ...options };
  const settings = new RuntimeSettings();
  for (const [k, v] of Object.entries(extra.settings ?? {})) settings.set(k as Parameters<RuntimeSettings['set']>[0], v);
  if (process.env.BUILD_LIVE_NAV === '1') for (const [k, v] of [['allowBreak', true], ['allowPlace', true], ['digPenalty', 500]] as const) if (!(k in (extra.settings ?? {}))) settings.set(k, v);
  const logs: string[] = [];
  const ref: { task?: WalkingTask } = {};
  const built = buildTaskContext({
    name: 'afk',
    conn,
    metrics,
    chat,
    version: E2E_VERSION,
    options: common,
    // --no-config: waypoints and settings in memory only; structure files from the test's own folder
    values: { 'no-config': true, builds, [SETTINGS_VALUE_KEY]: settings, ...extra.values },
    logger: (scope) => capture(`${name}:${scope}`, logs),
    position: () => ref.task?.position(),
  });
  const t = afkTask.create(built.ctx) as WalkingTask;
  ref.task = t;
  if (!t.pve || !t.processes) throw new Error('afk task without walking');
  const build = buildControllerOf(t);
  if (!build) throw new Error('no !build on the afk task');
  registerBuiltinCommands(chat, {
    conn,
    metrics,
    position: () => t.position(),
    extraStatus: () => t.statusLine?.() ?? { task: 'afk' },
    extraLines: () => t.processLines?.() ?? [],
    quit: () => undefined,
  });
  metrics.provide(() => ({ taskStatus: t.status() }));
  const truth = new BuildTruth(conn, BUILD_CONTAINER);
  const said: string[] = [];
  conn.on('text', (p) => {
    if ((p.source_name ?? '').startsWith(name)) said.push(p.message);
  });
  // BUILD_COARSE=1: a world cache in a temp folder and the coarse layer, as src/index.ts wires them on the live bot, so
  // walks over coarseMin ask for a corridor (docs/coarse.md); off by default (the build e2e walked without one)
  const coarse = process.env.BUILD_COARSE === '1' && built.mobility ? (() => {
    const w = built.mobility.world;
    const dir = mkdtempSync(join(tmpdir(), 'build-cache-'));
    const cache = openWorldCache(w, { root: dir, server: `build-${name}`, logger: capture(`${name}:cache`, logs) });
    const clog = capture(`${name}:coarse`, logs);
    const layer = attachCoarseLayer(w, { logger: clog });
    if (layer) {
      // each corridor's kind, status and waypoints in the log (the test reads where the walks were routed)
      // planGround is TV1's (coarse/ground.ts): absent on a tree before it, then only the volume graph's corridors
      const l = layer.layer as typeof layer.layer & { planGround?: (req: PlanRequest) => Promise<Corridor> };
      const routed = (kind: string, c: Corridor): Corridor => {
        clog.info(`corridor ${kind} ${c.status}: ${c.legs.flatMap((g) => g.waypoints).map((q) => `${Math.floor(q.x)} ${Math.floor(q.y)} ${Math.floor(q.z)}`).join(' | ')}`);
        return c;
      };
      const plan = l.plan.bind(l);
      l.plan = async (req) => routed('volume', await plan(req));
      const ground = l.planGround?.bind(l);
      if (ground) l.planGround = async (req) => routed('ground', await ground(req));
      built.mobility.skills.nav.attachCoarse(l, { minBlocks: () => Number(settings.get('coarseMin')) });
    }
    return { cache, layer, dir };
  })() : undefined;
  await t.start();
  chat.start();
  extra.attach?.(built);
  await conn.connect(BUILD_TARGET);
  const mob = built.mobility!;
  if (extra.at) {
    await truth.tp(name, extra.at, 0, 0);
    const t0 = Date.now();
    while (Date.now() - t0 < 10_000 && !(t.position() && hdist(t.position()!, extra.at) < 0.05)) await sleep(50);
  }
  // (a circle of that radius holds the square of a small chunk radius, as craft-truth's)
  await mob.world.waitForChunks(extra.viewDistance ? Math.max(1, Math.min(4, Math.floor((extra.viewDistance - 1) / Math.SQRT2))) : 4, { ...(extra.at ? { center: extra.at } : {}), timeoutMs: 30_000 });
  await mob.loop.waitTicks(10);
  return {
    name,
    conn,
    chat,
    task: t,
    processes: t.processes,
    settings,
    built,
    truth,
    build,
    said,
    logs,
    command: (text) => buildCmd('tell', name, ...text.split(' ')),
    reply: (match, from, timeoutMs = 10_000) => until(() => said.slice(from).find(match), timeoutMs, `reply after line ${from} (said: ${said.slice(from).join(' | ')})`, 50),
    stop: async () => {
      t.stop();
      built.stop();
      coarse?.layer?.detach();
      coarse?.cache.close();
      if (coarse) rmSync(coarse.dir, { recursive: true, force: true, maxRetries: 3 });
      chat.stop();
      await conn.disconnectAndFlush('test done');
    },
  };
}

/** Teleport the bot (truth:tp) and wait until its input loop adopted the position and chunks loaded. */
export async function teleport(bot: BuildBot, feet: Vec3): Promise<void> {
  const mob = bot.built.mobility!;
  await bot.truth.tp(bot.name, feet, 0, 0);
  const t0 = Date.now();
  while (Date.now() - t0 < 10_000) {
    const p = bot.task.position();
    if (p && hdist(p, feet) < 0.05) break;
    await sleep(50);
  }
  await mob.loop.waitTicks(20);
  await mob.world.waitForChunks(3, { center: feet, timeoutMs: 20_000 });
}

/** A truth command, retried while its chunks are not loaded yet. */
export async function truthLoaded<T = Record<string, unknown>>(truth: PveTruth, cmd: string, args: (string | number)[], timeoutMs = 20_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await truth.cmd<T>(cmd, args, 30_000);
    if (r.ok) return r.data;
    if (r.reason !== 'unloaded_chunk' || Date.now() - t0 > timeoutMs) throw new Error(`truth:${cmd} ${args.join(' ')} failed: ${r.reason} ${JSON.stringify(r.data)}`);
    await sleep(300);
  }
}

/** Flat floor (dirt below, grass on top) and air above in a box around `c` (radius r, height h). */
export async function clearArea(truth: PveTruth, c: { x: number; z: number }, r: number, h = 10): Promise<void> {
  await truthLoaded(truth, 'fill', [c.x - r, FEET_Y - 3, c.z - r, c.x + r, FEET_Y - 2, c.z + r, 'dirt']);
  await truthLoaded(truth, 'fill', [c.x - r, FEET_Y - 1, c.z - r, c.x + r, FEET_Y - 1, c.z + r, 'grass_block']);
  await truthLoaded(truth, 'fill', [c.x - r, FEET_Y, c.z - r, c.x + r, FEET_Y + h, c.z + r, 'air']);
}

/** Wait until the bot stands still on the ground, then its feet. */
export async function settled(bot: BuildBot): Promise<Vec3> {
  const mob = bot.built.mobility!;
  for (let i = 0; i < 60 && !mob.loop.state.onGround; i++) await mob.loop.waitTicks(1);
  return { ...mob.loop.state.pos };
}

/**
 * Track B22: falls and health lost while a build runs, read every 50 ms from the bot's own state: a drop is a landing
 * more than 3 below where the bot last stood on the ground (a fall that costs health), `hp` the health lost by drops of
 * the health (peaceful: falls, a hit), `deaths` the respawns. `stop()` ends the watch and gives the counts.
 */
export function watchFalls(bot: BuildBot): { stop(): { falls: number; deepest: number; hpLost: number; hits: number; deaths: number; list: string[] } } {
  const mob = bot.built.mobility!;
  const pve = bot.task.pve!;
  let lastGround: number | undefined;
  let lastHp = pve.health();
  let falls = 0;
  let deepest = 0;
  let hpLost = 0;
  let hits = 0;
  const deaths0 = bot.built.respawn?.deaths ?? 0;
  const list: string[] = [];
  const t = setInterval(() => {
    const s = mob.loop.state;
    const hp = pve.health();
    if (hp < lastHp && hp > 0) {
      hpLost += lastHp - hp;
      hits++;
      if (list.length < 20) list.push(`hp ${lastHp}->${hp} at ${s.pos.x.toFixed(1)} ${s.pos.y.toFixed(1)} ${s.pos.z.toFixed(1)}`);
    }
    lastHp = hp;
    if (s.onGround) {
      if (lastGround !== undefined) {
        const d = lastGround - s.pos.y;
        if (d > 3.2) {
          falls++;
          deepest = Math.max(deepest, d);
          if (list.length < 20) list.push(`drop ${d.toFixed(1)} to ${s.pos.x.toFixed(1)} ${s.pos.y.toFixed(1)} ${s.pos.z.toFixed(1)}`);
        }
      }
      lastGround = s.pos.y;
    }
  }, 50);
  return {
    stop: () => {
      clearInterval(t);
      return { falls, deepest, hpLost, hits, deaths: (bot.built.respawn?.deaths ?? 0) - deaths0, list };
    },
  };
}

/** Poll `fn` until it returns a value or `timeoutMs` passes. */
export async function until<T>(fn: () => T | undefined | Promise<T | undefined>, timeoutMs: number, what: string, everyMs = 250): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(everyMs);
  }
}
