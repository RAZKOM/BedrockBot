// e2e (tag @bds), Track BW1 (docs/dev/pve.md "The bow", decision 0172): the server's numbers for the bot's own bow and
// crossbow, measured on bds-pve (flat world, midnight, no natural spawns). Every case is a measurement: it prints one
// `bowprobe ...` line a shot (and appends it to BOW_PROBE_OUT) and asserts only that it ran. BOW_PROBE_ONLY=draw,... runs only
// the named cases (the first word of each title).
//   draw      the bow held for 2 to 40 ticks, then let go, at pitch 0 and -30: the arrow's spawn point and speed (truth
//             combatlog `throw`), its path tick by tick (truth watch), the use duration the server counted (truth uselog), the
//             arrows used
//   damage    a zombie held in place 6 to 30 blocks off, full draws aimed by the bow module: hits, misses, the damage
//             (truth hurtlog), the flight ticks
//   moving    free mobs: a zombie and a creeper walking in, a skeleton strafing: the lead
//   ammo      the arrows used by a plain bow, by an Infinity bow (the last arrow too), a draw with no arrow
//   crossbow  a crossbow charged (held 10 to 40 ticks), its state, a click that fires it, the bolt's speed and damage
import { afterAll, beforeAll, describe, expect, it as vit } from 'vitest';
import { appendFileSync } from 'node:fs';
import type { Vec3 } from '../../src/world/types.ts';
import { releaseItemTransaction, useItemTransaction } from '../../src/skills/survival/eat.ts';
import { wireItemOf } from '../../src/skills/place/place.ts';
import { aimAt, ARROW_MODEL, arrowsCarried, type ArrowModel } from '../../src/skills/combat/bow.ts';
import { centre, cleanSpot, E2E, FEET_Y, prepareServer, privateArea, pveCmd, sleep, startPveBot, teleport, tracked, until, type PveBot } from './pve-truth.ts';

const OUT = process.env.BOW_PROBE_OUT;
const only = (process.env.BOW_PROBE_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const it = (title: string, fn: () => Promise<void>, ms?: number): void => {
  const key = title.split(/[: ]/)[0]!;
  (only.length && !only.includes(key) ? vit.skip : vit)(title, fn, ms);
};

interface CRec {
  tick: number;
  kind: string;
  player: string | null;
  entityId: string | null;
  typeId: string | null;
  item: string | null;
  distance: number | null;
  location: Vec3 | null;
  velocity?: Vec3 | null;
}
interface WSample {
  tick: number;
  location: Vec3;
  velocity: Vec3;
}
interface URec {
  tick: number;
  kind: string;
  player: string;
  typeId: string;
  useDuration: number;
}
interface MRec {
  tick: number;
  victimId: string;
  victimType: string;
  damage: number;
  cause: string;
  damagerName: string | null;
  distance: number | null;
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const EYE = 1.62;

describe.skipIf(!E2E)('@bds bow probe: the bot own bow and crossbow on BDS (Track BW1)', () => {
  let bot: PveBot | undefined;
  const area = privateArea();
  const note = (s: string): void => {
    console.log(`bowprobe ${s}`);
    if (OUT) appendFileSync(OUT, `${s}\n`, 'utf8');
  };
  let spot = 0;
  const nextSpot = (): Vec3 => {
    const i = spot++;
    return { x: area.x - 100 + 64 * (i % 4), y: FEET_Y, z: area.z - 100 + 64 * Math.floor(i / 4) };
  };
  const loop = (b: PveBot) => b.built.mobility!.loop;
  const inv = (b: PveBot) => b.built.mobility!.world.inventory;

  beforeAll(async () => {
    await prepareServer();
    bot = await startPveBot('Bow');
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.cleanup().catch(() => undefined);
      await bot.stop();
    }
  }, 60_000);

  async function fresh(b: PveBot): Promise<Vec3> {
    const at = nextSpot();
    const c = centre(at);
    await teleport(b, c);
    await cleanSpot(b, c, { r: 32, up: 12, entities: 72 });
    await b.truth.setHealth(b.name, 20);
    return c;
  }

  async function giveKit(b: PveBot, items: [string, number][]): Promise<void> {
    await b.truth.ok('clear', [b.name]);
    for (const [it, n] of items) await b.truth.ok('give', [b.name, it, n]);
    await until(() => (items.every(([it]) => inv(b).slots.some((s) => s?.name === it)) ? true : undefined), 8_000, 'the kit in the inventory model');
  }

  const slotOf = (b: PveBot, name: string): number => inv(b).slots.findIndex((s, i) => i < 9 && s?.name === name);
  const held = (b: PveBot, slot: number) => wireItemOf(inv(b).slots[slot], inv(b).rawItem(0, slot) ?? b.pve.hotbar.rawItem(slot));
  const eye = (b: PveBot): Vec3 => {
    const p = loop(b).state.pos;
    return { x: p.x, y: p.y + EYE, z: p.z };
  };
  const now = async (b: PveBot): Promise<number> => (await b.truth.ok<{ now: number }>('combatlog', [Number.MAX_SAFE_INTEGER, '*'])).now;
  const clog = async (b: PveBot, since: number): Promise<CRec[]> => (await b.truth.ok<{ events: CRec[] }>('combatlog', [since, '*'], 20_000)).events;
  const ulog = async (b: PveBot, since: number): Promise<URec[]> => (await b.truth.ok<{ events: URec[] }>('uselog', [since, b.name], 20_000)).events;
  const mlog = async (b: PveBot, since: number): Promise<MRec[]> => (await b.truth.ok<{ events: MRec[] }>('meleelog', [since, b.name], 20_000)).events;

  /**
   * Draw for `ticks`, holding the aim, then let go. Returns the arrow's unique id seen by the bot's own world (add_entity of
   * an arrow within 3 of the eye within 4 ticks of the release), which the truth pack's ids equal.
   */
  async function shoot(b: PveBot, slot: number, ticks: number, aim: () => { yaw: number; pitch: number }, o: { click?: boolean } = {}): Promise<string | undefined> {
    const l = loop(b);
    if (inv(b).selected !== slot) {
      b.pve.hotbar.select(slot);
      await l.waitTicks(2);
    }
    let a = aim();
    l.setCommand({ ...a, forward: 0, strafe: 0, sprint: false, jump: false, sneak: false });
    await l.waitTicks(2);
    let arrow: string | undefined;
    const off = b.conn.on('add_entity', (p: Record<string, unknown>) => {
      const t = typeof p.entity_type === 'string' ? p.entity_type : '';
      if (!/arrow|thrown_trident|fireworks/.test(t)) return;
      const pos = p.position as Vec3;
      const e = eye(b);
      if (Math.hypot(pos.x - e.x, pos.y - e.y, pos.z - e.z) < 3) arrow ??= String(p.unique_id);
    });
    b.conn.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: held(b, slot), eye: eye(b) }));
    for (let k = 0; k < ticks; k++) {
      a = aim();
      l.setCommand({ yaw: a.yaw, pitch: a.pitch });
      await l.waitTicks(1);
    }
    if (o.click) b.conn.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: held(b, slot), eye: eye(b) }));
    else b.conn.queue('inventory_transaction', releaseItemTransaction({ hotbarSlot: slot, held: held(b, slot), eye: eye(b) }));
    for (let k = 0; k < 6 && !arrow; k++) await l.waitTicks(1);
    off();
    if (arrow) await b.truth.ok('watch', [arrow, 120]).catch(() => undefined);
    return arrow;
  }

  /** The arrow's path: v_{n+1} against v_n, horizontal and vertical (drag and gravity), and the position steps. */
  function fit(samples: WSample[]): { drag: number; g: number; gAfter: number; n: number } {
    const dr: number[] = [];
    const gs: number[] = [];
    const ga: number[] = [];
    for (let i = 0; i + 1 < samples.length; i++) {
      const a = samples[i]!;
      const c = samples[i + 1]!;
      if (c.tick !== a.tick + 1) continue;
      const ha = Math.hypot(a.velocity.x, a.velocity.z);
      const hc = Math.hypot(c.velocity.x, c.velocity.z);
      if (ha < 0.05 || hc < 0.05) continue;
      const d = hc / ha;
      if (d > 1.0001 || d < 0.9) continue; // landed / bounced
      dr.push(d);
      gs.push(a.velocity.y * d - c.velocity.y); // v' = v * d - g
      ga.push(a.velocity.y - c.velocity.y / d); // v' = (v - g) * d
    }
    const med = (xs: number[]): number => (xs.length ? [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)]! : NaN);
    return { drag: r3(med(dr)), g: r3(med(gs) * 1000) / 1000, gAfter: r3(med(ga) * 1000) / 1000, n: dr.length };
  }

  it('draw: the arrow per draw time (speed, path, use duration)', async () => {
    const b = bot!;
    await fresh(b);
    await giveKit(b, [['bow', 1], ['arrow', 64]]);
    const slot = slotOf(b, 'bow');
    expect(slot).toBeGreaterThanOrEqual(0);
    for (const pitch of [0, -30]) {
      for (const ticks of [2, 3, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 25, 30, 40]) {
        const c = await fresh(b);
        const arrows0 = arrowsCarried(inv(b).slots);
        const t0 = await now(b);
        const id = await shoot(b, slot, ticks, () => ({ yaw: 0, pitch }));
        await sleep(pitch === 0 ? 1500 : 4500);
        const recs = await clog(b, t0);
        const thr = recs.find((r) => r.kind === 'throw' && r.typeId === 'minecraft:arrow' && (id === undefined || r.entityId === id));
        const land = thr ? recs.find((r) => r.kind === 'land' && r.entityId === thr.entityId) : undefined;
        const uses = await ulog(b, t0);
        const w = id ? (await b.truth.ok<{ samples: WSample[] }>('watchlog', [id, 0])).samples : [];
        const f = fit(w);
        const e = { x: c.x, y: FEET_Y + EYE, z: c.z };
        const v = thr?.velocity;
        const sp = v ? Math.hypot(v.x, v.y, v.z) : NaN;
        await until(() => (arrowsCarried(inv(b).slots) !== arrows0 || !thr ? true : undefined), 2000, 'arrow count').catch(() => undefined);
        note(
          JSON.stringify({
            case: 'draw',
            pitch,
            ticks,
            fired: !!thr,
            spawnTick: thr ? thr.tick - t0 : null,
            spawn: thr?.location ? { dx: r3(thr.location.x - e.x), dy: r3(thr.location.y - e.y), dz: r3(thr.location.z - e.z) } : null,
            vel: v ?? null,
            speed: r3(sp),
            land: land?.location ? { dz: r3(land.location.z - e.z), dy: r3(land.location.y - FEET_Y), ticks: land.tick - (thr?.tick ?? 0) } : null,
            fit: f,
            path: w.slice(0, 6).map((s) => [s.tick - (thr?.tick ?? 0), r3(s.location.z - e.z), r3(s.location.y - e.y), r3(s.velocity.z), r3(s.velocity.y)]),
            uses: uses.map((u) => `${u.kind}:${u.typeId.replace('minecraft:', '')}:${u.useDuration}`),
            arrows: `${arrows0} -> ${arrowsCarried(inv(b).slots)}`,
          }),
        );
      }
    }
  }, 900_000);

  async function heldZombie(b: PveBot, at: Vec3): Promise<{ id: string; rid: bigint }> {
    const z = await b.truth.summon('zombie', at);
    await b.truth.effect(z.entityId, 'slowness', 120, 255);
    const rid = await tracked(b, z);
    return { id: z.entityId, rid };
  }

  async function aimedShots(b: PveBot, kase: string, model: ArrowModel, dists: number[], o: { free?: string; dy?: number } = {}): Promise<void> {
    const slot = slotOf(b, 'bow');
    for (const d of dists) {
      for (let rep = 0; rep < 3; rep++) {
        const c = await fresh(b);
        await b.truth.ok('give', [b.name, 'arrow', 8]);
        const zat = { x: c.x, y: FEET_Y + (o.dy ?? 0), z: c.z + d };
        if (o.dy) await b.truth.fill({ x: Math.floor(zat.x) - 1, y: FEET_Y, z: Math.floor(zat.z) - 1 }, { x: Math.floor(zat.x) + 1, y: FEET_Y + o.dy - 1, z: Math.floor(zat.z) + 1 }, 'stone');
        // a free mob walks (a zombie or a creeper comes at the bot, a skeleton strafes); a held one stands
        const z = o.free ? await b.truth.summon(o.free, zat) : undefined;
        const held2 = o.free ? undefined : await heldZombie(b, zat);
        const id = z?.entityId ?? held2!.id;
        const rid = z ? await tracked(b, z) : held2!.rid;
        await sleep(o.free ? 1500 : 600);
        await b.truth.setHealth(b.name, 20);
        const ents = b.built.mobility!.world.entities;
        const t0 = await now(b);
        const track: Vec3[] = [];
        const arrow = await shoot(b, slot, 22, () => {
          const e = ents.get(rid);
          if (!e) return { yaw: 0, pitch: 0 };
          track.push({ ...e.pos });
          const n = track.length;
          const vel = n >= 6 ? { x: (track[n - 1]!.x - track[n - 6]!.x) / 5, y: 0, z: (track[n - 1]!.z - track[n - 6]!.z) / 5 } : { x: 0, y: 0, z: 0 };
          const a = aimAt(model, eye(b), { type: e.type, pos: e.pos, vel }, 1);
          return a ? { yaw: a.yaw, pitch: a.pitch } : { yaw: 0, pitch: 0 };
        });
        await sleep(2500);
        const recs = await clog(b, t0);
        const land = recs.find((r) => r.kind === 'land' && (arrow === undefined || r.entityId === arrow));
        const hurt = (await mlog(b, t0)).filter((m) => m.victimId === id && m.cause === 'projectile');
        const last = track[track.length - 1];
        const n = track.length;
        const sp = n >= 6 ? Math.hypot(track[n - 1]!.x - track[n - 6]!.x, track[n - 1]!.z - track[n - 6]!.z) / 5 : null;
        note(JSON.stringify({ case: kase, mob: o.free ?? 'zombie', d, dy: o.dy ?? 0, rep, fired: !!arrow, hit: hurt.length > 0, damage: hurt.map((h) => h.damage), atRelease: last ? r3(Math.hypot(last.x - c.x, last.z - c.z)) : null, mobSpeed: sp === null ? null : r3(sp), landOn: land?.item ?? null, land: land?.location ? { dx: r3(land.location.x - zat.x), dy: r3(land.location.y - zat.y), dz: r3(land.location.z - zat.z) } : null }));
        await b.truth.cleanup().catch(() => undefined);
      }
    }
  }

  it('damage: full draws at a held zombie 6 to 30 blocks off', async () => {
    const b = bot!;
    await fresh(b);
    await giveKit(b, [['bow', 1], ['arrow', 64]]);
    await aimedShots(b, 'damage', ARROW_MODEL, [6, 10, 15, 20, 25, 30]);
    await aimedShots(b, 'up', ARROW_MODEL, [10, 20], { dy: 6 });
  }, 900_000);

  it('moving: free mobs (a zombie and a creeper coming in, a skeleton strafing)', async () => {
    const b = bot!;
    await fresh(b);
    await giveKit(b, [['bow', 1], ['arrow', 64]]);
    await aimedShots(b, 'moving', ARROW_MODEL, [16, 24], { free: 'zombie' });
    await aimedShots(b, 'moving', ARROW_MODEL, [12, 20], { free: 'skeleton' });
    await aimedShots(b, 'moving', ARROW_MODEL, [14], { free: 'creeper' });
  }, 900_000);

  it('ammo: plain, Infinity, the last arrow, no arrow', async () => {
    const b = bot!;
    await fresh(b);
    for (const [kase, arrows, inf] of [
      ['plain', 5, false],
      ['infinity', 3, true],
      ['last', 1, true],
      ['none', 0, false],
    ] as const) {
      await fresh(b);
      await giveKit(b, arrows > 0 ? [['bow', 1], ['arrow', arrows]] : [['bow', 1]]);
      const slot = slotOf(b, 'bow');
      b.pve.hotbar.select(slot);
      await loop(b).waitTicks(4);
      if (inf) await pveCmd('enchant', b.name, 'infinity', '1');
      await sleep(500);
      const before = arrowsCarried(inv(b).slots);
      const t0 = await now(b);
      let fired = 0;
      for (let k = 0; k < 3; k++) if (await shoot(b, slot, 22, () => ({ yaw: 0, pitch: -20 }))) fired++;
      await sleep(1000);
      const recs = (await clog(b, t0)).filter((r) => r.kind === 'throw' && r.typeId === 'minecraft:arrow');
      const uses = await ulog(b, t0);
      note(JSON.stringify({ case: 'ammo', kase, given: arrows, infinity: inf, enchants: inv(b).slots[slot]?.enchants ?? null, fired, thrown: recs.length, arrows: `${before} -> ${arrowsCarried(inv(b).slots)}`, uses: uses.map((u) => `${u.kind}:${u.useDuration}`) }));
    }
  }, 300_000);

  /**
   * the whole bot (guard on, radius 16) with `mobBow` off and on: a zombie on a pillar 7 high 10 off (guard cannot get at
   * it), and a skeleton 14 off with a villager standing in the line 7 off (taken away after 10 s). The bot wears
   * resistance (the skeleton's arrows do not end the run).
   */
  it('rules: up a cliff, a villager in the line (mobBow off and on)', async () => {
    const b = bot!;
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    for (const side of ['off', 'on'] as const) {
      b.pve.settings.set('mobBow' as never, side === 'on' ? 'true' : 'false');
      b.pve.setGuard({ on: true, radius: 16 });
      // the cliff
      {
        const c = await fresh(b);
        await giveKit(b, [['iron_sword', 1], ['bow', 1], ['arrow', 32]]);
        await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
        const top = { x: Math.floor(c.x), y: FEET_Y + 7, z: Math.floor(c.z) + 10 };
        const c0 = counts();
        await b.truth.fill({ x: top.x - 1, y: FEET_Y, z: top.z - 1 }, { x: top.x + 1, y: top.y - 1, z: top.z + 1 }, 'stone');
        const z = await b.truth.summon('zombie', { x: top.x + 0.5, y: top.y, z: top.z + 0.5 });
        await b.truth.effect(z.entityId, 'slowness', 60, 255);
        const t0 = Date.now();
        let dead = false;
        while (Date.now() - t0 < 25_000 && !dead) {
          await sleep(500);
          dead = !(await b.truth.mobs()).some((m) => m.entityId === z.entityId);
        }
        const c1 = counts();
        note(JSON.stringify({ case: 'rules', what: 'cliff', side, dead, s: r3((Date.now() - t0) / 1000), shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, arrows: c1.arrows - c0.arrows, episodes: c1.episodes - c0.episodes }));
        await b.truth.cleanup().catch(() => undefined);
      }
      // the villager in the line
      {
        const c = await fresh(b);
        await giveKit(b, [['iron_sword', 1], ['bow', 1], ['arrow', 32]]);
        await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
        // the skeleton on a pillar 7 high 14 off (out of the sword's reach), the villager on one 3 high 7 off: the arrow's
        // way to the skeleton passes through the villager's body
        const sx = Math.floor(c.x);
        const sz = Math.floor(c.z);
        const c0 = counts();
        await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + 13 }, { x: sx + 1, y: FEET_Y + 6, z: sz + 15 }, 'stone');
        await b.truth.fill({ x: sx, y: FEET_Y, z: sz + 7 }, { x: sx, y: FEET_Y + 2, z: sz + 7 }, 'stone');
        const v = await b.truth.summon('villager_v2', { x: sx + 0.5, y: FEET_Y + 3, z: sz + 7.5 });
        await b.truth.effect(v.entityId, 'slowness', 60, 255);
        const s = await b.truth.summon('skeleton', { x: sx + 0.5, y: FEET_Y + 7, z: sz + 14.5 });
        await b.truth.effect(s.entityId, 'slowness', 60, 255);
        const t0n = await now(b);
        await sleep(10_000);
        const cMid = counts();
        const villagerHurt = (await mlog(b, t0n)).filter((m) => m.victimType.includes('villager')).length;
        await pveCmd('kill', '@e[type=villager_v2]');
        const t0 = Date.now();
        let dead = false;
        while (Date.now() - t0 < 20_000 && !dead) {
          await sleep(500);
          dead = !(await b.truth.mobs()).some((m) => m.entityId === s.entityId);
        }
        const c1 = counts();
        note(JSON.stringify({ case: 'rules', what: 'villager', side, shotsWhileInLine: cMid.shots - c0.shots, villagerHurt, dead, s: r3((Date.now() - t0) / 1000), shots: c1.shots - c0.shots, hits: c1.hits - c0.hits }));
        await b.truth.cleanup().catch(() => undefined);
      }
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 300_000);

  it('crossbow: charged, fired, the bolt', async () => {
    const b = bot!;
    for (const ticks of [10, 20, 25, 30, 40]) {
      const c = await fresh(b);
      await giveKit(b, [['crossbow', 1], ['arrow', 8]]);
      const slot = slotOf(b, 'crossbow');
      const t0 = await now(b);
      const before = arrowsCarried(inv(b).slots);
      const id1 = await shoot(b, slot, ticks, () => ({ yaw: 0, pitch: -10 }));
      await loop(b).waitTicks(10);
      const after1 = { item: inv(b).slots[slot], raw: JSON.stringify(inv(b).rawItem(0, slot) ?? null, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v)).slice(0, 400) };
      // a click (no draw) with the charged crossbow
      const id2 = await shoot(b, slot, 1, () => ({ yaw: 0, pitch: -10 }), { click: true });
      await sleep(2500);
      const recs = (await clog(b, t0)).filter((r) => r.kind === 'throw' || r.kind === 'land');
      const uses = await ulog(b, t0);
      const e = { x: c.x, y: FEET_Y + EYE, z: c.z };
      note(
        JSON.stringify({
          case: 'crossbow',
          ticks,
          releaseArrow: id1 ?? null,
          clickArrow: id2 ?? null,
          afterRelease: { name: after1.item?.name, metadata: after1.item?.metadata, damage: after1.item?.damage, extra: after1.raw },
          throws: recs.map((r) => ({ kind: r.kind, tick: r.tick - t0, type: r.typeId, v: r.velocity ?? null, at: r.location ? { dz: r3(r.location.z - e.z), dy: r3(r.location.y - e.y) } : null })),
          uses: uses.map((u) => `${u.kind}:${u.typeId.replace('minecraft:', '')}:${u.useDuration}`),
          arrows: `${before} -> ${arrowsCarried(inv(b).slots)}`,
        }),
      );
    }
  }, 600_000);
});
