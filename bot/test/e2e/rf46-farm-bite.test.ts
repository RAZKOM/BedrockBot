// e2e (tag @bds), Track RF46 (Realm check 43), docs/movement.md "Using an item": corrections from bites. On the Realm a
// farm run with the food off the held slot had 33 of 34 corrections within 3 s of a bite, 15 of them over 0.3, the server
// always ahead: the first click of 12 of 13 bites (each a tick after the switch to the food's slot) was dropped by the
// server, and the model slowed the body from the click for a bite that never began. On bds-home (flat, easy):
//   walk  RF46_N bites (6), each 12 ticks into a 40-block walk, the food (carrots) in slot 1 and a stick held in slot 0 (the
//         eater switches to the food's slot first); per bite: eaten or not, first click started or not, the corrections
//         whose input lay in the bite (from its click to 10 inputs after its end) and how far off.
//   drop  RF46_N bites as `walk`, the first click of each kept from the server: the retry eats every bite. (A local BDS
//         still answers a click it never got: its next flags packet, stamped with the click's input, says `off`; the
//         Realm stayed silent 12 inputs: here the flags packet that answers is the sprint's stop, as `silent` shows.)
//   silent `drop` on walks with no sprint (as a farm's short walks): no flag changes, so the server says nothing for 12
//         inputs, as on the Realm (the old code slowed the model all that time).
//   farm  a field of ripe carrots (14 x 12, randomtickspeed 0), an iron hoe in slot 0, 20 carrots in slot 1, the food held
//         under the kit's 18 (as rf44-farm-eat), `!farm`: the same counts over the run's bites.
// The goal: no correction over 0.1 from a bite, started or refused (RF46_BEFORE=1: the old code's run, notes only).
// Env: HOME_BDS_* (home-truth.ts), RF46_N, RF46_BEFORE=1, RF46_NOTES=<file>, RF46_ONLY=walk,drop,silent,farm.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import type { CorrectionEvent } from '../../src/skills/input/inputLoop.ts';
import type { EatResult } from '../../src/skills/survival/eat.ts';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import type { Hotbar } from '../../src/world/hotbar.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF46_BEFORE === '1';
const OUT = process.env.RF46_NOTES;
const N = Number(process.env.RF46_N ?? 6);
const want = (k: string): boolean => process.env.RF46_ONLY === undefined || process.env.RF46_ONLY.split(',').includes(k);
const FIELD_W = 14;
const FIELD_D = 12;
const hotbarOf = (b: HomeBot): Hotbar => (b.built.mobility!.skills as unknown as { parts: { hotbar?: Hotbar } }).parts.hotbar!;

interface Tally {
  bites: number;
  eaten: number;
  firstRefused: number;
  clicks: number;
  inBite: number[];
  all: number;
}

describe.skipIf(!E2E)('@bds Track RF46: no correction over 0.1 from a bite, started by the server or not', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const corrections: CorrectionEvent[] = [];
  /** the inputs a bite held (from its click to 10 after its end). */
  const biting = new Set<number>();
  /** `drop`: the next bite click is kept from the server. */
  let dropNext = false;
  let dropped = 0;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf46Bite');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await b.truth.setHealth(b.name, 20);
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    kit.overrides.autoEat = false;
    mob.loop.onEvent((e) => {
      if (e.kind === 'correction') corrections.push(e);
    });
    let tail = 0;
    mob.loop.onBeforeStep(() => {
      const t = Number(mob.loop.state.tick);
      if (kit.eater.busy) tail = 10;
      else if (tail > 0) tail--;
      if (kit.eater.busy || tail > 0) biting.add(t);
    });
    const queue = b.conn.queue.bind(b.conn);
    (b.conn as unknown as { queue: (n: string, q: object) => void }).queue = (n: string, q: object) => {
      const x = q as { transaction?: { transaction_data?: { action_type?: string } } };
      if (dropNext && n === 'inventory_transaction' && x.transaction?.transaction_data?.action_type === 'click_air') {
        dropNext = false;
        dropped++;
        return;
      }
      queue(n, q as never);
    };
    await homeCmd('gamerule', 'randomtickspeed', '0');
    await homeCmd('difficulty', 'easy'); // (peaceful fills the food bar again at once)
  }, 180_000);

  afterAll(async () => {
    await homeCmd('difficulty', 'peaceful').catch(() => undefined);
    if (bot) {
      await clearAreaHome(bot.truth, c, 48, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    process.stdout.write(`[rf46-farm-bite e2e] BDS ${E2E_VERSION}, area cell ${area.cell}${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  /** the tally of the log lines and corrections since `logFrom` / `corr0`. */
  function tally(b: HomeBot, logFrom: number, corr0: number): Tally & { lines: string[] } {
    const lines = b.logs.slice(logFrom).filter((l) => /\beat: |item use at tick/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    const got = corrections.slice(corr0);
    // a bite's first click: its `from slot` line; refused when the next eat line says so
    let firstRefused = 0;
    let bites = 0;
    let eaten = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!/ from slot \d+/.test(lines[i]!) || (i > 0 && lines[i - 1]!.includes('clicking again'))) continue;
      bites++;
      const next = lines.slice(i + 1).find((l) => /\beat: /.test(l));
      if (next?.includes('not started by the server')) firstRefused++;
    }
    for (const l of lines) {
      const m = / food (\d+) -> (\d+)/.exec(l);
      if (l.includes('done after') && m && Number(m[2]) > Number(m[1])) eaten++;
    }
    return { bites, eaten, firstRefused, clicks: lines.filter((l) => / from slot \d+/.test(l)).length, inBite: got.filter((e) => biting.has(Number(e.tick))).map((e) => e.error ?? 0), all: got.length, lines };
  }

  const said = (t: Tally): string => `${t.bites} bites, ${t.eaten} eaten, ${t.clicks} clicks, ${t.firstRefused} first clicks not started; ${t.all} corrections, ${t.inBite.length} in a bite (${t.inBite.filter((e) => e > 0.1).length} over 0.1, worst ${Math.max(0, ...t.inBite).toFixed(3)})`;

  async function walks(label: string, drop: boolean, sprint = true): Promise<{ t: Tally & { lines: string[] }; results: (EatResult | undefined)[] }> {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    const logFrom = b.logs.length;
    const corr0 = corrections.length;
    const dropped0 = dropped;
    const results: (EatResult | undefined)[] = [];
    for (let i = 0; i < N; i++) {
      const z = c.z - 12 + 4 * (i % 6);
      await b.truth.ok('clear', [b.name]);
      await b.truth.ok('give', [b.name, 'stick', 1]); // slot 0
      await until(() => (mob.world.inventory.count('stick') >= 1 ? true : undefined), 10_000, 'stick');
      await b.truth.ok('give', [b.name, 'carrot', 32]); // slot 1
      await until(() => (mob.world.inventory.count('carrot') >= 32 ? true : undefined), 10_000, 'carrots');
      await teleport(b, { x: c.x - 30 + 0.5, y: F, z: z + 0.5 });
      if (mob.world.inventory.selected !== 0) hotbarOf(b).select(0);
      await mob.loop.waitTicks(6);
      await b.truth.ok('setfood', [b.name, 10, 0, 0]);
      await until(() => (mob.world.self.food <= 10 ? true : undefined), 5_000, 'food 10 in the model');
      const t0 = Number(mob.loop.state.tick);
      let eat: Promise<EatResult> | undefined;
      const off = mob.loop.onBeforeStep(() => {
        if (!eat && Number(mob.loop.state.tick) - t0 >= 12) {
          dropNext = drop;
          eat = kit.eater.eat({ force: true });
        }
      });
      const g = await mob.skills.goto({ type: 'block', p: { x: c.x + 10, y: F, z } }, { timeoutTicks: 1200, sprint });
      if (!g.ok) note(`walk ${i}: goto ${g.reason}`);
      results.push(await eat);
      off();
      await mob.loop.waitTicks(12);
    }
    dropNext = false;
    const t = tally(b, logFrom, corr0);
    note(`${label}: ${said(t)}; results ${results.map((r) => (r?.ok ? 'ok' : (r?.reason ?? '?'))).join(', ')}${drop ? `; ${dropped - dropped0} clicks kept from the server` : ''}${sprint ? '' : '; no sprint'}\n      ${t.lines.join('\n      ')}`);
    return { t, results };
  }

  it.skipIf(!want('walk'))('walk: bites with a switch to the food\'s slot, each 12 ticks into a 40-block walk', async () => {
    const { t, results } = await walks('walk', false);
    if (BEFORE) return;
    expect(results.filter((r) => r?.ok)).toHaveLength(N);
    expect(t.inBite.filter((e) => e > 0.1), t.lines.join('\n')).toEqual([]);
    expect(t.firstRefused).toBeLessThanOrEqual(1);
  }, 600_000);

  it.skipIf(!want('drop'))('drop: the first click of each bite never reaches the server (no answer): no slowdown, no correction over 0.1, the bite eaten at the retry (before: slowed 12 inputs, corrected)', async () => {
    const { t, results } = await walks('drop', true);
    if (BEFORE) return;
    expect(results.filter((r) => r?.ok)).toHaveLength(N);
    expect(t.firstRefused).toBe(N);
    expect(t.inBite.filter((e) => e > 0.1), t.lines.join('\n')).toEqual([]);
  }, 600_000);

  it.skipIf(!want('silent'))('silent: the first click of each bite never reaches the server on a walk with no sprint, and nothing answers it: no correction over 0.1 (before: slowed 12 inputs, corrected)', async () => {
    const { t, results } = await walks('silent', true, false);
    if (BEFORE) return;
    expect(results.filter((r) => r?.ok)).toHaveLength(N);
    expect(t.firstRefused).toBe(N);
    expect(t.inBite.filter((e) => e > 0.1), t.lines.join('\n')).toEqual([]);
  }, 600_000);

  it.skipIf(!want('farm'))('farm: a farm run\'s bites (the hoe held, the carrots in slot 1)', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    const x0 = c.x - FIELD_W / 2;
    const z0 = c.z - FIELD_D / 2;
    await clearAreaHome(b.truth, c, 20, 6);
    await truthLoaded(b.truth, 'field', [x0, F - 1, z0, FIELD_W, FIELD_D, 'carrots', 7]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]); // slot 0
    await until(() => (mob.world.inventory.count('iron_hoe') >= 1 ? true : undefined), 10_000, 'hoe');
    await b.truth.ok('give', [b.name, 'carrot', 20]); // slot 1
    await until(() => (mob.world.inventory.count('carrot') >= 20 ? true : undefined), 10_000, 'carrots');
    await teleport(b, { x: c.x + 0.5, y: F, z: z0 - 1.5 });
    await until(() => (mob.world.blockAt({ x: x0 + FIELD_W - 1, y: F, z: z0 + FIELD_D - 1 })?.name === 'carrots' ? true : undefined), 15_000, 'the field in the world model');
    await b.truth.ok('setfood', [b.name, 14, 0, 0]);
    await until(() => (mob.world.self.food <= 14 ? true : undefined), 5_000, 'food 14 in the model');
    const logFrom = b.logs.length;
    const corr0 = corrections.length;
    let polling = true;
    const poll = (async () => {
      while (polling) {
        if (!kit.eater.busy && mob.world.self.food >= 18) await b.truth.ok('setfood', [b.name, 14, 0, 0]).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 300));
      }
    })();
    const t0 = Date.now();
    kit.overrides.autoEat = true;
    await b.command('!farm');
    const proc = await until(() => (b.processes.find('farm') as FarmProcess[])[0], 10_000, 'farm process');
    const end = await Promise.race([proc.result.then((r) => String(r)), new Promise<string>((r) => setTimeout(() => r('timeout'), 240_000))]);
    if (end === 'timeout') await b.command('!stop');
    polling = false;
    await poll;
    kit.overrides.autoEat = false;
    await until(() => (kit.eater.busy ? undefined : true), 10_000, 'the bite over').catch(() => undefined);
    const t = tally(b, logFrom, corr0);
    note(`farm: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s (${proc.task.stats.harvested} harvested); ${said(t)}\n      ${t.lines.join('\n      ')}`);
    if (BEFORE) return;
    expect(end).not.toBe('timeout');
    expect(t.eaten).toBeGreaterThanOrEqual(1);
    expect(t.inBite.filter((e) => e > 0.1), t.lines.join('\n')).toEqual([]);
  }, 600_000);
});
