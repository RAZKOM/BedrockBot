// e2e (tag @bds), Track RF44 (Realm check 41), docs/movement.md "Using an item", docs/dev/farming.md "Bites": the
// automatic bite during a farm run. On the Realm 8 of 11 eat clicks of a farm run were `not started by the server` and
// 2 of 4 bites given up with the food unchanged: each click came about 0.7 s after a harvest of 60 or more crops, the
// pickups still streaming into the carrot stack the bite held (the server ignores a click whose held count is not its
// own), and the farm planted 62 carrots from that stack between the clicks. On bds-home (flat, truth pack, easy):
//   farm  a field of ripe carrots (FIELD_W x FIELD_D), randomtickspeed 0; the bot carries an iron hoe and 20 carrots
//         (one partial stack: the harvest's pickups and the planting both go through it); the food held at 14 (the kit
//         bites under 18; set back to 14 whenever a bite brought it to 18 or more, between bites); autoEat on, `!farm`.
//         Counted from the log: clicks, clicks not started by the server, bites eaten (the food rose), bites given up.
//         Now every bite is eaten and none given up (on 1e44c4d4 most were cut by the farm's plantings or given up).
//         The first click of most bites in a farm run was dropped by the server with no use event (the slot's
//         announcement and its timing ruled out by RF44_PROBE runs): Track RF48 found it is the first click into the
//         air after a use on a block (a planting, a break) and sends a throwaway click with the bite's then.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), RF44_ROUNDS (3), RF44_BEFORE=1 (the old
// code's run: only notes, no expectations), RF44_NOTES=<file>, RF44_PROBE=1 (the held stack's packets, the inputs
// around each click, the inputs with block actions and the server's use events in the notes).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import type { CorrectionEvent } from '../../src/skills/input/inputLoop.ts';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF44_BEFORE === '1';
const OUT = process.env.RF44_NOTES;
const ROUNDS = Number(process.env.RF44_ROUNDS ?? 3);
const FIELD_W = 14;
const FIELD_D = 12;
const PROBE = process.env.RF44_PROBE === '1';
/** RF44_PROBE: the held stack's packets, `<local tick> <text>`. */
const wire: string[] = [];

interface Round {
  end: string;
  secs: number;
  clicks: number;
  notStarted: number;
  eaten: number;
  givenUp: string[];
  corrections: number;
  worst: number;
  lines: string[];
}

describe.skipIf(!E2E)('@bds Track RF44: the automatic bite during a farm run is started by the server', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const corrections: CorrectionEvent[] = [];
  const seen = new Set<unknown>();

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf44Eat');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z - 10.5 });
    await b.truth.setHealth(b.name, 20);
    const mob = b.built.mobility!;
    mob.loop.onEvent((e) => {
      if (e.kind === 'correction') corrections.push(e);
    });
    if (PROBE) {
      // the packets about the held stack, with the local tick (as rf43-eat's probe)
      const t = (): number => Number(mob.loop.state.tick);
      const it = (i: { count?: number; stack_id?: number; network_id?: number } | undefined): string => `${i?.network_id ?? '?'}x${i?.count ?? '?'}#${i?.stack_id ?? '-'}`;
      b.conn.on('set_entity_data', (raw) => {
        const q = raw as unknown as { runtime_entity_id: bigint | number; metadata?: { key?: string; value?: unknown }[]; tick?: bigint | number };
        if (BigInt(q.runtime_entity_id) !== b.conn.runtimeId) return;
        const flags = q.metadata?.find((m) => m.key === 'flags')?.value as Record<string, boolean> | undefined;
        if (flags && typeof flags.action === 'boolean') wire.push(`${t()} in action ${flags.action ? 'on' : 'off'} (packet tick ${String(q.tick)})`);
      });
      const ring: string[] = [];
      let after = 0;
      const queue = b.conn.queue.bind(b.conn);
      (b.conn as unknown as { queue: (n: string, q: object) => void }).queue = (n: string, q: object) => {
        const x = q as { transaction?: { transaction_type?: string; transaction_data?: { action_type?: string; hotbar_slot?: number; held_item?: Record<string, number> } }; slot?: number; item?: Record<string, number> };
        if (n === 'inventory_transaction' && x.transaction?.transaction_data?.held_item) wire.push(`${t()} out ${x.transaction.transaction_type}/${x.transaction.transaction_data.action_type} slot ${x.transaction.transaction_data.hotbar_slot} ${it(x.transaction.transaction_data.held_item)}`);
        if (n === 'mob_equipment') wire.push(`${t()} out mob_equipment ${x.slot} ${it(x.item)}`);
        if (n === 'player_auth_input') {
          const a = q as { input_data?: string[]; tick?: bigint; move_vector?: { x: number; z: number }; position?: { x: number; y: number; z: number }; block_action?: { action?: string }[] };
          // Track RF48: the block actions (a dig's break), a line a tick
          if (a.block_action?.length) wire.push(`${t()} out block_action ${a.block_action.map((x) => x.action ?? '?').join(',')}`);
          ring.push(`${t()} auth tick ${String(a.tick)} [${(a.input_data ?? []).filter((f) => !/^(block_breaking_delay_enabled|vertical_collision|camera_relative_movement_enabled|received_server_data|is_hot_bar_only_touch|client_predicted_vehicle)$/.test(f)).join(',')}] mv ${a.move_vector ? `${a.move_vector.x.toFixed(2)},${a.move_vector.z.toFixed(2)}` : '-'}`);
          if (ring.length > 8) ring.shift();
          if (after > 0) {
            wire.push(ring.at(-1)!);
            after--;
          }
        }
        if (n === 'inventory_transaction' && (q as { transaction?: { transaction_data?: { action_type?: string } } }).transaction?.transaction_data?.action_type === 'click_air') {
          wire.push(...ring.splice(0).map((r) => `  (before) ${r}`));
          after = 10;
        }
        if (n !== 'player_auth_input' && n !== 'inventory_transaction' && n !== 'mob_equipment') wire.push(`${t()} out ${n}${n === 'interact' || n === 'container_close' || n === 'player_action' ? ` ${JSON.stringify(q, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 120)}` : ''}`);
        queue(n, q as never);
      };
      b.conn.on('inventory_slot', (raw) => {
        const q = raw as unknown as { window_id?: unknown; slot?: number; item?: Record<string, number> };
        if (q.slot !== undefined && q.slot < 9) wire.push(`${t()} in slot ${q.slot} ${it(q.item)} (window ${String(q.window_id)})`);
      });
      for (const name of ['container_open', 'container_close'] as const) b.conn.on(name as never, (raw: unknown) => wire.push(`${t()} in ${name} ${JSON.stringify(raw, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 120)}`));
      b.conn.on('inventory_content', (raw) => {
        const q = raw as unknown as { window_id?: unknown; input?: Record<string, number>[] };
        if (String(q.window_id) === 'inventory' || String(q.window_id) === '0') wire.push(`${t()} in content slot0 ${it(q.input?.[0])} slot1 ${it(q.input?.[1])}`);
      });
    }
  }, 180_000);

  afterAll(async () => {
    await homeCmd('difficulty', 'peaceful').catch(() => undefined);
    if (bot) {
      await clearAreaHome(bot.truth, c, 20, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    process.stdout.write(`[rf44-farm-eat e2e] BDS ${E2E_VERSION}, area cell ${area.cell}${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  async function round(b: HomeBot, i: number): Promise<Round> {
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    kit.overrides.autoEat = false; // (no bite while the round is set up: on from the farm's start)
    await until(() => (kit.eater.busy ? undefined : true), 10_000, 'no bite');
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
    const use0 = PROBE ? (await b.truth.ok<{ now: number }>('uselog', [Number.MAX_SAFE_INTEGER, b.name])).now : 0;
    // the food held under the kit's 18 between bites (a bite from 17 leaves 20)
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
    const proc = await until(() => (b.processes.find('farm') as FarmProcess[]).find((p) => !seen.has(p)), 10_000, 'farm process');
    seen.add(proc);
    const end = await Promise.race([proc.result.then((r) => String(r)), new Promise<string>((r) => setTimeout(() => r('timeout'), 240_000))]);
    if (end === 'timeout') await b.command('!stop');
    polling = false;
    await poll;
    kit.overrides.autoEat = false;
    await until(() => (kit.eater.busy ? undefined : true), 10_000, 'the bite over').catch(() => undefined);
    const lines = b.logs.slice(logFrom).filter((l) => /\beat: /.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    if (PROBE) {
      // each click's packets: from 30 ticks before the eater's first line to its end
      const probe = b.logs.slice(logFrom).filter((l) => /\beat: |item use at tick|place: |till|correction #/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
      const uses = (await b.truth.ok<{ now: number; events: { tick: number; kind: string; typeId: string | null }[] }>('uselog', [use0, b.name])).events;
      note(`round ${i} probe:\n      ${[...probe, `server uses (tick from the run's start): ${uses.map((u) => `${u.kind}@${u.tick - use0} ${u.typeId ?? ''}`).join(', ')}`, ...wire.splice(0)].join('\n      ')}`);
    }
    const ends = lines.filter((l) => / -> \d+/.test(l) && !l.includes('clicking again'));
    const rose = (l: string): boolean => {
      const m = / food (\d+) -> (\d+)/.exec(l);
      return m !== null && Number(m[2]) > Number(m[1]);
    };
    const got = corrections.slice(corr0);
    const r: Round = {
      end,
      secs: (Date.now() - t0) / 1000,
      clicks: lines.filter((l) => / from slot \d+/.test(l)).length,
      notStarted: lines.filter((l) => l.includes('not started by the server')).length,
      eaten: ends.filter((l) => l.includes('done after') && rose(l)).length,
      givenUp: ends.filter((l) => !(l.includes('done after') && rose(l))),
      corrections: got.length,
      worst: Math.max(0, ...got.map((e) => e.error ?? 0)),
      lines,
    };
    note(`round ${i}: farm ${r.end} in ${r.secs.toFixed(1)} s (${proc.task.stats.harvested} harvested, ${proc.task.stats.planted} planted); ${r.clicks} clicks, ${r.notStarted} not started by the server, ${r.eaten} bites eaten, ${r.givenUp.length} given up; ${r.corrections} corrections, worst ${r.worst.toFixed(3)}\n      ${lines.join('\n      ')}`);
    return r;
  }

  it('a farm run with pickups and plants through the eaten stack: every bite eaten, none given up (Realm: 8 of 11 clicks not started, 2 of 4 bites given up)', async () => {
    const b = bot!;
    await homeCmd('gamerule', 'randomtickspeed', '0');
    await homeCmd('difficulty', 'easy'); // (peaceful fills the food bar again at once)
    const rounds: Round[] = [];
    for (let i = 1; i <= ROUNDS; i++) rounds.push(await round(b, i));
    const sum = (k: 'clicks' | 'notStarted' | 'eaten'): number => rounds.reduce((n, r) => n + r[k], 0);
    note(`all: ${sum('clicks')} clicks, ${sum('notStarted')} not started, ${sum('eaten')} eaten, ${rounds.reduce((n, r) => n + r.givenUp.length, 0)} given up`);
    if (BEFORE) return;
    for (const r of rounds) {
      expect(r.end).not.toBe('timeout');
      expect(r.givenUp, r.lines.join('\n')).toEqual([]);
    }
    expect(sum('eaten')).toBeGreaterThanOrEqual(ROUNDS);
    // (the first click of most bites is still dropped by the server and the RF43 retry eats the bite: see the header)
    }, 900_000);
});
