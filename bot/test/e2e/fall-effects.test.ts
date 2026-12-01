// e2e (tag @bds), the movement effects in the bot's prediction (docs/movement.md "Effects") against bds-hard
// (udp/19154, flat world, truth pack; docker/compose.hard.yml; HARD_BDS_PORT / HARD_BDS_CONTAINER):
//   slow      Slow Falling given on the ground, a teleport 60 blocks up: the server's corrections during the fall
//   onset     a plain fall from 60, Slow Falling given in the air: the effect starts at the packet's tick
//   expiry    a 2 s Slow Falling that ends in the air: the plain fall after it, and the damage counted from there
//   jump      a jump in place with Slow Falling (the rise keeps the plain gravity)
//   edge      Slow Falling, a walk off a pillar 20 high
//   levitate  Levitation I for 3 s and III for 2 s from the ground, the fall back after it
//   boost     Jump Boost II and I, a jump in place
//   walk      Speed II (a walk and a sprint) and Slowness II, 80 ticks on the flat
//   glide     a dive with an elytra from 60, plain and with Slow Falling
//   plain     a plain fall from 60 (the control)
// Each case counts the server's corrections from the teleport's settling to the landing, keeps the server's
// own per-tick trace (truth:glidelog) and the bot's mob_effect packets; PH_OUT=<file> writes them as JSON.
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countedFall, fallDamage } from '../../src/skills/fall/damage.ts';
import { skyQuery } from '../../src/skills/fly/controller.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { bdsTarget } from './env.ts';
import { connectBot, disconnectBot, dist, sleep, type MoveBot } from './move-truth.ts';
import { PveTruth } from './pve-truth.ts';
import { consoleCommand } from './skills-truth.ts';

const E2E = process.env.BDS_E2E === '1';
const HOST = process.env.HARD_BDS_HOST ?? '127.0.0.1';
const PORT = Number(process.env.HARD_BDS_PORT ?? 19154);
const CONTAINER = process.env.HARD_BDS_CONTAINER ?? 'bds-hard';
/** Flat world: grass top at y = -61, feet at -60. */
const FEET_Y = -60;

interface ServerSample {
  tick: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ground: boolean;
  hp: number | null;
}

interface CaseRecord {
  name: string;
  corrections: { tick: number; at: number; local?: Vec3; server: Vec3; delta: Vec3; error?: number }[];
  effects: { at: number; packet: Record<string, unknown> }[];
  /** the own movement attribute (update_attributes minecraft:movement): its value, the packet's tick, the loop's tick on arrival. */
  speed: { at: number; tick: number; value: number }[];
  /** the loop's tick when the counting started. */
  startTick: number;
  local: { tick: number; pos: Vec3; vel: Vec3; onGround: boolean }[];
  server: ServerSample[];
  hpBefore: number;
  hpAfter: number;
  fallDamage: number;
  landedAfter: number;
}

describe.skipIf(!E2E)('@bds movement effects in the prediction (bds-hard)', () => {
  let bot: MoveBot;
  let pve: PveTruth;
  const out: CaseRecord[] = [];
  const summary: string[] = [];
  // a column of its own per case, far from the spawn
  const base = { x: 128 + 64 * Math.floor(Math.random() * 16), z: 128 };
  let column = 0;
  const nextColumn = (): Vec3 => ({ x: base.x + 8 * column++ + 0.5, y: FEET_Y, z: base.z + 0.5 });

  beforeAll(async () => {
    bot = await connectBot('FallFx', { target: bdsTarget(HOST, PORT), container: CONTAINER });
    pve = new PveTruth(bot.conn, CONTAINER);
    for (const c of [
      ['difficulty', 'normal'],
      ['gamerule', 'naturalregeneration', 'false'],
      ['gamerule', 'keepinventory', 'true'],
      ['gamemode', 'survival', bot.name],
    ])
      await consoleCommand(CONTAINER, ...c);
    await toGround(nextColumn());
  }, 120_000);

  afterAll(async () => {
    console.log(`[fall-effects e2e, area ${base.x},${base.z}]\n  ${summary.join('\n  ')}`);
    if (process.env.PH_OUT) writeFileSync(process.env.PH_OUT, JSON.stringify(out, (_k, v: unknown) => (typeof v === 'bigint' ? Number(v) : v), 1));
    if (bot) {
      await consoleCommand(CONTAINER, 'effect', bot.name, 'clear').catch(() => undefined);
      for (const c of [
        ['difficulty', 'peaceful'],
        ['gamerule', 'naturalregeneration', 'true'],
      ])
        await consoleCommand(CONTAINER, ...c).catch(() => undefined);
    }
    await disconnectBot(bot);
  });

  /** Teleport to `feet` and wait until the loop adopted it, the chunks are in and the body settled. */
  async function tp(feet: Vec3, settle = 10): Promise<void> {
    const seen = new Promise<void>((resolve) => {
      const off = bot.loop.onEvent((e) => {
        if (e.kind === 'teleport' && dist(e.to, feet) < 0.01) {
          off();
          resolve();
        }
      });
    });
    bot.loop.release();
    await bot.truth.tp(bot.name, feet, 0, 0);
    await seen;
    await bot.loop.waitTicks(settle);
  }

  async function toGround(feet: Vec3): Promise<void> {
    await tp(feet);
    await bot.world.waitForChunks(2, { center: feet, timeoutMs: 30_000 });
    await bot.loop.waitTicks(10);
  }

  async function effect(name: string, seconds: number, amplifier = 0): Promise<void> {
    await consoleCommand(CONTAINER, 'effect', bot.name, name, String(seconds), String(amplifier), 'true');
  }

  async function setHealth(hp: number): Promise<void> {
    await pve.setHealth(bot.name, hp);
    for (let i = 0; i < 40 && Math.abs(bot.world.self.health - hp) > 0.01; i++) await bot.loop.waitTicks(1);
  }

  /**
   * One case: `setup` on the ground (effects), `start` moves the body (a teleport up, a jump), then the
   * ticks until it stands again (at most `maxTicks`), with `during(i)` called every tick.
   */
  async function run(
    name: string,
    o: { setup?: () => Promise<void>; start: (at: Vec3) => Promise<void>; during?: (i: number) => void | Promise<void>; maxTicks?: number; minTicks?: number },
  ): Promise<CaseRecord> {
    const at = nextColumn();
    await consoleCommand(CONTAINER, 'effect', bot.name, 'clear');
    await toGround(at);
    await setHealth(20);
    const rec: CaseRecord = { name, corrections: [], effects: [], speed: [], startTick: 0, local: [], server: [], hpBefore: 0, hpAfter: 0, fallDamage: 0, landedAfter: -1 };
    const on = (bot.conn as unknown as { on(n: string, f: (p: unknown) => void): () => void }).on.bind(bot.conn);
    const offs = [
      on('mob_effect', (p) => {
        const q = p as Record<string, unknown>;
        if (BigInt(q.runtime_entity_id as bigint) !== bot.conn.runtimeId) return;
        rec.effects.push({ at: Number(bot.loop.state.tick), packet: { ...q } });
      }),
      on('update_attributes', (p) => {
        const q = p as { runtime_entity_id: bigint; tick?: bigint; attributes: { name: string; current: number }[] };
        if (BigInt(q.runtime_entity_id) !== bot.conn.runtimeId) return;
        const a = q.attributes.find((x) => x.name === 'minecraft:movement');
        if (a) rec.speed.push({ at: Number(bot.loop.state.tick), tick: Number(q.tick ?? 0), value: a.current });
      }),
    ];
    await o.setup?.();
    await bot.loop.waitTicks(4);
    const serverTick0 = await pve.now();
    const since = serverTick0;
    await bot.truth.ok('glidelog', ['start', bot.name]);
    rec.hpBefore = bot.world.self.health;
    let counting = false;
    offs.push(
      bot.loop.onEvent((e) => {
        if (e.kind === 'correction' && counting)
          rec.corrections.push({ tick: Number(e.tick), at: Number(e.receivedAt), ...(e.local ? { local: e.local } : {}), server: e.server, delta: e.delta, ...(e.error !== undefined ? { error: e.error } : {}) });
      }),
      bot.loop.onBeforeStep((tick, st) => {
        if (counting) rec.local.push({ tick: Number(st.tick), pos: { ...st.pos }, vel: { ...st.vel }, onGround: st.onGround });
        void tick;
      }),
    );
    try {
      rec.startTick = Number(bot.loop.state.tick);
      counting = true;
      await o.start(at);
      let i = 0;
      let stood = 0;
      const max = o.maxTicks ?? 400;
      for (; i < max; i++) {
        await o.during?.(i);
        await bot.loop.waitTicks(1);
        const st = bot.loop.state;
        if (st.onGround && i >= (o.minTicks ?? 3)) stood++;
        else stood = 0;
        if (stood === 1 && rec.landedAfter < 0) rec.landedAfter = i;
        if (!st.onGround) rec.landedAfter = -1;
        if (stood >= 10) break;
      }
      await bot.loop.waitTicks(10);
      counting = false;
    } finally {
      for (const off of offs) off();
    }
    await sleep(300);
    rec.hpAfter = bot.world.self.health;
    rec.fallDamage = (await pve.hurtlog(since, bot.name)).events.filter((e) => e.cause === 'fall').reduce((a, e) => a + e.damage, 0);
    const serverTick1 = await pve.now();
    for (let from = serverTick0; from <= serverTick1; from += 800) {
      const r = await bot.truth.ok<{ entries: ServerSample[] }>('glidelog', ['read', from, Math.min(from + 799, serverTick1)], 30_000);
      rec.server.push(...r.entries);
    }
    await bot.truth.ok('glidelog', ['stop']);
    out.push(rec);
    const errs = rec.corrections.map((c) => c.error ?? 0);
    summary.push(
      `${name}: ${rec.corrections.filter((c) => (c.error ?? 1) > 1e-3).length} corrections (${rec.corrections.length} with the teleport's, max error ${errs.length ? Math.max(...errs).toFixed(3) : '-'}), landed after ${rec.landedAfter} ticks, ` +
        `fall damage ${rec.fallDamage}, hp ${rec.hpBefore} -> ${rec.hpAfter}, effects ${rec.effects.map((e) => `${String(e.packet.event_id)}:${String(e.packet.effect_id)}@${String(e.packet.tick)}/${e.at}`).join(' ')}`,
    );
    return rec;
  }

  const up = (h: number) => async (at: Vec3) => {
    await bot.truth.tp(bot.name, { ...at, y: at.y + h }, 0, 0);
    // the loop adopts the teleport before the fall counts
    for (let i = 0; i < 40 && bot.loop.state.pos.y < at.y + h - 0.01; i++) await bot.loop.waitTicks(1);
    await bot.loop.waitTicks(2);
  };
  const jump = async () => {
    bot.loop.setCommand({ jump: true });
    await bot.loop.waitTicks(1);
    bot.loop.setCommand({ jump: false });
  };

  /** Corrections that moved the body (the teleport's own, error 0, left out). */
  const moved = (r: CaseRecord): number => r.corrections.filter((c) => (c.error ?? 1) > 1e-3).length;

  it('plain: a fall from 60 with no effect (the control)', async () => {
    // Resistance V: no damage (it changes no movement)
    const r = await run('plain', { setup: () => effect('resistance', 30, 4), start: up(60) });
    expect(r.landedAfter).toBeGreaterThan(0);
    expect(moved(r)).toBe(0);
  }, 120_000);

  it('slow: Slow Falling given on the ground, a teleport 60 up: no corrections, no damage', async () => {
    const r = await run('slow', { setup: () => effect('slow_falling', 60), start: up(60) });
    expect(r.landedAfter).toBeGreaterThan(100);
    expect(moved(r)).toBeLessThanOrEqual(1);
    expect(r.fallDamage).toBe(0);
  }, 120_000);

  it('onset: Slow Falling given 15 ticks into a fall from 60', async () => {
    const r = await run('onset', {
      start: up(60),
      during: async (i) => {
        if (i === 15) await effect('slow_falling', 60);
      },
    });
    expect(moved(r)).toBeLessThanOrEqual(1);
  }, 120_000);

  it('expiry: a 2 s Slow Falling ends in the air: the damage counts from its last tick', async () => {
    const top = FEET_Y + 20;
    const r = await run('expiry', { setup: () => effect('slow_falling', 2), start: up(20) });
    expect(moved(r)).toBeLessThanOrEqual(1);
    // the fall's first input: the one that leaves the body at the top (feet y in float32) moving down; the effect's
    // last input: its add tick + duration
    const add = r.effects.find((e) => e.packet.event_id === 'add' && e.packet.effect_id === 27)!.packet;
    const last = Number(add.tick) + Number(add.duration);
    const first = r.local.find((l) => Math.abs(l.pos.y - top) < 1e-3 && l.vel.y < 0 && !l.onGround)!.tick;
    const model = fallDamage(20, 'grass_block', 1, last - first + 1);
    summary.push(`  expiry: Slow Falling for the fall's first ${last - first + 1} ticks: model ${model} HP, server ${r.fallDamage} (plain: ${fallDamage(20)}, counted ${countedFall(20).toFixed(2)})`);
    expect(r.fallDamage).toBe(model);
  }, 120_000);

  it('jump: a jump in place with Slow Falling', async () => {
    const r = await run('jump-slow', { setup: () => effect('slow_falling', 60), start: jump, minTicks: 5 });
    expect(moved(r)).toBe(0);
  }, 60_000);

  it('edge: Slow Falling, a walk off a pillar 20 high (the step off the edge falls with 0.08)', async () => {
    let top: Vec3 | undefined;
    const r = await run('edge-slow', {
      setup: async () => {
        const at = bot.loop.state.pos;
        const x = Math.floor(at.x);
        const z = Math.floor(at.z);
        await bot.truth.fill({ x, y: FEET_Y, z }, { x, y: FEET_Y + 19, z }, 'stone');
        top = { x: x + 0.5, y: FEET_Y + 20, z: z + 0.5 };
        await tp(top, 20);
        await effect('slow_falling', 60);
      },
      start: async () => {
        bot.loop.setCommand({ forward: 1, yaw: -90 });
        for (let i = 0; i < 20 && bot.loop.state.onGround; i++) await bot.loop.waitTicks(1);
        bot.loop.setCommand({ forward: 0 });
      },
      minTicks: 5,
    });
    if (top) await bot.truth.fill({ x: Math.floor(top.x), y: FEET_Y, z: Math.floor(top.z) }, { x: Math.floor(top.x), y: FEET_Y + 19, z: Math.floor(top.z) }, 'air');
    expect(moved(r)).toBeLessThanOrEqual(1);
    expect(r.fallDamage).toBe(0);
  }, 60_000);

  it('levitate: Levitation I for 3 s from the ground, and the fall back', async () => {
    const r = await run('levitate', { setup: () => effect('levitation', 3), start: () => bot.loop.waitTicks(1), minTicks: 70, maxTicks: 300 });
    expect(moved(r)).toBe(0);
  }, 60_000);

  it('levitate: Levitation III for 2 s from the ground, and the fall back', async () => {
    const r = await run('levitate3', { setup: () => effect('levitation', 2, 2), start: () => bot.loop.waitTicks(1), minTicks: 50, maxTicks: 300 });
    expect(moved(r)).toBe(0);
  }, 60_000);

  for (const amp of [1, 0])
    it(`boost: Jump Boost ${amp === 1 ? 'II' : 'I'}, a jump in place`, async () => {
      const r = await run(`jump-boost${amp + 1}`, { setup: () => effect('jump_boost', 60, amp), start: jump, minTicks: 5 });
      expect(moved(r)).toBe(0);
    }, 60_000);

  for (const c of [
    { name: 'speed2', effect: 'speed', sprint: false },
    { name: 'speed2-sprint', effect: 'speed', sprint: true },
    { name: 'slowness2', effect: 'slowness', sprint: false },
  ])
    it(`walk: ${c.effect} II, ${c.sprint ? 'a sprint' : 'a walk'} of 80 ticks`, async () => {
      const r = await run(c.name, {
        setup: () => effect(c.effect, 60, 1),
        start: () => {
          bot.loop.setCommand({ forward: 1, sprint: c.sprint, yaw: 0 });
          return Promise.resolve();
        },
        during: (i) => {
          if (i === 80) bot.loop.setCommand({ forward: 0, sprint: false });
        },
        minTicks: 90,
      });
      expect(moved(r)).toBe(0);
    }, 60_000);

  for (const slow of [false, true])
    it(`glide: a dive at pitch 30 from 60 up${slow ? ' with Slow Falling (300 ticks)' : ''}`, async () => {
      (bot.loop as unknown as { canGlide: () => boolean }).canGlide = () => true;
      const base = bot.loop.world;
      bot.loop.world = skyQuery(base);
      try {
        const r = await run(slow ? 'glide-slow' : 'glide', {
          setup: async () => {
            await bot.truth.ok('equip', [bot.name, 'Chest', 'elytra']);
            await effect('resistance', 30, 4);
            if (slow) await effect('slow_falling', 60);
          },
          start: async (at) => {
            await up(60)(at);
            bot.loop.setCommand({ glide: true, pitch: 30, yaw: 0 });
          },
          maxTicks: slow ? 300 : 600,
        });
        expect(moved(r)).toBeLessThanOrEqual(1);
      } finally {
        bot.loop.setCommand({ glide: false, pitch: 0 });
        bot.loop.world = base;
        await bot.truth.ok('equip', [bot.name, 'Chest', 'air']);
        (bot.loop as unknown as { canGlide: () => boolean }).canGlide = () => false;
      }
    }, 120_000);
});
