// e2e (tag @bds), Track RF43 (Realm check 40), docs/movement.md "Using an item": a bite while walking that the server
// never starts. On the Realm the farm's walks had 3 bursts of 15 corrections, each from `eat: carrot from slot 1` to
// `eat: carrot timeout` (food unchanged after the 47-tick limit), the server 0.71 to 0.76 ahead every ~6 ticks: the model
// slowed the body for a bite (RF40's item-use slowdown) the server did not start. And bites at food 17 said `done after
// 4 ticks, food 17 -> 17` while the farm planted from the same stack.
// On bds-home (flat, truth pack): each bite logs the server's own use events (truth uselog), the own actor flag `action`
// (set_entity_data) and the clientbound item_release with the local tick, the corrections and the eater's line.
//   walk     a bite 12 ticks into a 40-block walk (food 10: the kit's urgent bite)
//   pickup   the same, with a carrot lying on every cell of the way (pickups into the held stack at the click)
//   stale    the same, the model's count of the held stack one over the server's at the click (a pickup the server made
//            whose slot update is still on its way: deterministic)
//   slot     the server's selected slot moved off the food's (a mob_equipment the model does not know of) before the bite
//   plant    a bite standing, a carrot planted from the same stack 6 ticks into it
//   raw      standing, raw packets: a click echoing the held stack with a wrong count / stack id, a mob_equipment to the
//            food's slot echoing a wrong count / stack id (the server's held slot read with truth held)
// RF43_PROBE=1 prints every event. Env: RF43_ONLY=walk,pickup,stale,slot,plant,raw (raw only with RF43_PROBE=1).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import type { CorrectionEvent } from '../../src/skills/input/inputLoop.ts';
import { useItemTransaction, type EatResult } from '../../src/skills/survival/eat.ts';
import type { ItemV4 } from '../../src/world/packets.ts';
import type { Hotbar } from '../../src/world/hotbar.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, until, type HomeBot } from './home-truth.ts';

const PROBE = process.env.RF43_PROBE === '1';
const want = (k: string): boolean => process.env.RF43_ONLY === undefined || process.env.RF43_ONLY.split(',').includes(k);
const G = FEET_Y - 1;
/** the PvE hotbar the skills were given (BotSkills.attach). */
const hotbarOf = (b: HomeBot): Hotbar => (b.built.mobility!.skills as unknown as { parts: { hotbar?: Hotbar } }).parts.hotbar!;

interface Bite {
  cond: string;
  result: EatResult | undefined;
  clickTick: number;
  /** server use events (truth uselog): kind and the server tick relative to the first. */
  uses: string[];
  /** own `action` flag changes: value at local tick (relative to the click). */
  flags: string[];
  /** clientbound item_release (consume) at local ticks relative to the click. */
  releases: number[];
  corr: CorrectionEvent[];
  lines: string[];
  wire: string[];
}

describe.skipIf(!E2E)('@bds Track RF43: a bite while walking the server does not start', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  const bites: Bite[] = [];
  let bot: HomeBot | undefined;
  const corrections: CorrectionEvent[] = [];
  const flagLog: { tick: number; action: boolean | undefined }[] = [];
  const releaseLog: number[] = [];
  /** the packets about the held stack: out (click, mob_equipment) and in (slot 1 updates), with the local tick. */
  const wire: { tick: number; text: string }[] = [];

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf43Eat');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: c.x + 0.5, y: FEET_Y, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 48, 6);
    await b.truth.setHealth(b.name, 20);
    survivalKitOf(b.task)!.overrides.autoEat = false; // (the probe's bites only)
    const mob = b.built.mobility!;
    mob.loop.onEvent((e) => {
      if (e.kind === 'correction') corrections.push(e);
      const u = e as { kind: string; state?: string; tick?: bigint; replayed?: number };
      if (u.kind === 'use') wire.push({ tick: Number(mob.loop.state.tick), text: `loop: ${u.state} (packet tick ${String(u.tick)}, local ${String(mob.loop.state.tick)}, replayed ${u.replayed})` });
    });
    b.conn.on('set_entity_data', (raw) => {
      const p = raw as unknown as { runtime_entity_id: bigint | number; metadata?: { key?: string; value?: unknown }[]; tick?: bigint | number };
      if (BigInt(p.runtime_entity_id) !== b.conn.runtimeId) return;
      const flags = p.metadata?.find((m) => m.key === 'flags')?.value as Record<string, boolean> | undefined;
      if (flags) flagLog.push({ tick: Number(mob.loop.state.tick), action: flags.action });
      if (flags && typeof flags.action === 'boolean') wire.push({ tick: Number(mob.loop.state.tick), text: `in action ${flags.action ? 'on' : 'off'} (packet tick ${String(p.tick)}, local ${String(mob.loop.state.tick)})` });
    });
    b.conn.on('inventory_transaction', (raw) => {
      const p = raw as unknown as { transaction?: { transaction_type?: string } };
      if (p.transaction?.transaction_type === 'item_release') releaseLog.push(Number(mob.loop.state.tick));
    });
    const it = (i: { count?: number; stack_id?: number; network_id?: number } | undefined): string => `${i?.network_id ?? '?'}x${i?.count ?? '?'}#${i?.stack_id ?? '-'}`;
    const queue = b.conn.queue.bind(b.conn);
    (b.conn as unknown as { queue: (n: string, p: object) => void }).queue = (n: string, p: object) => {
      const q = p as { transaction?: { transaction_type?: string; transaction_data?: { action_type?: string; hotbar_slot?: number; held_item?: Record<string, number> } }; slot?: number; item?: Record<string, number> };
      if (n === 'inventory_transaction' && q.transaction?.transaction_data?.held_item) wire.push({ tick: Number(mob.loop.state.tick), text: `out ${q.transaction.transaction_type}/${q.transaction.transaction_data.action_type} slot ${q.transaction.transaction_data.hotbar_slot} ${it(q.transaction.transaction_data.held_item)}` });
      if (n === 'mob_equipment') wire.push({ tick: Number(mob.loop.state.tick), text: `out mob_equipment ${q.slot} ${it(q.item)}` });
      queue(n, p as never);
    };
    b.conn.on('inventory_slot', (raw) => {
      const p = raw as unknown as { window_id?: unknown; slot?: number; item?: Record<string, number> };
      if (p.slot !== undefined && p.slot < 9) wire.push({ tick: Number(mob.loop.state.tick), text: `in slot ${p.slot} ${it(p.item)} (window ${String(p.window_id)})` });
    });
    b.conn.on('inventory_content', (raw) => {
      const p = raw as unknown as { window_id?: unknown; input?: Record<string, number>[] };
      if (String(p.window_id) === 'inventory' || String(p.window_id) === '0') wire.push({ tick: Number(mob.loop.state.tick), text: `in content slot1 ${it(p.input?.[1])}` });
    });
    b.conn.on('item_stack_response', (raw) => wire.push({ tick: Number(mob.loop.state.tick), text: `in item_stack_response ${JSON.stringify(raw, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 160)}` }));
  }, 180_000);

  afterAll(async () => {
    await homeCmd('difficulty', 'peaceful').catch(() => undefined);
    const lines = bites.map((x) => {
      const worst = Math.max(0, ...x.corr.map((e) => e.error ?? 0));
      const r = x.result;
      return `${x.cond}: ${r?.ok ? `ok ${r.ticks} ticks` : (r?.reason ?? '?')} food ${r?.foodBefore}->${r?.foodAfter}; server uses [${x.uses.join(', ')}]; action [${x.flags.join(', ')}]; release [${x.releases.join(', ')}]; ${x.corr.length} corrections, worst ${worst.toFixed(3)}${PROBE ? `\n      ${[...x.lines, ...x.wire].join('\n      ')}` : ''}`;
    });
    process.stdout.write(`[rf43-eat e2e] BDS ${E2E_VERSION}, area cell ${area.cell}\n  ${[...notes, ...lines].join('\n  ')}\n`);
    if (bot) {
      await clearAreaHome(bot.truth, c, 48, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
  }, 120_000);

  async function stock(b: HomeBot): Promise<void> {
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'stick', 1]); // slot 0
    await until(() => (b.built.mobility!.world.inventory.count('stick') >= 1 ? true : undefined), 10_000, 'stick');
    await b.truth.ok('give', [b.name, 'carrot', 32]); // slot 1
    await until(() => (b.built.mobility!.world.inventory.count('carrot') >= 32 ? true : undefined), 10_000, 'carrots');
    const mob = b.built.mobility!;
    if (mob.world.inventory.selected !== 1) hotbarOf(b).select(1);
    await mob.loop.waitTicks(4);
  }

  /** one bite: `walk` (a 40-block walk east on row z, the bite 12 ticks in) or standing; `during(tick)` each tick of it. */
  async function bite(b: HomeBot, cond: string, z: number, opts: { walk: boolean; before?: () => Promise<void>; during?: (t: number) => void; atClick?: () => void }): Promise<Bite> {
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    await b.truth.ok('setfood', [b.name, 20, 5, 0]);
    await teleport(b, { x: c.x - 30 + 0.5, y: FEET_Y, z: z + 0.5 });
    await opts.before?.();
    await b.truth.ok('setfood', [b.name, 10, 0, 0]);
    await until(() => (mob.world.self.food <= 10 ? true : undefined), 5_000, 'food 10 in the model');
    const use0 = (await b.truth.ok<{ now: number }>('uselog', [Number.MAX_SAFE_INTEGER, b.name])).now;
    const from = corrections.length;
    const logFrom = b.logs.length;
    const f0 = flagLog.length;
    const r0 = releaseLog.length;
    const w0 = wire.length;
    const t0 = Number(mob.loop.state.tick);
    let clickTick = 0;
    let eat: Promise<EatResult> | undefined;
    const off = mob.loop.onBeforeStep(() => {
      const t = Number(mob.loop.state.tick);
      if (!eat && (!opts.walk || t - t0 >= 12)) {
        clickTick = t;
        opts.atClick?.();
        eat = kit.eater.eat({ force: true });
      } else if (eat) opts.during?.(t - clickTick);
    });
    if (opts.walk) {
      const g = await mob.skills.goto({ type: 'block', p: { x: c.x + 10, y: FEET_Y, z } }, { timeoutTicks: 1200 });
      if (!g.ok) notes.push(`${cond}: goto ${g.reason}`);
    } else await until(() => (eat ? true : undefined), 5_000, 'bite started');
    const result = await eat;
    off();
    await mob.loop.waitTicks(10);
    const uses = (await b.truth.ok<{ events: { tick: number; kind: string; typeId: string | null }[] }>('uselog', [use0, b.name])).events;
    const ref = uses[0]?.tick ?? 0;
    const x: Bite = {
      cond,
      result,
      clickTick,
      uses: uses.map((u) => `${u.kind}${u.typeId === 'minecraft:carrot' ? '' : `(${u.typeId})`}@${u.tick - ref}`),
      flags: flagLog.slice(f0).filter((e) => e.action !== undefined).map((e) => `${e.action ? 'on' : 'off'}@${e.tick - clickTick}`),
      releases: releaseLog.slice(r0).map((t) => t - clickTick),
      corr: corrections.slice(from),
      lines: b.logs.slice(logFrom).filter((l) => /\beat: |correction #|item use at tick/.test(l)).map((l) => l.replace(/^\S+ \w+ /, '')),
      wire: wire.slice(w0).filter((w) => w.tick - clickTick >= -20 && w.tick - clickTick <= 50).map((w) => `${w.tick - clickTick}: ${w.text}`),
    };
    bites.push(x);
    return x;
  }

  it('a bite while walking is eaten: a stale count, pickups, a slot the server moved; a plant from the stack is no bite (Realm: timeouts and 0.7 corrections)', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await homeCmd('difficulty', 'easy'); // (peaceful fills the food bar again at once)
    let row = c.z - 24;
    if (want('walk')) {
      for (let i = 0; i < 3; i++) {
        await stock(b);
        await bite(b, 'walk', (row += 3), { walk: true });
      }
    }
    if (want('pickup')) {
      for (let i = 0; i < Number(process.env.RF43_PICKUPS ?? 4); i++) {
        await stock(b);
        const z = (row += 3);
        await bite(b, 'pickup', z, {
          walk: true,
          before: async () => {
            for (let x = c.x - 27; x <= c.x + 8; x++) await b.truth.ok('spawnitem', [x + 0.5, FEET_Y + 0.2, z + 0.5, 'carrot', 1]);
          },
        });
      }
    }
    if (want('stale')) {
      for (let i = 0; i < 3; i++) {
        await stock(b);
        await bite(b, 'stale', (row += 3), {
          walk: true,
          atClick: () => {
            const st = mob.world.inventory.slots[1] as { count: number } | null;
            if (st) st.count += 1; // (the server's slot update for a pickup not here yet)
          },
        });
      }
    }
    if (want('slot')) {
      for (let i = 0; i < 2; i++) {
        await stock(b);
        await bite(b, 'slot', (row += 3), {
          walk: true,
          before: async () => {
            // the server's selected slot to 0 (the stick); the model still holds slot 1 (the carrots)
            b.conn.queue('mob_equipment', { runtime_entity_id: b.conn.runtimeId, item: hotbarOf(b).rawItem(0), slot: 0, selected_slot: 0, window_id: 'inventory' });
            await mob.loop.waitTicks(4);
          },
        });
        hotbarOf(b).select(1);
      }
    }
    if (want('plant')) {
      for (let i = 0; i < 2; i++) {
        await stock(b);
        const z = (row += 3);
        let planted: Promise<unknown> | undefined;
        await bite(b, 'plant', z, {
          walk: false,
          before: async () => {
            await b.truth.ok('fill', [c.x - 29, G, z, c.x - 29, G, z, 'farmland']);
            await mob.loop.waitTicks(4);
          },
          during: (t) => {
            if (t === 6 && !planted) planted = mob.skills.place({ x: c.x - 29, y: FEET_Y, z }, { item: 'carrot', look: false });
          },
        });
        await planted;
      }
    }
    if (want('raw') && PROBE) {
      const held = async (): Promise<string> => {
        const h = await b.truth.ok<{ selectedSlot: number | null; typeId: string | null; amount: number | null }>('held', [b.name]);
        return `${h.selectedSlot} ${h.typeId?.replace('minecraft:', '') ?? '-'} ${h.amount ?? '-'}`;
      };
      const eye = () => ({ x: mob.loop.state.pos.x, y: mob.loop.state.pos.y + 1.62, z: mob.loop.state.pos.z });
      const rawUse = async (label: string, change: (i: ItemV4) => ItemV4): Promise<void> => {
        await stock(b);
        await b.truth.ok('setfood', [b.name, 10, 0, 0]);
        await until(() => (mob.world.self.food <= 10 ? true : undefined), 5_000, 'food 10 in the model');
        const use0 = (await b.truth.ok<{ now: number }>('uselog', [Number.MAX_SAFE_INTEGER, b.name])).now;
        const f0 = flagLog.length;
        const w0 = wire.length;
        const t0 = Number(mob.loop.state.tick);
        const item = change(hotbarOf(b).rawItem(1)!);
        b.conn.queue('inventory_transaction', useItemTransaction({ hotbarSlot: 1, held: item, eye: eye() }));
        await mob.loop.waitTicks(45);
        const uses = (await b.truth.ok<{ events: { tick: number; kind: string }[] }>('uselog', [use0, b.name])).events;
        const ref = uses[0]?.tick ?? 0;
        notes.push(`raw click ${label} (count ${item.count}, stack ${String(item.stack_id)}): server uses [${uses.map((u) => `${u.kind}@${u.tick - ref}`).join(', ')}]; action [${flagLog.slice(f0).filter((e) => e.action !== undefined).map((e) => `${e.action ? 'on' : 'off'}@${e.tick - t0}`).join(', ')}]; food ${mob.world.self.food}${PROBE ? `\n      ${wire.slice(w0).map((w) => `${w.tick - t0}: ${w.text}`).join('\n      ')}` : ''}`);
      };
      await rawUse('as the server has it', (i) => i);
      await rawUse('count + 3', (i) => ({ ...i, count: i.count + 3 }));
      await rawUse('count - 3', (i) => ({ ...i, count: i.count - 3 }));
      await rawUse('stack id + 7', (i) => ({ ...i, stack_id: (i.stack_id ?? 0) + 7 }));
      const rawEquip = async (label: string, change: (i: ItemV4) => ItemV4): Promise<void> => {
        await stock(b);
        hotbarOf(b).select(0);
        await mob.loop.waitTicks(4);
        const before = await held();
        const item = change(hotbarOf(b).rawItem(1)!);
        b.conn.queue('mob_equipment', { runtime_entity_id: b.conn.runtimeId, item, slot: 1, selected_slot: 1, window_id: 'inventory' });
        await mob.loop.waitTicks(6);
        notes.push(`raw mob_equipment to slot 1 ${label} (count ${item.count}, stack ${String(item.stack_id)}): held before ${before}, after ${await held()}`);
      };
      await rawEquip('as the server has it', (i) => i);
      await rawEquip('count + 3', (i) => ({ ...i, count: i.count + 3 }));
      await rawEquip('stack id + 7', (i) => ({ ...i, stack_id: (i.stack_id ?? 0) + 7 }));
      await rawEquip('air', () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }) as unknown as ItemV4);
    }
    await homeCmd('difficulty', 'peaceful');
    // before (9435b5cc): a bite the server did not start (stale count, a pickup racing the click, the server's slot
    // moved) timed out after 47 ticks with 5 or 6 corrections of 0.85 to 1.17; a plant from the stack mid-bite said
    // `ok` with the food unchanged. Now the bite is clicked again at once and eaten, the model never slowed for long.
    for (const x of bites) {
      const r = x.result;
      const worst = Math.max(0, ...x.corr.map((e) => e.error ?? 0));
      if (x.cond === 'plant') {
        expect(r?.ok && r.foodAfter === r.foodBefore, `${x.cond}: ok with the food unchanged`).toBeFalsy();
        continue;
      }
      expect(r?.ok, `${x.cond}: ${r?.reason}`).toBe(true);
      expect((r?.foodAfter ?? 0) > (r?.foodBefore ?? 0), `${x.cond}: food ${r?.foodBefore} -> ${r?.foodAfter}`).toBe(true);
      expect(x.corr.length, `${x.cond}: corrections`).toBeLessThanOrEqual(4);
      expect(worst, `${x.cond}: worst correction`).toBeLessThan(0.3);
    }
    expect(bites.length).toBeGreaterThan(0);
  }, 900_000);
});
