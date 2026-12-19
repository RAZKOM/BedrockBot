// e2e (tag @bds), Track RF49 (Realm check 45): a bite during a box step, the sprint after a bite, a landing that
// tramples farmland. On bds-home (flat, easy for the bites so the food bar stays where it is set, no mob spawning, truth
// pack), one bot in its own random area.
//   box: a chest of 27 full stacks of cobblestone 3 east of home, a chest of 3 empty shulker boxes 3 west, the bot with
//     an iron pickaxe and 16 carrots, food 19 (the kit wants no bite of its own); `!unload` runs the tidy step, and when
//     the step digs the filled box a bite is forced RF49_BITE_DELAY (2) ticks into the dig (`eater.eat({ force: true })`;
//     one started before the dig's own slot switch is cut by it), as on the Realm where a bite began as the dig ran
//     (`dig: timeout after 12 ticks`, the box left standing, `tidy: nothing boxed`). RUNS (2).
//   sprint, farmwalk (probes of the Realm's corrections after a bite: 0.035 to 0.65, the server at sprint pace after the
//     bite and the model walking; sprint never showed it and guards the bite's walk, farmwalk showed it in 1 of 17 runs
//     and only notes it): sprint drives the loop by hand,
//     15 ticks of sprint east, a bite with forward held and the sprint key let go, 40 ticks more; farmwalk is a farm's
//     walk (sprint, avoidFarmlandDrops) of 16 blocks over a farmland strip with carrots, a planting first (the bite's
//     throwaway click) and the bite 24 ticks in. The corrections from the bite on. RUNS (2).
//   trample: farmland in a stone floor, the bot dropped onto it from 1.5 over its top (a terrace step down is 1.0) TRIES
//     (8) times, the farmland set again after each; the corrections of the 30 ticks after each drop (the Realm: 0.7685
//     after every trampled step down: the model fell 4 ticks into the dirt).
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), RF49_ONLY=box,sprint,farmwalk,trample,
// RF49_BEFORE=1 (the old code's run: notes only, no expectations), RF49_RUNS (2), RF49_TRIES (8), RF49_BITE_DELAY (2),
// RF49_LOG=1 (the job's log lines).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import type { CorrectionEvent } from '../../src/skills/input/inputLoop.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF49_BEFORE === '1';
const RUNS = Number(process.env.RF49_RUNS ?? 2);
const TRIES = Number(process.env.RF49_TRIES ?? 8);
const LOG = process.env.RF49_LOG === '1';
/** ticks from the dig's start to the forced bite's (the Realm: the bite began while the dig ran). */
const BITE_DELAY = Number(process.env.RF49_BITE_DELAY ?? 2);
const want = (k: string): boolean => process.env.RF49_ONLY === undefined || process.env.RF49_ONLY.split(',').includes(k);
const strip = (l: string): string => l.replace(/^\S+ \w+ /, '');

describe.skipIf(!E2E)('@bds Track RF49: a bite at a box dig, the sprint after a bite, a trampling landing', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const home: Vec3 = { x: c.x, y: F, z: c.z };
  const notes: string[] = [];
  const corrections: CorrectionEvent[] = [];
  let bot: HomeBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf49Bite');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    b.settings.set('throwawayMin', '0');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 40, 6);
    await b.truth.setHealth(b.name, 20);
    b.built.mobility!.loop.onEvent((e) => {
      if (e.kind === 'correction') corrections.push(e);
    });
  }, 180_000);

  afterAll(async () => {
    await homeCmd('difficulty', 'peaceful').catch(() => undefined);
    process.stdout.write(`[rf49-bites e2e] BDS ${E2E_VERSION}, area cell ${area.cell}${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
    if (bot) {
      await clearAreaHome(bot.truth, c, 40, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
  }, 120_000);

  /** food 19 (no bite of the kit's own: it wants one under 18), easy (the bar stays), carrots carried. */
  async function food19(b: HomeBot, carrots = 16): Promise<void> {
    await homeCmd('difficulty', 'easy');
    if (b.built.mobility!.world.inventory.count('carrot') < carrots) {
      await b.truth.ok('give', [b.name, 'carrot', carrots]);
      await until(() => (b.built.mobility!.world.inventory.count('carrot') >= carrots ? true : undefined), 10_000, 'carrots');
    }
    await b.truth.ok('setfood', [b.name, 19, 20, 0]);
    await until(() => (b.built.mobility!.world.self.food === 19 ? true : undefined), 5_000, 'food 19 in the model');
  }

  it.skipIf(!want('box'))(`box: a bite as the tidy step digs its filled box: the box dug again after it, nothing left standing (${RUNS} runs)`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    b.task.home!.set(home);
    const T = { x: c.x + 3, y: F, z: c.z };
    const B = { x: c.x - 3, y: F, z: c.z + 3 };
    const skills = mob.skills as unknown as { dig: (p: Vec3, o?: unknown) => Promise<{ ok: boolean; reason?: string }> };
    const realDig = skills.dig.bind(mob.skills);
    let force = 0;
    const bites: Promise<unknown>[] = [];
    skills.dig = (p, o) => {
      if (force > 0 && isShulkerBox(mob.world.blockAt(p)?.name ?? '')) {
        force--;
        // a bite that begins while the dig runs
        bites.push(mob.loop.waitTicks(BITE_DELAY).then(() => kit.eater.eat({ force: true })));
      }
      return realDig(p, o);
    };
    const results: { boxed: number; standing: number; lying: number }[] = [];
    try {
      for (let run = 1; run <= RUNS; run++) {
        await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 });
        await clearAreaHome(b.truth, c, 10, 4);
        await truthLoaded(b.truth, 'set', [T.x, T.y, T.z, 'chest']);
        await truthLoaded(b.truth, 'set', [B.x, B.y, B.z, 'chest']);
        await b.truth.chestPut(T, 'cobblestone', 64, 27);
        await b.truth.chestPut(B, 'undyed_shulker_box', 1, 3);
        await b.truth.ok('clear', [b.name]);
        await b.truth.ok('give', [b.name, 'iron_pickaxe', 1]);
        await until(() => (mob.world.inventory.count('iron_pickaxe') >= 1 ? true : undefined), 10_000, 'the pickaxe');
        await food19(b);
        let from = b.said.length;
        await b.command('!chests scan');
        await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
        await until(() => (b.home.logistics.busy ? undefined : true), 60_000, 'the chore idle');
        expect(b.home.logistics.tidyDue()).toBe(true);
        force = 1;
        bites.length = 0;
        const logFrom = b.logs.length;
        from = b.said.length;
        await b.command('!unload');
        const end = await b.reply((s) => s.startsWith('unloaded') || s.startsWith('unload: '), from, 300_000);
        await Promise.all(bites);
        const rep = b.home.logistics.lastUnload!;
        await mob.loop.waitTicks(20);
        // a shulker box standing within 6 of either chest (the model's blocks), or lying as an item
        let standing = 0;
        for (let dx = -6; dx <= 9; dx++)
          for (let dz = -6; dz <= 9; dz++)
            for (let dy = -1; dy <= 2; dy++) if (isShulkerBox(mob.world.blockAt({ x: c.x - 3 + dx, y: F + dy, z: c.z - 3 + dz })?.name ?? '')) standing++;
        const lying = (await b.truth.boxItems({ x: c.x + 0.5, y: F, z: c.z + 0.5 }, 16)).filter((i) => i.typeId.endsWith('shulker_box')).length;
        const lines = b.logs.slice(logFrom).filter((l) => /dig of the box|still stands|left standing|eat: |dig \(|tidy|boxed/.test(l)).map(strip);
        notes.push(`box ${run}: \`${end}\`; boxed ${rep.boxed?.length ?? 0}, standing ${standing}, lying ${lying}, bites forced ${bites.length}`, ...lines.slice(0, LOG ? 80 : 12).map((l) => `    ${l}`));
        results.push({ boxed: rep.boxed?.length ?? 0, standing, lying });
        await clearAreaHome(b.truth, c, 10, 4);
      }
    } finally {
      skills.dig = realDig;
      force = 0;
      await homeCmd('difficulty', 'peaceful');
    }
    if (!BEFORE)
      for (const r of results) {
        expect(r.boxed).toBe(1);
        expect(r.standing).toBe(0);
        expect(r.lying).toBe(0);
      }
  }, 900_000);

  it.skipIf(!want('sprint'))(`sprint: a bite mid-sprint, forward held and the sprint key let go: no correction after it (${RUNS} runs)`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    const worst: number[] = [];
    let row = c.z - 16;
    try {
      for (let run = 1; run <= RUNS; run++) {
        await food19(b);
        await teleport(b, { x: c.x - 30 + 0.5, y: F, z: (row += 4) + 0.5 });
        await mob.loop.waitTicks(20);
        const t0 = Number(mob.loop.state.tick);
        mob.loop.setCommand({ forward: 1, strafe: 0, yaw: -90, pitch: 0, jump: false, sneak: false, sprint: true });
        await mob.loop.waitTicks(15);
        const from = corrections.length;
        const logFrom = b.logs.length;
        mob.loop.setCommand({ sprint: false }); // a follower's walk on: forward held, the key let go
        const eat = await kit.eater.eat({ force: true });
        const tBite = Number(mob.loop.state.tick);
        await mob.loop.waitTicks(40);
        mob.loop.release();
        await mob.loop.waitTicks(10);
        const got = corrections.slice(from);
        const w = Math.max(0, ...got.map((e) => e.error ?? 0));
        worst.push(w);
        const fmt = (p: Vec3 | undefined): string => (p ? `${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.z.toFixed(3)}` : '?');
        notes.push(
          `sprint ${run}: eat ${eat.ok ? 'ok' : eat.reason} (bite ended ${tBite - t0} ticks in), ${got.length} corrections after the bite began, worst ${w.toFixed(3)}; ` +
            got.slice(0, 6).map((e) => `tick ${e.tick}: error ${e.error?.toFixed(3)} server vel ${fmt(e.delta)}`).join('; '),
          ...(LOG ? b.logs.slice(logFrom).filter((l) => l.includes('eat: ')).map((l) => `    ${strip(l)}`) : []),
        );
      }
    } finally {
      mob.loop.release();
      await homeCmd('difficulty', 'peaceful');
    }
    if (!BEFORE) for (const w of worst) expect(w).toBeLessThan(0.1);
  }, 600_000);

  it.skipIf(!want('farmwalk'))(`farmwalk: a farm's walk over farmland, a bite 24 ticks in after a planting: the corrections after the bite (${RUNS} runs)`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    // a strip of farmland 24 long and 3 wide, carrots on it but for the start cell, a stone border
    const x0 = c.x - 12;
    const z0 = c.z + 20;
    await homeCmd('fill', String(x0 - 1), String(F - 1), String(z0 - 2), String(x0 + 25), String(F - 1), String(z0 + 2), 'stone');
    await homeCmd('fill', String(x0), String(F - 1), String(z0 - 1), String(x0 + 23), String(F - 1), String(z0 + 1), 'farmland');
    await homeCmd('fill', String(x0), String(F), String(z0 - 1), String(x0 + 23), String(F), String(z0 + 1), 'carrots', '["growth"=2]');
    const worst: number[] = [];
    try {
      for (let run = 1; run <= RUNS; run++) {
        await food19(b, 32);
        await truthLoaded(b.truth, 'set', [x0 + 1, F, z0 + 1, 'air']);
        await teleport(b, { x: x0 + 0.5, y: F - 0.0625, z: z0 + 0.5 });
        await mob.loop.waitTicks(20);
        const pl = await mob.skills.place({ x: x0 + 1, y: F, z: z0 + 1 }, { item: 'carrot', face: 'up' }); // the last click on a block
        await mob.loop.waitTicks(5);
        const from = corrections.length;
        const logFrom = b.logs.length;
        const t0 = Number(mob.loop.state.tick);
        let eat: Promise<unknown> | undefined;
        // (RF49_LOG: each input's forward, sprint key and the model's sprint, for the ticks before a large correction)
        const trace: string[] = [];
        const off = mob.loop.onBeforeStep(() => {
          const t = Number(mob.loop.state.tick) - t0;
          if (!eat && t >= 24) eat = kit.eater.eat({ force: true });
          const st = mob.loop.state;
          const cm = mob.loop.command;
          trace[t] = `t${t} f${cm.forward} k${cm.sprint ? 1 : 0} s${st.sprinting ? 1 : 0} u${cm.useItem ? 1 : 0} x${st.pos.x.toFixed(3)} v${st.vel.x.toFixed(3)}`;
        });
        const g = await mob.skills.goto({ type: 'block', p: { x: x0 + 16, y: F - 1, z: z0 } }, { timeoutTicks: 600, avoidFarmlandDrops: true, digWay: false });
        off();
        await eat;
        await mob.loop.waitTicks(10);
        const got = corrections.slice(from);
        const w = Math.max(0, ...got.map((e) => e.error ?? 0));
        worst.push(w);
        const fmt = (p: Vec3 | undefined): string => (p ? `${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.z.toFixed(3)}` : '?');
        notes.push(
          `farmwalk ${run}: place ${pl.ok ? 'ok' : pl.reason}, goto ${g.ok ? 'ok' : g.reason} in ${Number(mob.loop.state.tick) - t0} ticks, ${got.length} corrections, worst ${w.toFixed(3)}; ` +
            got.slice(0, 6).map((e) => `tick ${Number(e.tick) - t0}: error ${e.error?.toFixed(3)} local ${fmt(e.local)} server ${fmt(e.server)} vel ${fmt(e.delta)}`).join('; '),
          ...b.logs.slice(logFrom).filter((l) => l.includes('eat: ') || (LOG && l.includes('correction #'))).map((l) => `    ${strip(l)}`),
        );
        if (LOG)
          for (const e of got.filter((x) => (x.error ?? 0) > 0.1)) {
            const at = Number(e.tick) - t0;
            notes.push(`    trace to ${at}: ${trace.slice(Math.max(0, at - 45), at + 1).filter(Boolean).join(' | ')}`);
          }
      }
    } finally {
      await homeCmd('difficulty', 'peaceful');
      await homeCmd('fill', String(x0 - 1), String(F), String(z0 - 2), String(x0 + 25), String(F), String(z0 + 2), 'air');
    }
    // a probe (the Realm's fault came in 1 of 17 runs on bds-home): notes only
    notes.push(`farmwalk: ${worst.filter((w) => w >= 0.1).length} of ${worst.length} runs with a correction of 0.1 or more after the bite`);
  }, 600_000);

  it.skipIf(!want('trample'))(`trample: a drop onto farmland that tramples it: no correction (${TRIES} drops)`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const cell = { x: c.x + 10, y: F - 1, z: c.z + 10 };
    const rows: { trampled: boolean; worst: number; n: number }[] = [];
    for (let i = 1; i <= TRIES; i++) {
      await truthLoaded(b.truth, 'set', [cell.x, cell.y, cell.z, 'farmland']);
      await mob.loop.waitTicks(5);
      const from = corrections.length;
      await teleport(b, { x: cell.x + 0.5, y: F - 0.0625 + 1.5, z: cell.z + 0.5 });
      await mob.loop.waitTicks(30);
      const now = mob.world.blockAt(cell)?.name ?? '?';
      const got = corrections.slice(from);
      const w = Math.max(0, ...got.map((e) => e.error ?? 0));
      rows.push({ trampled: now !== 'farmland', worst: w, n: got.length });
      notes.push(`trample ${i}: the cell ${now} after, feet ${mob.loop.state.pos.y.toFixed(4)}, ${got.length} corrections, worst ${w.toFixed(4)}${got.length ? ` (${got.map((e) => `local ${e.local?.y.toFixed(4)} server ${e.server?.y.toFixed(4)}`).join(', ')})` : ''}`);
      await teleport(b, { x: cell.x + 3.5, y: F, z: cell.z + 0.5 });
      await mob.loop.waitTicks(5);
    }
    const trampled = rows.filter((r) => r.trampled);
    notes.push(`trample: ${trampled.length} of ${rows.length} drops trampled; worst on a trampled one ${Math.max(0, ...trampled.map((r) => r.worst)).toFixed(4)}`);
    await truthLoaded(b.truth, 'set', [cell.x, cell.y, cell.z, 'stone']);
    if (!BEFORE) {
      expect(trampled.length).toBeGreaterThan(0);
      for (const r of trampled) expect(r.worst).toBeLessThan(0.1);
    }
  }, 600_000);
});
