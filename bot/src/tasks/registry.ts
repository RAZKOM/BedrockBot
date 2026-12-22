// Task registry for the CLI (`bot --task <name>`). Each task is a `TaskDefinition` (tasks/base.ts).
// To add one: write `tasks/<name>.ts` exporting a TaskDefinition (or a factory) and register it, either
// here with `registerTask(...)` at the bottom, or from bot/src/index.ts's "task registrations" block.
//
// The afk task (with walking) runs every behaviour as a process of one ProcessManager
// (tasks/process/manager.ts, docs/processes.md): flee, guard, night shelter, the owner's commands
// (goto, follow, come, kill, gather) and the home return. The keepalive nudge stays outside it and
// waits while a process moves the bot. Runtime settings (`!set`, config/settings.ts) come from the CLI
// through `values.$settings`, or are created in memory.
import type { Chat } from '../chat/chat.ts';
import { isOwner } from '../chat/chat.ts';
import { AFK_OPTIONS } from '../config/cli-options.ts';
import { registerGatherCommands, registerProcessCommands, registerSettingsCommands, type StatusNow } from '../chat/commands.ts';
import { registerPveCommandsFor } from '../chat/commands-pve.ts';
import { registerSurvivalCommands, survivalKitOf } from '../chat/commands-survival.ts';
import { registerNavCommands } from '../chat/commands-nav.ts';
import { registerDeathNotice } from './death-notice.ts';
import { registerDanger } from './danger.ts';
import { registerJobAlerts } from './job-alerts.ts';
import { registerFarmCommands } from '../chat/commands-farm.ts';
import { registerFarmNewCommands } from '../chat/commands-farm-new.ts';
import { registerNlCommands } from '../chat/commands-nl.ts';
import { registerFoodCommands } from '../chat/commands-food.ts';
import { registerFishCommands } from '../chat/commands-fish.ts'; // Track FD1
import { registerGetCommands } from '../chat/commands-get.ts';
import { registerUxCommands } from '../chat/modes.ts';
import { registerBuildCommands } from '../chat/commands-build.ts';
import { registerDesignCommands } from '../chat/commands-design.ts'; // decision 0170: !design
import { registerHomeCommands } from '../chat/commands-home.ts';
import { registerExploreCommands } from '../chat/commands-explore.ts';
import { registerQuarryCommands } from '../chat/commands-quarry.ts';
import { registerPanelCommands } from '../chat/commands-panel.ts';
import { registerBringCommands } from '../chat/commands-bring.ts';
import { registerPortalCommands } from '../chat/commands-portal.ts';
import { registerFlyCommands } from '../chat/commands-fly.ts';
import { registerCraftCommands } from '../chat/commands-craft.ts';
import { registerKitCommands } from '../chat/commands-kit.ts';
import { registerMendCommands } from '../chat/commands-mend.ts';
import { registerSmeltCommands } from '../chat/commands-smelt.ts';
import { registerBedCommands } from '../chat/commands-bed.ts';
import { NightShell } from './night-shell.ts';
import { milkStatusOf, registerMilkCommands } from '../chat/commands-milk.ts';
import { registerShearCommands } from '../chat/commands-shear.ts'; // Track FD2
import { registerRocketCommands, rocketsStatusOf } from '../chat/commands-rockets.ts';
import { elytraStatusOf, registerElytraCommands } from '../chat/commands-elytra.ts';
import { registerRepairCommands } from '../chat/commands-repair.ts';
import { registerVaultCommands } from '../chat/commands-vault.ts'; // Track EV1 (decision 0176)
import { registerEnchantCommands } from '../chat/commands-enchant.ts';
import { registerQueueCommands } from '../chat/commands-queue.ts';
import { registerAskCommands } from '../chat/commands-ask.ts';
import { registerTestCommands } from '../chat/commands-test.ts';
import { registerScanCommands } from '../chat/commands-scan.ts'; // Track SC1: !scan
import { registerOperatorCommands } from '../chat/commands-operator.ts'; // decision 0157: !fill, !empty, !clone, !structure, !undo
import { registerLightCommands } from '../chat/commands-light.ts'; // decision 0174: !light
import { registerTradeCommands } from '../chat/commands-trade.ts'; // decision 0162: !trades, !trade
import { registerMendingCommands } from '../chat/commands-mending.ts'; // decision 0162 addendum: !mending
import { registerLearnCommands } from '../chat/commands-learn.ts'; // !learn: recorded flight paths
import { registerRoleCommands } from '../chat/roles.ts'; // decision 0155: members, !role, !say
import { registerRecoverCommands } from './recover-player.ts'; // decision 0165 addendum: !recover
import { respawnClaimed } from '../skills/test/recovery.ts';
import { formatChatLine } from '../core/text.ts';
import { PenGateGuard } from '../skills/food/gate.ts'; // Track RF29: the pen gate rule of every walk that closes its gates
import type { RuntimeSettings } from '../config/settings.ts';
import { settingsFromValues } from '../config/settings.ts';
import type { Vec3 } from '../connection/types.ts';
import type { SkillResult } from '../skills/types.ts';
import { isCreativeMode } from '../world/creative.ts'; // Track B33
import { isSpectator } from '../skills/scan/plan.ts'; // Track SC1
import { Containers } from '../world/containers.ts';
import { AfkTask } from './afk.ts';
import type { RunningTask, TaskContext, TaskDefinition } from './base.ts';
import { EchoTask } from './echo.ts';
import { parseBlockPos } from './gatherWood.ts';
import { blockGoal } from './mobility.ts';
import { NightSafety } from './night.ts';
import { fmtBlockPos, NEEDS_WALKING, parseBlockArgs, type CommandDeps } from './process/deps.ts';
import { AfkGather } from './process/gather.ts';
import { settingsMover } from './process/goto.ts';
import { formatStack, ProcessManager } from './process/manager.ts';
import { NightProcess } from './process/night.ts';
import { PveController, pveOptionsFrom } from './pve.ts';
import { plural } from '../core/style.ts';
import { RESPAWN_HEALTH_MS, RESPAWN_WALK_MAX, respawnFarLine } from './respawn.ts'; // decision 0168: the trip home after a respawn
import { AfterDeath, setAfterDeath } from './after-death.ts'; // Track RF36: the way home, the drops and the re-kit first
import { setOwnDrops } from '../skills/inventory/owned.ts';
import { keepsInventory } from '../world/game-rules.ts';
import { END_ALERT } from '../core/levels.ts'; // Track RF53: job end lines

const TASKS = new Map<string, TaskDefinition>();

export function registerTask(def: TaskDefinition): void {
  if (TASKS.has(def.name)) throw new Error(`task "${def.name}" is registered twice`);
  TASKS.set(def.name, def);
}

export function getTask(name: string): TaskDefinition | undefined {
  return TASKS.get(name);
}

export function taskNames(): string[] {
  return [...TASKS.keys()];
}

export function allTasks(): TaskDefinition[] {
  return [...TASKS.values()];
}

/** Home/shelter access for the !home and !shelter chat commands (tasks that walk). */
export interface PointAccess {
  get(): Vec3 | undefined;
  set(p: Vec3 | undefined): void;
  /** Walk there now (!home go). */
  go?(): Promise<SkillResult>;
}

export interface WalkingTask extends RunningTask {
  home?: PointAccess;
  shelter?: PointAccess & { state(): string };
  /** Walk to a feet block now (!goto x y z). */
  goto?(p: Vec3): Promise<SkillResult>;
  /** PvE behaviours: guard, flee, follow, come, kill (tasks/pve.ts); with the movement stack only. */
  pve?: PveController;
  /** The process manager; with the movement stack only. */
  processes?: ProcessManager;
  /** Live runtime settings. */
  settings?: RuntimeSettings;
  /** `!gather` on the afk task. */
  gather?: AfkGather;
  /** Extra !status lines: the process stack with ETAs. */
  processLines?(): string[];
  /** What `!status` tells a newcomer (chat/commands.ts statusNowLines; set by commands-nav.ts). */
  statusNow?(): StatusNow | undefined;
}

// ---- built-in tasks ---------------------------------------------------------------------------

export const echoTask: TaskDefinition = {
  name: 'echo',
  summary: 'print chat and position',
  defaultUsername: 'EchoBot',
  create(ctx) {
    const echo = new EchoTask(ctx.conn);
    return {
      name: 'echo',
      start: () => {
        echo.start();
      },
      stop: () => {
        echo.stop();
      },
      status: () => echo.status(),
      position: () => echo.feet,
    };
  },
};

export const afkTask: TaskDefinition = {
  name: 'afk',
  summary: 'stay online: keepalive nudges, auto-respawn, home point, night shelter, PvE, !gather (process manager)',
  defaultUsername: 'AfkBot',
  cliOptions: AFK_OPTIONS, // config/cli-options.ts (`pnpm bot:check` takes them too)
  usage:
    '  --guard <radius>         start with guard mode on (PvE: fight hostiles within radius of home; docs/pve.md)\n' +
    '  --flee-health <h>        run to the shelter/home below this health (default 8)\n' +
    '  --chest <x,y,z>          default chest for !gather N (walking only)',
  create(ctx: TaskContext): WalkingTask {
    const o = ctx.options;
    const log = ctx.log;
    // Settings first: a bad --guard / --flee-health throws here (index.ts prints one line, exit 2).
    const { settings, own } = settingsFromValues(ctx.values);
    if (own) settings.applyStartup('nudgeInterval', o.nudgeIntervalS);
    const pveOptions = pveOptionsFrom(ctx.values, ctx.taskConfig);
    if (pveOptions.guard?.radius !== undefined) settings.applyStartup('guardRadius', pveOptions.guard.radius);
    if (pveOptions.fleeHealth !== undefined) settings.applyStartup('fleeHealth', pveOptions.fleeHealth);
    const chestArg = ctx.values.chest ?? ctx.taskConfig.chest;
    const chest = typeof chestArg === 'string' ? parseBlockPos(chestArg) : Array.isArray(chestArg) ? parseBlockPos(chestArg.join(',')) : undefined;
    if (chestArg !== undefined && !chest) throw new Error(`--chest must be x,y,z, got ${JSON.stringify(chestArg)}`);

    const respawn = ctx.respawn();
    const clock = ctx.clock();
    const walking = o.walk || o.home !== undefined || o.shelter !== undefined;
    const mob = walking ? ctx.mobility() : undefined;
    let home = o.home;
    /** After a respawn, until the chunks around the spawn point are in (no process runs meanwhile). */
    let settling = false;
    let invChanges = 0; // decision 0152: the watchdog's fallback signal (the body and the inventory)
    const offInv = mob?.world.inventory.onChange(() => void invChanges++);
    const processes = mob
      ? new ProcessManager({
          inactive: () => respawn.dead || ctx.conn.state !== 'spawned' || !mob.loop.state.ready || settling,
          onTick: (fn) => mob.loop.onBeforeStep(() => fn()),
          log: ctx.logger('process'),
          metrics: ctx.metrics,
          stallMs: () => settings.get('stallMinutes') * 60_000, // decision 0152
          creative: () => isCreativeMode(mob.world.self.gameMode) || isSpectator(mob.world.self.gameMode), // Track B33: in creative the automatic processes rest; Track SC1: in a scan's spectator too
          body: () => ({ pos: mob.loop.state.pos, inv: invChanges }),
          onStall: (p, why) => void ctx.chat.say(`${p.name.split('-')[0]}: stopped, ${why}`, END_ALERT), // an end line (decision 0151), an alert
        })
      : undefined;
    const afk = new AfkTask(ctx.conn, {
      nudgeIntervalMs: settings.get('nudgeInterval') * 1000,
      heartbeat: o.heartbeat,
      metrics: ctx.metrics,
      log,
      respawn,
      loop: mob?.loop,
      busy: () => (mob?.skills.nav.busy ?? false) || (processes?.busy() ?? false),
    });
    const offNudge = settings.onChange((key, v) => {
      if (key !== 'nudgeInterval') return;
      // afk.ts reads nudgeIntervalMs at every reschedule; one nudge now starts the new cadence
      (afk as unknown as { nudgeIntervalMs: number }).nudgeIntervalMs = Number(v) * 1000;
      if (Number(v) > 0) afk.nudgeNow();
      log.info(`nudge interval ${Number(v) > 0 ? `${String(v)} s` : 'off'}`);
    });
    let night: NightSafety | undefined;
    let nightProcess: NightProcess | undefined;
    let pve: PveController | undefined;
    let gather: AfkGather | undefined;
    let containers: Containers | undefined;
    let afterDeath: AfterDeath | undefined;
    if (mob) {
      // the base around home is never dug (protectRadius), built blocks never are, and every dug block costs digPenalty ticks
      mob.skills.nav.setProtect(() => {
        const h = home;
        const r = settings.get('protectRadius');
        return h && r > 0 ? { x: h.x + 0.5, y: h.y, z: h.z + 0.5, r } : undefined;
      });
      mob.skills.nav.setDigPenalty(() => settings.get('digPenalty'));
      mob.skills.nav.digWay = () => settings.get('digWay'); // a walk with no plain way digs one (natural blocks, never in the base)
      mob.skills.nav.ironDoors = () => settings.get('ironDoors'); // Track DR1: iron doors with their own button, lever or plate
      mob.skills.nav.closeDoors = () => settings.get('closeDoors'); // Track RF53: every walk, whoever asks for it (the crafter's, a chore's)
      mob.skills.nav.closeTrapdoors = () => settings.get('closeTrapdoors');
      mob.skills.throwawayReserve = () => settings.get('throwawayMin'); // decision 0051: the scaffold lends it only until a block is left behind
      // long falls and the water bucket clutch; no clutch water is ever planned inside the base
      mob.skills.falls.settings = () => ({ longFalls: settings.get('longFalls'), fallMargin: settings.get('fallMargin'), clutch: settings.get('clutch'), clutchMaxDrop: settings.get('clutchMaxDrop'), hostileFallHp: settings.get('hostileFallHp'), detourFallHp: settings.get('detourFallHp') }); // hostileFallHp, detourFallHp (F23)
      mob.skills.falls.protect = () => {
        const h = home;
        const r = settings.get('protectRadius');
        return h && r > 0 ? { x: h.x + 0.5, y: h.y, z: h.z + 0.5, r } : undefined;
      };
    }
    if (mob && processes) {
      const nightRef: { p?: NightProcess } = {};
      const n = new NightSafety({
        clock,
        mover: settingsMover(mob.skills, settings),
        position: () => mob.position(),
        inactive: () => respawn.dead || ctx.conn.state !== 'spawned',
        canMove: () => nightRef.p?.hasControl ?? false,
        walkHome: (h) => (pve ? pve.returnHome('dawn', { timeoutTicks: 6000 }) : mob.skills.goto(blockGoal(h), { timeoutTicks: 6000 })),
        shelter: o.shelter,
        home: () => home,
        log: ctx.logger('night'),
        metrics: ctx.metrics,
      });
      night = n;
      nightRef.p = processes.add(new NightProcess(n, { mover: mob.skills, position: () => mob.position() }));
      nightProcess = nightRef.p;
      const p = new PveController({
        source: ctx.conn,
        world: mob.world,
        loop: mob.loop,
        skills: mob.skills,
        home: () => home,
        shelter: () => n.shelter,
        night: n,
        inactive: () => respawn.dead || ctx.conn.state !== 'spawned',
        log: ctx.logger('pve'),
        metrics: ctx.metrics,
        options: { ...(pveOptions.guard?.on !== undefined ? { guard: { on: pveOptions.guard.on } } : {}) },
        processes,
        settings,
        say: (line) => void ctx.chat.say(line, { level: 'quiet', topic: 'home' }), // Track RF62: a walk home too far, said once
      });
      pve = p;
      n.shell = new NightShell({ deps: () => p.sealDeps(), blockAt: (q) => mob.world.blockAt(q), enabled: () => settings.get('nightShell'), log: ctx.logger('night'), dimension: () => mob.world.self.dimension }); // docs/early-game.md
      mob.skills.falls.inCombat = () => p.combat.busy; // no clutch in a fight unless the fall would kill (the weapon stays in hand)
      // dig / place / doors / chests for every walk and for !gather (the settings decide what the planner may use)
      containers = new Containers(ctx.conn, mob.world.inventory, { logger: ctx.logger('gather') });
      mob.skills.attach({ hotbar: p.hotbar, containers, source: ctx.conn });
      // Track RF29 (skills/food/gate.ts): no pen gate opens with an animal of the pen at it, nor with a food it follows in
      // the hand; one out after the gate shut is said
      mob.skills.nav.gateGuard = new PenGateGuard({
        entities: () => mob.world.entities.values(),
        blockAt: (q) => mob.world.blockAt(q),
        hand: { get slots() { return mob.world.inventory.slots; }, get selected() { return mob.world.inventory.selected; }, select: (i) => void p.hotbar.select(i) },
        waitTicks: (k) => mob.loop.waitTicks(k),
        // a gate a walk left open (a fight took over its chase) is closed by the guard, with no look
        me: () => mob.loop.state.pos,
        close: (q) => mob.skills.user?.useBlock(q, { want: 'closed', look: false }) ?? Promise.resolve({ ok: false }),
        tell: (m) => void ctx.chat.say(m),
        // Track RF64: only the bot's real danger opens a crowded gate at once; the step out of a gateway before a fight
        health: () => p.health(),
        lowHealth: () => p.fleeHealth,
        fusing: (rid) => p.mobs.get(rid)?.ignited === true,
        stepTo: async (q, ticks) => (await mob.skills.goto({ type: 'block', p: q }, { allowBreak: false, allowPlace: false, timeoutTicks: ticks, closeDoors: false })).ok,
        log: ctx.logger('pen'),
      });
      // Track RF64: a gate a walk left open is shut before the guard's fight takes the body away; a chore never walks into
      // or out of a pen
      p.gateLeft = (cancelled) => {
        const g = mob.skills.nav.gateGuard as PenGateGuard;
        return g.leftOpen().length > 0 ? g.closeLeft(cancelled) : undefined;
      };
      p.penAcross = (from, to) => (mob.skills.nav.gateGuard as PenGateGuard).across(from, to);
      gather = new AfkGather({
        deps: {
          skills: settingsMover(mob.skills, settings),
          inventory: mob.world.inventory,
          position: () => mob.position(),
          ready: () => ctx.conn.state === 'spawned' && mob.loop.state.ready && !respawn.dead,
          waitTicks: (k) => (ctx.conn.state === 'spawned' ? mob.loop.waitTicks(k) : new Promise((r) => setTimeout(r, k * 50))),
          corrections: () => mob.loop.state.corrections,
          entities: () => mob.world.entities, // the floor sweep
        },
        processes,
        ...(chest ? { chest } : {}),
        ...(ctx.taskConfig.searchRadius !== undefined ? { searchRadius: Number(ctx.taskConfig.searchRadius) } : {}),
        log: ctx.logger('gather'),
        say: (m) => ctx.chat.say(m),
      });
      const g = gather;
      respawn.onEvent((e) => {
        if (e.kind === 'death') {
          g.onDeath();
          p.onDeath();
          mob.skills.cancel();
        }
      });
      respawn.afterRespawn(async (_feet, death, signal) => {
        settling = true;
        try {
          await mob.world.waitForChunks(2, { timeoutMs: 10_000 }).catch(() => undefined);
          await mob.loop.waitTicks(10);
        } finally {
          settling = false;
        }
        // a test series' recovery takes the bot back to the run's start by /tp instead (skills/test/recovery.ts)
        if (signal.aborted || !home || n.wantsShelter() || respawnClaimed(task)) return;
        // decision 0168: the trip home decides on the respawned body's health, not the dead one's (the server's word, up
        // to RESPAWN_HEALTH_MS; the world model takes full health at the respawn meanwhile)
        const h0 = Date.now();
        while (respawn.health === undefined && Date.now() - h0 < RESPAWN_HEALTH_MS && !signal.aborted) await mob.loop.waitTicks(5);
        if (signal.aborted) return;
        const me = mob.position();
        const far = me ? Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z) : 0;
        log.info(`returning home to ${home.x} ${home.y} ${home.z} after death ${death?.n ?? '?'} (${plural(Math.round(far), 'block')}; health ${respawn.health ?? `not said in ${RESPAWN_HEALTH_MS} ms`}, ${mob.world.self.health} in the model)`);
        // (farther than RESPAWN_WALK_MAX: flown with the kit, else the bot stays and says why)
        const r = await p.returnHome('respawn', { timeoutTicks: 6000, walkMax: RESPAWN_WALK_MAX });
        log[r.ok ? 'info' : 'warn'](`return home: ${r.ok ? 'arrived' : r.reason}`);
        ctx.metrics.inc(r.ok ? 'home.returns' : 'home.failed');
        if (!r.ok && /^(cannot fly|far): /.test(r.reason ?? '')) ctx.chat.say(respawnFarLine(far, r.reason.replace(/^(cannot fly|far): /, '')), { level: 'quiet', priority: 'alert' });
      });
      // Track RF36 (tasks/after-death.ts): after a death that lost the bot's things the trip home, its own drops and the
      // vault's re-kit come before every chore
      const inv = mob.world.inventory;
      afterDeath = new AfterDeath({
        respawn,
        processes,
        allSlots: () => [...inv.slots.slice(0, 36), ...(inv.window(120)?.slots ?? []), ...(inv.window(119)?.slots ?? [])],
        onInventory: (fn) => inv.onChange(() => fn()),
        keepInventory: () => keepsInventory(ctx.conn),
        entities: () => mob.world.entities,
        position: () => mob.position(),
        dimension: () => mob.world.self.dimension ?? 0,
        collect: (radius, ticks, opts) => mob.skills.collect(radius, ticks, opts),
        cancel: () => mob.skills.cancel(),
        // Track RF39: where far drops lie, once a death (a short quiet line)
        say: (line) => ctx.chat.say(line, { level: 'quiet', topic: 'death' }),
        log: ctx.logger('death'),
      });
      const ad = afterDeath;
      setOwnDrops(inv, (item) => ad.ownDrop(item));
    }
    log.info(
      `afk: nudge every ${settings.get('nudgeInterval') > 0 ? `${settings.get('nudgeInterval')} s` : 'never'}${o.heartbeat ? ', heartbeat every tick' : ''}` +
        (mob ? `, walking (home ${fmt(home)}, shelter ${fmt(o.shelter)})` : '') +
        (settings.file ? `, settings ${settings.file}` : ''),
    );
    const task: WalkingTask = {
      name: 'afk',
      start: () => {
        afk.start();
        night?.start();
      },
      stop: () => {
        night?.stop();
        gather?.stop();
        pve?.dispose();
        afterDeath?.dispose();
        processes?.dispose();
        offInv?.();
        containers?.dispose();
        offNudge();
        afk.stop();
        mob?.dispose();
      },
      status: () => ({
        ...afk.status(),
        respawn: respawn.status(),
        clock: clock.status(),
        night: night?.status() ?? null,
        home: home ?? null,
        lastGoto: mob?.skills.nav.lastReport?.result ?? null,
        pve: pve?.status() ?? null,
        processes: processes?.stack() ?? null,
        settings: settings.snapshot(),
      }),
      position: () => mob?.position() ?? afk.feet,
      statusLine: () => {
        const milk = milkStatusOf(task); // `milk 1/2 (1 empty bucket)`
        const rockets = rocketsStatusOf(task); // `rockets 40/64 (no gunpowder ...)`
        const elytra = elytraStatusOf(task); // `elytra 58/432 (covers about 600 blocks); no spare ...`
        return { task: 'afk', ...(pve ? { behaviour: pve.behaviour() } : {}), ...(milk ? { milk } : {}), ...(rockets ? { rockets } : {}), ...(elytra ? { elytra } : {}), nudges: afk.nudges, corrections: afk.corrections, deaths: respawn.deaths };
      },
      alive: () => !respawn.dead,
      settings,
    };
    if (afterDeath) setAfterDeath(task, afterDeath); // Track RF36: the vault's re-kit asks it
    if (mob && night && pve && processes) {
      const n = night;
      const p = pve;
      task.home = {
        get: () => home,
        set: (q) => {
          home = q;
          log.info(q ? `home set to ${fmt(q)}` : 'home cleared');
        },
        // (Track RF56 `explain`: an unreachable home says why, as `!goto` does)
        go: () => (home ? p.walk(blockGoal(home), { timeoutTicks: 6000, explain: true }, 'walking home') : Promise.resolve({ ok: false, reason: 'no_home' })),
      };
      // a user process: a guard fight pre-empts and resumes it, !pause holds it, !stop ends it
      task.goto = (q) => p.walk(blockGoal(q), { timeoutTicks: 6000 });
      task.shelter = {
        get: () => n.shelter,
        set: (q) => {
          n.setShelter(q);
        },
        state: () => String(n.status().state),
      };
      task.pve = p;
      task.processes = processes;
      task.processLines = () => [`processes: ${processes.paused ? '(!pause holds the commands) ' : ''}${formatStack(processes.stack())}`];
      if (gather) task.gather = gather;
    }

    // ---- command registrations (the stable point for other tracks) ----------------------
    // Every registration gets the same CommandDeps (tasks/process/deps.ts). To add commands: one
    // import and one entry in this list, e.g. registerNavCommands, registerSurvivalCommands
    //, registerFarmCommands.
    const deps: CommandDeps = {
      chat: ctx.chat,
      task,
      conn: ctx.conn,
      metrics: ctx.metrics,
      mobility: mob,
      skills: mob?.skills,
      world: mob?.world,
      processes,
      settings,
      pve,
      log,
      isOwner: (sender) => isOwner(sender, ctx.chat.owners),
      selfName: () => ctx.conn.username,
      position: () => task.position(),
      parseBlock: parseBlockArgs,
      fmtBlock: fmtBlockPos,
      needsWalking: (cmd) => `${cmd} ${NEEDS_WALKING}`,
    };
    const registrations: ((d: CommandDeps) => void)[] = [
      registerPveCommandsFor,
      registerProcessCommands,
      registerSettingsCommands,
      registerAfkGather,
      // other tracks: one entry each below this line
      (d) => registerFarmCommands({ chat: d.chat, returnHome: (why) => { if (d.task.home?.get()) void pve?.returnHome(why, { ifIdle: true, timeoutTicks: 6000 }); }, conn: d.conn, mob, processes: d.processes, hotbar: pve?.hotbar, containers, gather: d.task.gather?.task, alive: () => !respawn.dead, logger: (s) => ctx.logger(s), useBoneMeal: () => d.settings.get('useBoneMeal'), farmRoute: () => d.settings.get('farmRoute'), keepRules: () => ({ autoUnload: d.settings.get('autoUnload'), foodReserve: d.settings.get('foodReserve'), seedReserve: d.settings.get('seedReserve'), fireworksKeep: d.settings.get('fireworksKeep'), milkKeep: d.settings.get('milkKeep') }) /* Track FD1: the farm's deposit keeps to the unload's rules */, task: d.task /* the home chests' seeds */, mineTunnelLen: () => d.settings.get('mineTunnelLen'), mineSeenOnly: () => d.settings.get('mineSeenOnly'), mineDirect: () => d.settings.get('mineDirect'), mineMode: () => d.settings.get('mineMode'), toolOk: (it) => survivalKitOf(d.task)?.toolOk(it) ?? true }), // was processes, shared Hotbar/Containers, settings, cached forests for !gather
      () => registerNavCommands({ ctx, task, mob, pve, respawn }),
      (d) => void registerDeathNotice(d), // an owner's or member's death: where, the waypoint <name>_death, one line (deathNotice; decision 0165, docs/death.md); after the nav commands' store, before the say wrappers
      (d) => void registerJobAlerts(d), // a long job that ended short, a job whose count of work stands still: one line to the owners (docs/processes.md "When a long job ends short", "Working without getting anywhere")
      (d) => void registerDanger(d), // the bot starving with nothing to eat or at critical health for a minute: one line to the owners, again every 30 min, and when it is over (docs/survival.md "When the bot is in danger")
      (d) => registerSurvivalCommands({ chat: d.chat, source: d.conn, mob, pve, task, containers, inactive: () => respawn.dead || ctx.conn.state !== 'spawned' || mob?.loop.state.gliding === true /* hotfix 2026-11-06: no meal, armour or keeper pass mid-glide (a meal took the hotbar from a rocket in a cave) */, logger: ctx.logger('survival'), settings: () => ({ toolWearLimit: d.settings.get('toolWearLimit'), mendAt: d.settings.get('mendAt'), throwawayMin: d.settings.get('throwawayMin'), avoidMobRadius: d.settings.get('avoidMobRadius'), avoidSpawnerRadius: d.settings.get('avoidSpawnerRadius') }) }), // the runtime settings reach the kit (they never did: !set toolWearLimit, avoidMobRadius and !mode had no effect on it)
      (d) => void registerNlCommands(d, ctx.values),
      (d) => void registerFoodCommands(d, { containers, clock }), // !food, !cook, the food chore
      (d) => void registerFishCommands(d), // !fish, the food chore's fishing (foodFish; Track FD1, after the food commands)
      (d) => void (d.skills && d.world && d.skills.nav.attachPlanner(d.world, { threads: () => d.settings.get('plannerThreads') })), // planner worker (plannerThreads)
      (d) => void registerGetCommands(d, { containers, logger: ctx.logger('stash') }), // !get, the stash step (after gather / farm / survival / food)
      registerUxCommands, // !mode, !help settings, next-step hints, the welcome whisper (docs/ux.md)
      registerRoleCommands, // decision 0155: the members list read live, !role, !say
      (d) => void registerBuildCommands(d, { values: ctx.values, logger: ctx.logger('build'), ...(containers ? { containers } : {}) }), // !build (fill, clear, replace, wall, floor, pillar, file)
      (d) => void registerDesignCommands(d, ctx.values), // !design: Claude designs a build for a site (after !build: it reads the builder; decision 0170)
      (d) => void registerHomeCommands(d, { containers, logger: ctx.logger('home') }), // !unload, !stock, !chests, the home chore (after !get)
      (d) => void registerExploreCommands(d), // !explore, branch mining for !mine
      registerQuarryCommands, // !quarry, !tunnel (docs/dev/mining.md "Quarry and tunnel")
      registerPanelCommands, // !select, !offhand (the control panel's inventory menu)
      (d) => void registerBringCommands(d, { logger: ctx.logger('bring') }), // !bring, the !get stock hint (after !get and the home logistics)
      (d) => registerPortalCommands(d, { values: ctx.values }), // !nether, !overworld, !portal (Track NP1: !portal build, the portal book kept beside the queue's file, !get obsidian's lava route), the per-dimension rules, the fire escape (docs/nether.md)
      (d) => void registerFlyCommands(d, { containers, logger: ctx.logger('fly') }), // !fly, !land, the automatic flight of !come / !goto, the flight kit (docs/flight.md)
      (d) => void registerCraftCommands(d, { containers, logger: ctx.logger('craft') }), // !craft, !compact, the compaction step of !unload (after the home logistics; docs/crafting.md)
      (d) => void registerKitCommands(d, { respawn, clock, goHome: () => (home && pve && night && !night.wantsShelter() ? void pve.returnHome('respawn', { timeoutTicks: 6000 }) : undefined), ...(night && nightProcess ? { night: { safety: night, process: nightProcess } } : {}) }), // the dusk rule (jobDusk), the shell's blocks (shellBlocks), decision 0104; the death in a job (deathReturn, decision 0101); !get <craftable>, !get kit: the obtain job over !gather, !mine, !kill, !food, !craft (after !get and the crafter; docs/early-game.md, decision 0098)
      (d) => void registerSmeltCommands(d), // !furnace, !smelt, the furnace the cooker makes (after the food commands and the crafter; docs/early-game.md, decision 0099)
      (d) => void registerMendCommands(d, { values: ctx.values }), // !mend, the Mending hold at the furnace takes and orbs near (mendOnTheWay) (after the smelt commands: the cooker, the furnaces; decision 0110)
      (d) => void registerMilkCommands(d, { clock }), // !milk, the milk chore (autoMilk), the trip readiness's milk (after the food commands, the home logistics and the crafter; decision 0096)
      (d) => void registerShearCommands(d, { clock }), // !shear, !eggs, the eggs chore (autoEggs; Track FD2, after the food commands, the home logistics and the crafter)
      (d) => void registerElytraCommands(d, { clock }), // !elytra, the elytra chore (autoElytra), the trip readiness's and the takeoff's spare elytra (before the rockets: their trip step asks whether the kit flies; after the home logistics and the flight kit; decision 0108)
      (d) => void registerRepairCommands(d, { containers, clock }), // !repair, the renewal chore (autoRepair), the takeoff's hint (after the elytra: its pieces and sources; decision 0121)
      (d) => registerEnchantCommands(d, { containers }), // !enchant, !brew: the enchanting table and the brewing stand (after the farm's clicker and the home logistics; decision 0163)
      (d) => void registerRocketCommands(d, { clock }), // !rockets, the rockets chore (autoRockets), the trip readiness's rockets (after the crafter, the home logistics and the flight kit; decision 0097)
      (d) => void registerVaultCommands(d, { respawn, clock }), // !vault, the vault chore (autoVault), !get silk_touch_pickaxe, the re-kit after a death, the flight's rocket refill, the stash step's swap (after the home logistics, the anvil of !repair, the rockets and !get; decision 0176)
      (d) => registerLearnCommands(d, { logger: ctx.logger('learn') }), // !learn: the owner flies a path while the bot watches; kept in <config dir>/paths (docs/dev/flight-lines.md "Learned paths")
      (d) => void registerBedCommands(d), // !bed, the bed set down where the night rule sleeps (after the PvE commands; docs/dev/early-game.md "A bed", decision 0100)
      (d) => void registerFarmNewCommands(d, { clock }), // !farm new, the farm chore (farmFood), bread (after the farm, food, crafting, obtain and bed commands; docs/dev/farming.md "A starter farm", decision 0102)
      (d) => void registerTestCommands(d, { respawn, logger: ctx.logger('test') }), // !test, the op check, the recovery after a death behind testMode (after !fly; docs/runbook.md "The Realm as a test server")
      (d) => void registerOperatorCommands(d, { values: ctx.values }), // !fill, !empty, !clone, !structure, !undo: the game's commands, previewed, with an undo (after !run's runner and op check; decision 0157)
      (d) => void registerLightCommands(d, { values: ctx.values }), // !light: torches against hostile spawns, survival or instant (after the operator commands: its instant run; decision 0174, docs/light.md)
      (d) => void registerScanCommands(d, { values: ctx.values }), // !scan: an area's chunks seen by teleport, flight or walk (after !run's runner and op check and !fly; Track SC1)
      (d) => void registerTradeCommands(d, { containers, values: ctx.values, logger: ctx.logger('trade') }), // !trades, !trade: villager trading, the book kept in <config dir>/trades (after the supply layer and the waypoints; decision 0162)
      (d) => registerMendingCommands(d), // !mending: Mending books bought and put on gear (after the trade and the anvil of !repair; decision 0162)
      (d) => void registerRecoverCommands(d), // !recover: a dead owner's or member's things fetched and handed back, the marks that keep them theirs (recover, recoverTeleport; decision 0165 addendum, docs/death.md)
      (d) => void registerAskCommands(d), // !answer, the task's question box (the queue asks with askOwner; !yes / !no answer; the panel's alert slot and Activity; decision 0116, docs/away.md)
      (d) => void registerQueueCommands(d, { values: ctx.values }), // !queue, !goals, the job queue kept in <config dir>/queue (last: it wraps chat.say and !status; decision 0115, docs/queue.md)
    ];
    for (const register of registrations) register(deps);
    return task;
  },
};

/** `!gather N [x y z]` on the afk task (a user process; needs walking). */
function registerAfkGather(d: CommandDeps): void {
  const g = d.task.gather;
  if (!g) {
    d.chat.register({
      name: 'gather',
      help: '(needs walking)',
      run: ({ reply }) => {
        reply(d.needsWalking('gather'));
      },
    });
    return;
  }
  registerGatherCommands(d.chat, { start: (n, at, more, kind) => g.start(n, at, more, kind), stop: () => g.stop(), status: () => g.status() }); // (Track RF11: the wood kind)
}

function fmt(p: Vec3 | undefined): string {
  return p ? `${p.x} ${p.y} ${p.z}` : 'none';
}

/** `--exit-on-chat <s>`: call `fn` once a chat line (as printed by echo) contains `s`. */
export function onChatContaining(chat: Chat, s: string, fn: () => void): () => void {
  return chat.onLine((line) => {
    if (formatChatLine(line).includes(s) || line.message.includes(s)) fn();
  });
}

registerTask(echoTask);
registerTask(afkTask);
