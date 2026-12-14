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
//   water     (Track BW2) full draws into a stone basin of water 8 deep: the drag and the fall in water fitted on the
//             watched path; a drowned held in the basin 6 to 18 off, 1 and 5 under the surface, shot with the air aim and
//             with the aim through the water: hits, the damage, the arrow's speed where it got to the body
//   faults    (Track BW2) the whole bot (guard on, `mobBow` on): an armour stand and a minecart in the line to a skeleton;
//             a zombie on a pillar's top 8 high, at its centre and at its back; a skeleton that shoots the bot while the
//             bow holds a zombie 20 off; a drowned free in a basin. It reads only what the base source has too (the bow's
//             stats, the truth pack), so it measures the code before and after the same way
//   mendhand  (Track BK2) the Mending hand while the bow shoots: orbs summoned by the bot during the bow's episodes on a
//             zombie on a pillar; the ticks the Mending pickaxe was in the hand while an episode ran
import { afterAll, beforeAll, describe, expect, it as vit } from 'vitest';
import { appendFileSync } from 'node:fs';
import type { Vec3 } from '../../src/world/types.ts';
import { releaseItemTransaction, useItemTransaction } from '../../src/skills/survival/eat.ts';
import { wireItemOf } from '../../src/skills/place/place.ts';
import { aimAt, ARROW_MODEL, arrowsCarried, flight, type ArrowModel } from '../../src/skills/combat/bow.ts';
import * as targeting from '../../src/skills/combat/targeting.ts';
import { centre, cleanSpot, E2E, FEET_Y, prepareServer, privateArea, pveCmd, sleep, startPveBot, teleport, tracked, until, type PveBot } from './pve-truth.ts';

const OUT = process.env.BOW_PROBE_OUT;
/** Track BW2: the bot's bow, flee and guard lines of each `faults` case appended here. */
const LOG = process.env.BOW_PROBE_LOG;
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
  const botLines: string[] = [];
  const push0 = botLines.push.bind(botLines);
  botLines.push = (...xs: string[]): number => push0(...xs.map((x) => `${new Date().toISOString().slice(11, 22)} ${x}`));
  /** the bot's lines since the last call that name the bow, the flight or guard, to BOW_PROBE_LOG under `what`. */
  const keepLines = (what: string): void => {
    const ls = botLines.splice(0).filter((l) => process.env.BOW_PROBE_ALL === '1' || /bow:|flee:|guard:|took [0-9.]+ damage|process: [+-]? ?(bow|flee|guard)/.test(l));
    if (LOG) appendFileSync(LOG, `== ${what}\n${ls.join('\n')}\n`, 'utf8');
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
    bot = await startPveBot('Bow', {}, { lines: botLines });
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

  /** Track BW2: a stone basin 7 wide, from 2 to 22 ahead and 8 deep, full of water; the bot on the stone at its end. */
  async function basin(b: PveBot, c: Vec3): Promise<Vec3> {
    const x = Math.floor(c.x);
    const z = Math.floor(c.z);
    await b.truth.fill({ x: x - 4, y: FEET_Y, z: z - 2 }, { x: x + 4, y: FEET_Y + 7, z: z + 23 }, 'stone');
    await b.truth.fill({ x: x - 3, y: FEET_Y, z: z + 2 }, { x: x + 3, y: FEET_Y + 7, z: z + 22 }, 'water');
    const feet = { x: x + 0.5, y: FEET_Y + 8, z: z + 0.5 };
    await teleport(b, feet);
    await sleep(800);
    return feet;
  }

  it('water: arrows through water (drag, fall), a drowned in a basin', async () => {
    const b = bot!;
    await fresh(b);
    await giveKit(b, [['bow', 1], ['arrow', 64]]);
    const slot = slotOf(b, 'bow');
    // free arrows: the path in the water
    for (const pitch of [10, 25, 40, 60]) {
      const c = await fresh(b);
      const feet = await basin(b, c);
      const x = Math.floor(c.x);
      const z = Math.floor(c.z);
      const wet = (p: Vec3): boolean => p.x >= x - 3 && p.x < x + 4 && p.z >= z + 2 && p.z < z + 23 && p.y >= FEET_Y && p.y < FEET_Y + 8;
      await b.truth.ok('give', [b.name, 'arrow', 4]);
      const t0 = await now(b);
      const id = await shoot(b, slot, 22, () => ({ yaw: 0, pitch }));
      await sleep(3500);
      const recs = await clog(b, t0);
      const thr = recs.find((r) => r.kind === 'throw' && (id === undefined || r.entityId === id));
      const land = thr ? recs.find((r) => r.kind === 'land' && r.entityId === thr.entityId) : undefined;
      const w = id ? (await b.truth.ok<{ samples: WSample[] }>('watchlog', [id, 0])).samples : [];
      const e = { x: feet.x, y: feet.y + EYE, z: feet.z };
      const pairs: { k: number; g: number; aWet: boolean; cWet: boolean; y: number }[] = [];
      for (let i = 0; i + 1 < w.length; i++) {
        const a = w[i]!;
        const n = w[i + 1]!;
        if (n.tick !== a.tick + 1) continue;
        const ha = Math.hypot(a.velocity.x, a.velocity.z);
        const hn = Math.hypot(n.velocity.x, n.velocity.z);
        if (ha < 0.01) continue;
        const k = hn / ha;
        pairs.push({ k: r3(k), g: r3(a.velocity.y * k - n.velocity.y), aWet: wet(a.location), cWet: wet(n.location), y: r3(a.location.y - FEET_Y) });
      }
      note(
        JSON.stringify({
          case: 'water',
          what: 'free',
          pitch,
          fired: !!thr,
          speed: thr?.velocity ? r3(Math.hypot(thr.velocity.x, thr.velocity.y, thr.velocity.z)) : null,
          land: land?.location ? { dz: r3(land.location.z - e.z), y: r3(land.location.y - FEET_Y), ticks: land.tick - (thr?.tick ?? 0) } : null,
          pairs,
          path: w.slice(0, 16).map((p) => [p.tick - (thr?.tick ?? 0), r3(p.location.z - e.z), r3(p.location.y - FEET_Y), r3(Math.hypot(p.velocity.x, p.velocity.z)), r3(p.velocity.y), wet(p.location) ? 1 : 0]),
        }),
      );
    }
    // a drowned held in the basin: the air aim against the aim through the water
    for (const depth of [1, 5]) {
      for (const d of [6, 10, 14, 18]) {
        const c = await fresh(b);
        const feet = await basin(b, c);
        const x = Math.floor(c.x);
        const z = Math.floor(c.z);
        // a stone column under the drowned's feet holds it at its depth (the body's top `depth` under the surface)
        const fy = FEET_Y + 8 - depth - 2;
        if (fy > FEET_Y) await b.truth.fill({ x, y: FEET_Y, z: z + d }, { x, y: fy - 1, z: z + d }, 'stone');
        for (const mode of ['air', 'water', 'air', 'water'] as const) {
          await b.truth.ok('give', [b.name, 'arrow', 4]);
          const dr = await b.truth.summon('drowned', { x: x + 0.5, y: fy, z: z + d + 0.5 });
          await b.truth.effect(dr.entityId, 'slowness', 60, 255);
          await b.truth.effect(dr.entityId, 'resistance', 60, 0);
          const rid = await tracked(b, dr);
          await sleep(1500);
          await b.truth.setHealth(b.name, 20);
          const ents = b.built.mobility!.world.entities;
          const grid = targeting.gridOf(b.pve.mover);
          const t0 = await now(b);
          let last: { wet?: number; arrive?: number; pitch: number; at?: Vec3 } | undefined;
          const arrow = await shoot(b, slot, 22, () => {
            const en = ents.get(rid);
            if (!en) return { yaw: 0, pitch: 0 };
            const a = aimAt(ARROW_MODEL, eye(b), { type: en.type, pos: en.pos, vel: { x: 0, y: 0, z: 0 } }, 1, 2, mode === 'water' ? grid : undefined);
            if (!a) return { yaw: 0, pitch: 0 };
            last = { pitch: r3(a.pitch), at: { ...en.pos }, ...(a.wet !== undefined ? { wet: r3(a.wet) } : {}), ...(a.arrive !== undefined ? { arrive: r3(a.arrive) } : {}) };
            return { yaw: a.yaw, pitch: a.pitch };
          });
          await sleep(3000);
          const recs = await clog(b, t0);
          const land = recs.find((r) => r.kind === 'land' && (arrow === undefined || r.entityId === arrow));
          const hurt = (await mlog(b, t0)).filter((m) => m.victimId === dr.entityId && m.cause === 'projectile');
          const w = arrow ? (await b.truth.ok<{ samples: WSample[] }>('watchlog', [arrow, 0])).samples : [];
          // the arrow's speed where it came nearest the drowned's body middle
          const body = last?.at ? { x: last.at.x, y: last.at.y + 0.95, z: last.at.z } : undefined;
          let near: WSample | undefined;
          let nd = Infinity;
          for (const sm of w) {
            const dd = body ? Math.hypot(sm.location.x - body.x, sm.location.y - body.y, sm.location.z - body.z) : Infinity;
            if (dd < nd) {
              nd = dd;
              near = sm;
            }
          }
          note(
            JSON.stringify({
              case: 'water',
              what: 'drowned',
              mode,
              d,
              depth,
              aim: last ?? null,
              fired: !!arrow,
              hit: hurt.length > 0,
              damage: hurt.map((h) => h.damage),
              nearest: near ? { d: r3(nd), speed: r3(Math.hypot(near.velocity.x, near.velocity.y, near.velocity.z)), y: r3(near.location.y - FEET_Y) } : null,
              land: land?.location ? { dz: r3(land.location.z - (z + d + 0.5)), y: r3(land.location.y - FEET_Y), on: land.item ?? null } : null,
              mob: last?.at ? { dz: r3(last.at.z - feet.z), y: r3(last.at.y - FEET_Y) } : null,
            }),
          );
          await b.truth.cleanup().catch(() => undefined);
          await sleep(300);
        }
      }
    }
  }, 900_000);

  it('faults: things in the line, a pillar top, a mob hitting the bot, a drowned in water (Track BW2)', async () => {
    const b = bot!;
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    const alive = async (id: string): Promise<boolean> => (await b.truth.mobs()).some((m) => m.entityId === id);
    const hurtMe = async (since: number) => (await b.truth.hurtlog(since)).events.filter((h) => h.victimType === 'minecraft:player' && h.victimName === b.name);
    const kit = async (): Promise<Vec3> => {
      const c = await fresh(b);
      await giveKit(b, [['iron_sword', 1], ['bow', 1], ['arrow', 64]]);
      return c;
    };
    const waitDead = async (id: string, ms: number): Promise<{ dead: boolean; s: number }> => {
      const t0 = Date.now();
      let dead = false;
      while (Date.now() - t0 < ms && !dead) {
        await sleep(500);
        dead = !(await alive(id));
      }
      return { dead, s: r3((Date.now() - t0) / 1000) };
    };
    const kinds = (process.env.BOW_FAULTS ?? 'stand,minecart,back,centre,hitter,drowned').split(',');
    botLines.splice(0);
    b.pve.settings.set('mobBow' as never, 'true');
    b.pve.setGuard({ on: true, radius: 16 });
    // things in the line: the skeleton on a pillar 7 high 14 off, the thing on a column 7 off where the arrow's way passes
    for (const thing of ['armor_stand', 'minecart']) {
      if (!kinds.includes(thing === 'armor_stand' ? 'stand' : 'minecart')) continue;
      const c = await kit();
      await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
      const sx = Math.floor(c.x);
      const sz = Math.floor(c.z);
      const high = thing === 'minecart' ? 4 : 3;
      await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + 13 }, { x: sx + 1, y: FEET_Y + 6, z: sz + 15 }, 'stone');
      await b.truth.fill({ x: sx, y: FEET_Y, z: sz + 7 }, { x: sx, y: FEET_Y + high - 1, z: sz + 7 }, 'stone');
      const c0 = counts();
      const t0n = await now(b);
      const th = await b.truth.summon(thing, { x: sx + 0.5, y: FEET_Y + high, z: sz + 7.5 });
      const s = await b.truth.summon('skeleton', { x: sx + 0.5, y: FEET_Y + 7, z: sz + 14.5 });
      await b.truth.effect(s.entityId, 'slowness', 60, 255);
      await sleep(10_000);
      const cMid = counts();
      const thingThere = await alive(th.entityId);
      const thingHit = (await mlog(b, t0n)).filter((m) => m.victimId === th.entityId).length;
      await pveCmd('kill', `@e[type=${thing}]`);
      const r = await waitDead(s.entityId, 20_000);
      const c1 = counts();
      keepLines(thing);
      note(JSON.stringify({ case: 'faults', what: thing, shotsWhileInLine: cMid.shots - c0.shots, thingThere, thingHit, dead: r.dead, s: r.s, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits }));
      await b.truth.cleanup().catch(() => undefined);
    }
    // a zombie on a 3 x 3 pillar 8 high, its near edge 8.5 off: at the centre (in the line, a hit knocks it back) and at
    // the back (no line from the bot's spot; from 8 or more farther back there is)
    for (const where of ['centre', 'back'] as const) {
      if (!kinds.includes(where)) continue;
      const c = await kit();
      await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
      const sx = Math.floor(c.x);
      const sz = Math.floor(c.z);
      await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + 9 }, { x: sx + 1, y: FEET_Y + 7, z: sz + 11 }, 'stone');
      const c0 = counts();
      const z = await b.truth.summon('zombie', { x: sx + 0.5, y: FEET_Y + 8, z: sz + (where === 'back' ? 11.6 : 10.5) });
      await b.truth.effect(z.entityId, 'slowness', 60, 255);
      const start = { ...loop(b).state.pos };
      let far = 0;
      const t0 = Date.now();
      let dead = false;
      while (Date.now() - t0 < 40_000 && !dead) {
        await sleep(500);
        const p = loop(b).state.pos;
        far = Math.max(far, Math.hypot(p.x - start.x, p.z - start.z));
        dead = !(await alive(z.entityId));
      }
      const c1 = counts() as Record<string, unknown> & { shots: number; hits: number };
      keepLines(`pillar-${where}`);
      // where each ended, from the pillar's near corner (sx, FEET_Y, sz)
      const zm = (await b.truth.mobs()).find((x) => x.entityId === z.entityId);
      const me = loop(b).state.pos;
      const rel = (p: { x: number; y: number; z: number }): number[] => [r3(p.x - sx), r3(p.y - FEET_Y), r3(p.z - sz)];
      note(JSON.stringify({ case: 'faults', what: `pillar-${where}`, dead, s: r3((Date.now() - t0) / 1000), shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, walked: r3(far), moves: typeof c1.moves === 'number' ? c1.moves - ((c0 as Record<string, unknown>).moves as number) : null, mobAt: zm ? rel(zm.location) : null, botAt: rel(me) }));
      await b.truth.cleanup().catch(() => undefined);
    }
    // a skeleton 12 off shoots the bot while the bow has a zombie 18 off up a pillar 8 high (out of the sword's reach; a
    // glass wall behind it keeps it in the line after a knock back; resistance 3 on it: about 12 hits to kill). The
    // skeleton stands on open ground, the sword's to get at.
    if (kinds.includes('hitter')) {
      const c = await kit();
      const sx = Math.floor(c.x);
      const sz = Math.floor(c.z);
      await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + 18 }, { x: sx + 1, y: FEET_Y + 7, z: sz + 19 }, 'stone');
      await b.truth.fill({ x: sx - 1, y: FEET_Y + 8, z: sz + 19 }, { x: sx + 1, y: FEET_Y + 10, z: sz + 19 }, 'glass');
      // (resistance I only: a hit must take health for the bot to know who hit it)
      await b.truth.effect(b.name, 'resistance', 60, 0).catch(() => undefined);
      const c0 = counts();
      const z = await b.truth.summon('zombie', { x: sx + 0.5, y: FEET_Y + 8, z: sz + 18.5 });
      await b.truth.effect(z.entityId, 'slowness', 60, 255);
      await b.truth.effect(z.entityId, 'resistance', 60, 3);
      // (it heals quicker than the arrows hurt it: the bow is on it whenever the skeleton's first arrow comes)
      await b.truth.effect(z.entityId, 'regeneration', 60, 4);
      await sleep(4000);
      const cMid = counts();
      const t0n = await now(b);
      const s = await b.truth.summon('skeleton', { x: sx - 11.5, y: FEET_Y, z: sz + 0.5 });
      const t0 = Date.now();
      // the shots from the skeleton's first hit on the bot to its death (the zombie's: the bow kept its far target)
      let atHit: { shots: number; s: number } | undefined;
      let dead = false;
      while (Date.now() - t0 < 40_000 && !dead) {
        await sleep(500);
        dead = !(await alive(s.entityId));
        if (!atHit && (await hurtMe(t0n)).length) atHit = { shots: counts().shots, s: r3((Date.now() - t0) / 1000) };
      }
      const hits = await hurtMe(t0n);
      const c1 = counts();
      keepLines('hitter');
      note(JSON.stringify({ case: 'faults', what: 'hitter', shotsBefore: cMid.shots - c0.shots, skeletonDead: dead, s: r3((Date.now() - t0) / 1000), firstHitS: atHit?.s ?? null, shotsAfterHit: atHit ? c1.shots - atHit.shots : null, hitsTaken: hits.length, damage: r3(hits.reduce((a, h) => a + h.damage, 0)), shotsAfter: c1.shots - cMid.shots, hits: c1.hits - c0.hits }));
      await b.truth.cleanup().catch(() => undefined);
    }
    // a drowned free in a basin, 15 off
    if (kinds.includes('drowned')) {
      const c = await fresh(b);
      await giveKit(b, [['iron_sword', 1], ['bow', 1], ['arrow', 64]]);
      await basin(b, c);
      await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
      const c0 = counts();
      const dr = await b.truth.summon('drowned', { x: Math.floor(c.x) + 0.5, y: FEET_Y + 3, z: Math.floor(c.z) + 15.5 });
      // where it swam: its feet under the surface (FEET_Y + 7.9) and its level distance, every 0.5 s
      const where: [number, number][] = [];
      const t0 = Date.now();
      let dead = false;
      while (Date.now() - t0 < 30_000 && !dead) {
        await sleep(500);
        const m = (await b.truth.mobs()).find((x) => x.entityId === dr.entityId);
        dead = !m;
        const p = loop(b).state.pos;
        if (m) where.push([r3(FEET_Y + 7.9 - m.location.y), r3(Math.hypot(m.location.x - p.x, m.location.z - p.z))]);
      }
      const c1 = counts();
      const depths = where.map((w) => w[0]);
      keepLines('drowned');
      note(JSON.stringify({ case: 'faults', what: 'drowned', dead, s: r3((Date.now() - t0) / 1000), shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, episodes: c1.episodes - c0.episodes, gaveUp: c1.gaveUp - c0.gaveUp, feetUnder: depths.length ? { min: Math.min(...depths), max: Math.max(...depths) } : null, track: where.filter((_, i) => i % 4 === 0) }));
      await b.truth.cleanup().catch(() => undefined);
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 600_000);

  /**
   * Track BW3: the bow beside guard's sword with the whole bot (RC18 at night: 5 guard fights cut by the bow, a zombie 22 to
   * 25 off shot and then `left to the sword (zombie close by)`, a spider flipped 4 times). Netherite armour and sword, a bow
   * and 64 arrows, guard on (radius 16); a plateau 7 high from 18 to 26 off with a stair down its near face (a mob on it is
   * out of the sword's reach on the map: 7 up), a wall 5 high BOW_NIGHT_WALL (5) off behind; a zombie 5 off, one 12 off, one on the
   * plateau 24 off, a spider behind the wall (it climbs over). BOW_NIGHT_AB (default off,on) takes `mobBow` off and on in
   * turn, BOW_NIGHT_REPS rounds. Per run: the swaps (`process: bow started (was guard)`), the guard fights cut
   * (`combat: ... interrupted`), the bow's episodes, shots and hits, the time to clear the four, the damage taken.
   */
  it('night: guard and the bow, 3 zombies and a spider from 5 to 25 off (Track BW3)', async () => {
    const b = bot!;
    const reps = Number(process.env.BOW_NIGHT_REPS ?? 2);
    const arms = (process.env.BOW_NIGHT_AB ?? 'off,on').split(',');
    /** the wall's distance behind the bot (BOW_NIGHT_WALL, default 5; 3: the spider climbs it 3 to 4 off, RC18's) */
    const wall = Number(process.env.BOW_NIGHT_WALL ?? 5);
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    const alive = async (ids: string[]): Promise<string[]> => {
      const m = new Set((await b.truth.mobs()).map((x) => x.entityId));
      return ids.filter((id) => m.has(id));
    };
    b.pve.setGuard({ on: true, radius: 16 });
    for (let rep = 0; rep < reps; rep++) {
      for (const arm of arms) {
        const c = await fresh(b);
        await giveKit(b, [['netherite_sword', 1], ['bow', 1], ['arrow', 64]]);
        for (const [slot, item] of [['slot.armor.head', 'netherite_helmet'], ['slot.armor.chest', 'netherite_chestplate'], ['slot.armor.legs', 'netherite_leggings'], ['slot.armor.feet', 'netherite_boots']] as const) await pveCmd('replaceitem', 'entity', b.name, slot, '0', item);
        b.pve.settings.set('mobBow' as never, arm === 'on' ? 'true' : 'false');
        const sx = Math.floor(c.x);
        const sz = Math.floor(c.z);
        await b.truth.fill({ x: sx - 3, y: FEET_Y, z: sz + 18 }, { x: sx + 3, y: FEET_Y + 6, z: sz + 26 }, 'stone');
        for (let i = 0; i < 6; i++) await b.truth.fill({ x: sx, y: FEET_Y, z: sz + 17 - i }, { x: sx, y: FEET_Y + 5 - i, z: sz + 17 - i }, 'stone');
        await b.truth.fill({ x: sx - 3, y: FEET_Y, z: sz - wall }, { x: sx + 3, y: FEET_Y + 4, z: sz - wall }, 'stone');
        await sleep(1500);
        await b.truth.setHealth(b.name, 20);
        botLines.splice(0);
        const c0 = counts();
        const t0n = await now(b);
        const t0 = Date.now();
        const ms = [
          await b.truth.summon('zombie', { x: sx + 5.5, y: FEET_Y, z: sz + 0.5 }),
          await b.truth.summon('zombie', { x: sx - 11.5, y: FEET_Y, z: sz + 0.5 }),
          await b.truth.summon('zombie', { x: sx + 0.5, y: FEET_Y + 7, z: sz + 24.5 }),
          await b.truth.summon('spider', { x: sx + 0.5, y: FEET_Y, z: sz - wall - 3.5 }),
        ];
        const ids = ms.map((m) => m.entityId);
        let left = ids;
        // when each was gone (s): the zombie 5 off, 12 off, on the plateau, the spider
        const goneS: (number | null)[] = ids.map(() => null);
        while (Date.now() - t0 < 90_000 && left.length) {
          await sleep(500);
          left = await alive(ids);
          ids.forEach((id, i) => {
            if (goneS[i] === null && !left.includes(id)) goneS[i] = r3((Date.now() - t0) / 1000);
          });
        }
        const s = r3((Date.now() - t0) / 1000);
        const c1 = counts();
        const ls = [...botLines];
        const hurt = (await b.truth.hurtlog(t0n)).events.filter((h) => h.victimType === 'minecraft:player' && h.victimName === b.name);
        const n = (re: RegExp): number => ls.filter((l) => re.test(l)).length;
        keepLines(`night-${arm}-${rep}`);
        note(JSON.stringify({ case: 'night', arm, rep, wall, cleared: left.length === 0, s, left: left.length, goneS, nearS: [goneS[0], goneS[1], goneS[3]].every((x) => typeof x === 'number') ? Math.max(goneS[0] ?? 0, goneS[1] ?? 0, goneS[3] ?? 0) : null, swaps: n(/process: bow started \(was guard\)/), cut: n(/combat: \S+ interrupted after/), handBack: n(/left to the sword/), episodes: c1.episodes - c0.episodes, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, walks: c1.moves - c0.moves, damage: r3(hurt.reduce((a, h) => a + h.damage, 0)), hitsTaken: hurt.length, health: r3(b.pve.health()) }));
        await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
        await b.truth.cleanup().catch(() => undefined);
      }
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 1_800_000);

  /**
   * Track BW3: a job's walk and the bow (RC18: the instant build's walk cut for a creeper 22 off, 3 misses). Guard on, a
   * sword, a bow and 64 arrows, `mobBow` on; a walk of 40 blocks along x; BOW_JOB (default far,pillar,band): `far` a
   * creeper slowed on a pillar 7 high 22 off to the side (RC18's), `pillar` a zombie slowed on such a pillar 12 off (out of
   * the sword's reach, no threat to the walk), `band` a creeper 12 off on the ground that comes on.
   * Per run: the walk's time and end, the bow's episodes during it and on which mob.
   */
  it('job: a walk is cut only for a threat to the body (Track BW3)', async () => {
    const b = bot!;
    const kinds = (process.env.BOW_JOB ?? 'far,pillar,band').split(',');
    const reps = Number(process.env.BOW_JOB_REPS ?? 2);
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    b.pve.setGuard({ on: true, radius: 16 });
    for (let rep = 0; rep < reps; rep++) {
      for (const kind of kinds) {
        const c = await fresh(b);
        await giveKit(b, [['iron_sword', 1], ['bow', 1], ['arrow', 64]]);
        await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
        b.pve.settings.set('mobBow' as never, 'true');
        const sx = Math.floor(c.x);
        const sz = Math.floor(c.z);
        let mobId: string;
        if (kind === 'far' || kind === 'pillar') {
          const pz = kind === 'far' ? 22 : 11;
          await b.truth.fill({ x: sx + 9, y: FEET_Y, z: sz + pz }, { x: sx + 11, y: FEET_Y + 6, z: sz + pz + 2 }, 'stone');
          mobId = (await b.truth.summon(kind === 'far' ? 'creeper' : 'zombie', { x: sx + 10.5, y: FEET_Y + 7, z: sz + pz + 1.5 })).entityId;
          await b.truth.effect(mobId, 'slowness', 60, 255);
        } else mobId = (await b.truth.summon('creeper', { x: sx + 14.5, y: FEET_Y, z: sz + 12.5 })).entityId;
        await sleep(1500);
        botLines.splice(0);
        const c0 = counts();
        const t0 = Date.now();
        const r = await b.pve.walk({ type: 'block', p: { x: sx + 40, y: FEET_Y, z: sz } }, { timeoutTicks: 1200 });
        const s = r3((Date.now() - t0) / 1000);
        const c1 = counts();
        const ls = [...botLines];
        const dead = !(await b.truth.mobs()).some((m) => m.entityId === mobId);
        keepLines(`job-${kind}-${rep}`);
        note(JSON.stringify({ case: 'job', kind, rep, ok: r.ok, reason: r.ok ? null : (r.reason ?? null), s, bowCut: ls.filter((l) => l.includes('process: bow started (was goto)')).length, episodes: c1.episodes - c0.episodes, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, mobDead: dead, bowLines: ls.filter((l) => /bow: (creeper|zombie)/.test(l)).map((l) => l.slice(0, 160)) }));
        await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
        await b.truth.cleanup().catch(() => undefined);
      }
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 900_000);

  /**
   * Track BW3: the dodge (`mobDodge`) with the whole bot, a lone skeleton summoned 15 off on flat ground, BOW_DODGE_REPS
   * runs a kind (BOW_DODGE=main,first). `main`: an iron sword in a main slot (20) and none in the hotbar, no bow (RC18: the
   * dodge took that for no blade; guard pulls the sword). `first`: no blade, a bow and 64 arrows, `mobBow` on (RC18: the
   * dodge started 85 ms after the summon, before the bow's first look). Per run: the first flee line and the first bow
   * line after the summon (ms), the dodges, the time to kill it, the damage taken.
   */
  it('dodge: a sword in a main slot, the bow\'s first look (Track BW3)', async () => {
    const b = bot!;
    const kinds = (process.env.BOW_DODGE ?? 'main,first').split(',');
    const reps = Number(process.env.BOW_DODGE_REPS ?? 3);
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    b.pve.setGuard({ on: true, radius: 16 });
    b.pve.settings.set('mobDodge' as never, 'true');
    for (let rep = 0; rep < reps; rep++) {
      for (const kind of kinds) {
        const c = await fresh(b);
        if (kind === 'main') {
          await b.truth.ok('clear', [b.name]);
          await b.truth.ok('setslot', [b.name, 20, 'iron_sword', 1]);
          await until(() => (inv(b).slots[20]?.name === 'iron_sword' ? true : undefined), 8_000, 'the sword in slot 20');
          b.pve.settings.set('mobBow' as never, 'false');
        } else {
          await giveKit(b, [['bow', 1], ['arrow', 64]]);
          b.pve.settings.set('mobBow' as never, 'true');
        }
        await sleep(1500);
        await b.truth.setHealth(b.name, 20);
        botLines.splice(0);
        const c0 = counts();
        const t0n = await now(b);
        const sx = Math.floor(c.x);
        const sz = Math.floor(c.z);
        const t0 = Date.now();
        const s = await b.truth.summon('skeleton', { x: sx + 0.5, y: FEET_Y, z: sz + 15.5 });
        await b.truth.effect(s.entityId, 'fire_resistance', 120, 0).catch(() => undefined);
        let dead = false;
        while (Date.now() - t0 < 60_000 && !dead) {
          await sleep(500);
          dead = !(await b.truth.mobs()).some((m) => m.entityId === s.entityId);
        }
        const secs = r3((Date.now() - t0) / 1000);
        const ls = [...botLines];
        const at = (re: RegExp): number | null => {
          const l = ls.find((x) => re.test(x));
          if (!l) return null;
          const [h = 0, m = 0, sec = 0] = l.slice(0, 11).split(':').map(Number);
          const d = new Date(t0);
          const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, 0) + sec * 1000;
          return Math.round(ms - t0);
        };
        const hurt = (await b.truth.hurtlog(t0n)).events.filter((h) => h.victimType === 'minecraft:player' && h.victimName === b.name);
        const c1 = counts();
        keepLines(`dodge-${kind}-${rep}`);
        note(JSON.stringify({ case: 'dodge', kind, rep, dead, s: secs, firstFleeMs: at(/flee: /), firstDodgeMs: at(/flee: dodge \(/), firstBowMs: at(/bow: skeleton/), dodges: ls.filter((l) => l.includes('flee: dodge (')).length, flees: ls.filter((l) => /flee: .*running away/.test(l)).length, guard: ls.filter((l) => l.includes('guard: skeleton')).length, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, damage: r3(hurt.reduce((a, h) => a + h.damage, 0)) }));
        await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
        await b.truth.cleanup().catch(() => undefined);
      }
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.settings.set('mobDodge' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 900_000);

  /**
   * Track BW4: a night with phantoms (RC19: 18 phantom episodes, 33 shots, 31 hits, 5 kills, the arrows 64 -> 9 in about
   * 10 min, most episodes `out of range` after 2 hits; an arrow shot up is never picked up). Netherite armour and sword, a
   * bow and 64 arrows, guard on (radius 16), `mobBow` by BOW_PHANTOM_AB (default on); BOW_PHANTOMS (3) phantoms summoned
   * in a ring over the bot by BOW_PHANTOM_SETUP (`<up>x<ring>`, a comma list, each in turn; default 18x6: they glide to
   * 14 over the bot and stay there, out of the aim; 6x16, 10x7 or 8x12: they dive at it once, take the sword's strike and
   * climb to about 65 over it), BOW_PHANTOM_S (120) s a run, BOW_PHANTOM_REPS (2) runs an arm and setup. Per run: the
   * phantoms dead and how (the bow's kills, the rest by the sword), the arrows used, the bow's shots, hits and episodes on
   * phantoms with their ends, the damage taken, the arrows a phantom dead. BOW_PHANTOM_TRACK: a JSON line a tick with each
   * phantom's place from the bot as the bot sees it, its health (the truth pack's, every 10 ticks) and whether it targets
   * the bot, the bow's target and shots.
   */
  it('phantom: a night with summoned phantoms, arrows a kill (Track BW4)', async () => {
    const b = bot!;
    const reps = Number(process.env.BOW_PHANTOM_REPS ?? 2);
    const arms = (process.env.BOW_PHANTOM_AB ?? 'on').split(',');
    const n = Number(process.env.BOW_PHANTOMS ?? 3);
    const secs = Number(process.env.BOW_PHANTOM_S ?? 120);
    const trackOut = process.env.BOW_PHANTOM_TRACK;
    // BOW_PHANTOM_SETUP: `<up>x<ring>` a setup, comma-separated (default 18x6): the summon's height over the feet and its ring
    const setups = (process.env.BOW_PHANTOM_SETUP ?? '18x6').split(',').map((x) => x.split('x').map(Number) as [number, number]);
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    b.pve.setGuard({ on: true, radius: 16 });
    for (const [up, ring] of setups) {
    for (let rep = 0; rep < reps; rep++) {
      for (const arm of arms) {
        const c = await fresh(b);
        await giveKit(b, [['netherite_sword', 1], ['bow', 1], ['arrow', 64]]);
        for (const [slot, item] of [['slot.armor.head', 'netherite_helmet'], ['slot.armor.chest', 'netherite_chestplate'], ['slot.armor.legs', 'netherite_leggings'], ['slot.armor.feet', 'netherite_boots']] as const) await pveCmd('replaceitem', 'entity', b.name, slot, '0', item);
        b.pve.settings.set('mobBow' as never, arm === 'on' ? 'true' : 'false');
        await sleep(1500);
        await b.truth.setHealth(b.name, 20);
        botLines.splice(0);
        const arrows0 = arrowsCarried(inv(b).slots);
        const c0 = counts();
        const t0n = await now(b);
        const sx = Math.floor(c.x);
        const sz = Math.floor(c.z);
        const ids: string[] = [];
        for (let i = 0; i < n; i++) {
          const a = (2 * Math.PI * i) / n;
          ids.push((await b.truth.summon('phantom', { x: sx + 0.5 + ring * Math.cos(a), y: FEET_Y + up, z: sz + 0.5 + ring * Math.sin(a) })).entityId);
        }
        // the track: every tick each phantom as the bot sees it
        const track: string[] = [];
        const ents = b.built.mobility!.world.entities;
        const shooter = b.pve.bow as unknown as { ep?: { target: bigint } };
        let tick = 0;
        const off = trackOut
          ? loop(b).onBeforeStep(() => {
              tick++;
              const me = loop(b).state.pos;
              const ps: unknown[] = [];
              for (const e of ents.values()) {
                if (!e.type.endsWith('phantom')) continue;
                const st = b.pve.mobs.get(e.runtimeId);
                ps.push({ id: String(e.runtimeId), d: [r3(e.pos.x - me.x), r3(e.pos.y - me.y), r3(e.pos.z - me.z)], hp: st?.health ?? null, tgt: b.pve.mobs.targetsUs(e.runtimeId), hurts: st?.hurts ?? 0, dead: st?.dead ?? false });
              }
              track.push(JSON.stringify({ run: `${up}x${ring}-${arm}-${rep}`, t: tick, me: [r3(me.x - sx), r3(me.y - FEET_Y), r3(me.z - sz)], bow: shooter.ep ? String(shooter.ep.target) : null, shots: b.pve.bow.stats.shots, ph: ps }));
            })
          : undefined;
        const t0 = Date.now();
        let left = ids;
        const goneS: (number | null)[] = ids.map(() => null);
        while (Date.now() - t0 < secs * 1000 && left.length) {
          await sleep(500);
          const m = new Set((await b.truth.mobs()).map((x) => x.entityId));
          left = ids.filter((id) => m.has(id));
          ids.forEach((id, i) => {
            if (goneS[i] === null && !left.includes(id)) goneS[i] = r3((Date.now() - t0) / 1000);
          });
        }
        off?.();
        const s = r3((Date.now() - t0) / 1000);
        const c1 = counts();
        const ls = [...botLines];
        const hurt = await b.truth.hurtlog(t0n);
        const me = hurt.events.filter((h) => h.victimType === 'minecraft:player' && h.victimName === b.name);
        const ph = hurt.events.filter((h) => h.victimType === 'minecraft:phantom' && ids.includes(h.victimId));
        // how each dead phantom died: the cause of its killing hurt (health 0 after it); a phantom gone with none despawned
        // (one circling 60 over the bot is more than 32 off)
        const deadBy: Record<string, number> = {};
        let hurtAlive = 0;
        for (const id of ids) {
          const hs = ph.filter((h) => h.victimId === id);
          const kill = hs.find((h) => (h.healthAfter ?? 1) <= 0);
          if (kill) deadBy[kill.cause] = (deadBy[kill.cause] ?? 0) + 1;
          else if (hs.length) hurtAlive++;
        }
        const ends: Record<string, number> = {};
        for (const l of ls) {
          const mm = /bow: phantom #\d+ ([a-z ]+?)(?: \(.*\))?: \d+ shots?, \d+ hits?/.exec(l);
          if (mm) ends[mm[1]!] = (ends[mm[1]!] ?? 0) + 1;
        }
        const arrows1 = arrowsCarried(inv(b).slots);
        const dead = Object.values(deadBy).reduce((a, x) => a + x, 0);
        keepLines(`phantom-${up}x${ring}-${arm}-${rep}`);
        if (trackOut && track.length) appendFileSync(trackOut, `${track.join('\n')}\n`, 'utf8');
        note(JSON.stringify({ case: 'phantom', setup: `${up}x${ring}`, arm, rep, n, s, dead, despawned: ids.length - left.length - dead, hurtAlive, goneS, deadBy, arrowsUsed: arrows0 - arrows1, arrowsPerDead: dead ? r3((arrows0 - arrows1) / dead) : null, episodes: c1.episodes - c0.episodes, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, bowKills: c1.kills - c0.kills, ends, arrowHurts: ph.filter((h) => h.cause === 'projectile').length, swordHurts: ph.filter((h) => h.cause !== 'projectile').length, damage: r3(me.reduce((a, h) => a + h.damage, 0)), hitsTaken: me.length }));
        await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
        await b.truth.cleanup().catch(() => undefined);
      }
    }
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 1_800_000);

  /**
   * Track BK2: the Mending hand while the bow shoots (RC20: the watcher selected the Mending pickaxe 3 times in 0.3 s during
   * an episode and the bow's 3 pulls ran out). Netherite armour and sword, a bow and 64 arrows, a diamond pickaxe with
   * Mending and 800 damage in hotbar slot 8, guard on (radius 16), `mobBow` and `mendOnTheWay` on; a zombie slowed on a
   * 3 x 3 pillar 7 high whose near face is 11 off (out of the sword's reach and no threat to a hold: the bow's), and
   * BOW_MEND_ORBS (3) orbs summoned 2 off the bot every second for BOW_MEND_S (30) s or until it is dead. BOW_MEND_REPS (2)
   * runs. Per run, each tick as the bot saw it: the ticks a bow episode ran and the pickaxe was the held item, the times
   * the hand went to the pickaxe during one; the watcher's holds, the episodes' ends with the hand taken, the shots, hits,
   * when the zombie died.
   */
  it('mendhand: the Mending hand keeps off the bow while it shoots (Track BK2)', async () => {
    const b = bot!;
    const reps = Number(process.env.BOW_MEND_REPS ?? 2);
    const secs = Number(process.env.BOW_MEND_S ?? 30);
    const orbs = Number(process.env.BOW_MEND_ORBS ?? 3);
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    b.pve.setGuard({ on: true, radius: 16 });
    b.pve.settings.set('mendOnTheWay' as never, 'true');
    for (let rep = 0; rep < reps; rep++) {
      const c = await fresh(b);
      await giveKit(b, [['netherite_sword', 1], ['bow', 1], ['arrow', 64]]);
      for (const [slot, item] of [['slot.armor.head', 'netherite_helmet'], ['slot.armor.chest', 'netherite_chestplate'], ['slot.armor.legs', 'netherite_leggings'], ['slot.armor.feet', 'netherite_boots']] as const) await pveCmd('replaceitem', 'entity', b.name, slot, '0', item);
      b.pve.hotbar.select(8);
      await loop(b).waitTicks(4);
      await b.truth.ok('setslot', [b.name, 8, 'diamond_pickaxe', 1, 800]);
      await until(() => (inv(b).slots[8]?.name === 'diamond_pickaxe' ? true : undefined), 5000, 'the pickaxe in slot 8');
      await pveCmd('enchant', b.name, 'mending', '1');
      await until(() => ((inv(b).slots[8]?.enchants ?? []).some((e) => e.id === 26) ? true : undefined), 5000, 'Mending on the pickaxe');
      b.pve.hotbar.select(0);
      b.pve.settings.set('mobBow' as never, 'true');
      const sx = Math.floor(c.x);
      const sz = Math.floor(c.z);
      await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + 11 }, { x: sx + 1, y: FEET_Y + 6, z: sz + 13 }, 'stone');
      await sleep(1500);
      await b.truth.setHealth(b.name, 20);
      botLines.splice(0);
      const c0 = counts();
      const shooter = b.pve.bow as unknown as { busy: boolean };
      let epTicks = 0;
      let pickTicks = 0;
      let toPick = 0;
      let was = false;
      const off = loop(b).onBeforeStep(() => {
        if (!shooter.busy) {
          was = false;
          return;
        }
        epTicks++;
        const held = inv(b).slots[inv(b).selected]?.name === 'diamond_pickaxe';
        if (held) pickTicks++;
        if (held && !was) toPick++;
        was = held;
      });
      const t0 = Date.now();
      const z = await b.truth.summon('zombie', { x: sx + 0.5, y: FEET_Y + 7, z: sz + 12.5 });
      await b.truth.effect(z.entityId, 'slowness', 90, 255);
      let deadS: number | null = null;
      let summoned = 0;
      while (Date.now() - t0 < secs * 1000) {
        const me = b.pve.position();
        for (let i = 0; i < orbs; i++) {
          const a = (2 * Math.PI * (i + summoned)) / (orbs + 1);
          await pveCmd('summon', 'xp_orb', (me.x + 2 * Math.cos(a)).toFixed(2), String(FEET_Y), (me.z - 2 * Math.abs(Math.sin(a))).toFixed(2)).catch(() => undefined);
        }
        summoned += orbs;
        await sleep(1000);
        if (!(await b.truth.mobs()).some((x) => x.entityId === z.entityId)) {
          deadS = r3((Date.now() - t0) / 1000);
          break;
        }
      }
      off();
      const c1 = counts();
      const ls = [...botLines];
      const k = (re: RegExp): number => ls.filter((l) => re.test(l)).length;
      const pick = await b.truth.ok<{ slots: { slot: number; typeId: string; damage: number }[] }>('durability', [b.name]).then((d) => d.slots.find((s) => s.typeId.endsWith('diamond_pickaxe'))?.damage ?? null).catch(() => null);
      keepLines(`mendhand-${rep}`);
      if (LOG) appendFileSync(LOG, `${ls.filter((l) => /mend: |the hand was taken|no bow to hold/.test(l)).join('\n')}\n`, 'utf8');
      note(JSON.stringify({ case: 'mendhand', rep, s: r3((Date.now() - t0) / 1000), deadS, orbs: summoned, epTicks, pickTicks, toPick, holds: k(/mend: (held the|no hold of the|the hold of the) diamond_pickaxe/), handTaken: k(/the hand was taken/), noBow: k(/no bow to hold/), episodes: c1.episodes - c0.episodes, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, pickDamage: pick }));
      await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
      await b.truth.cleanup().catch(() => undefined);
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 900_000);

  /**
   * Track BW4: guard's next mob between its kills (RC19: `process: bow started (was guard)` 3 times right after a guard
   * kill, the next zombie close: a phantom 14.9 off shot once and then `left to the sword (zombie close by)`, a skeleton 20.8
   * off with `not shot: no bow to hold`). Netherite armour and sword, a bow and 64 arrows, guard on (radius 16), `mobBow` by
   * BOW_BETWEEN_AB (default off,on), BOW_BETWEEN_REPS (2) rounds: a zombie 4 off, one 12 off on the other side, and a zombie
   * slowed on a 3 x 3 pillar 7 high 12 off (out of the sword's reach, no threat to the body). Per run: the bow's starts
   * while guard had the body (`bow started (was guard)`) before both ground zombies are dead, the hand-backs, the guard
   * fights cut, when each zombie died, the shots.
   */
  it('between: guard\'s next mob between its kills (Track BW4)', async () => {
    const b = bot!;
    const reps = Number(process.env.BOW_BETWEEN_REPS ?? 2);
    const arms = (process.env.BOW_BETWEEN_AB ?? 'off,on').split(',');
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    b.pve.setGuard({ on: true, radius: 16 });
    for (let rep = 0; rep < reps; rep++) {
      for (const arm of arms) {
        const c = await fresh(b);
        await giveKit(b, [['netherite_sword', 1], ['bow', 1], ['arrow', 64]]);
        for (const [slot, item] of [['slot.armor.head', 'netherite_helmet'], ['slot.armor.chest', 'netherite_chestplate'], ['slot.armor.legs', 'netherite_leggings'], ['slot.armor.feet', 'netherite_boots']] as const) await pveCmd('replaceitem', 'entity', b.name, slot, '0', item);
        b.pve.settings.set('mobBow' as never, arm === 'on' ? 'true' : 'false');
        const sx = Math.floor(c.x);
        const sz = Math.floor(c.z);
        await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + 11 }, { x: sx + 1, y: FEET_Y + 6, z: sz + 13 }, 'stone');
        await sleep(1500);
        await b.truth.setHealth(b.name, 20);
        botLines.splice(0);
        const c0 = counts();
        const t0n = await now(b);
        const t0 = Date.now();
        const near = [(await b.truth.summon('zombie', { x: sx + 4.5, y: FEET_Y, z: sz + 0.5 })).entityId, (await b.truth.summon('zombie', { x: sx - 11.5, y: FEET_Y, z: sz + 0.5 })).entityId];
        const pillar = await b.truth.summon('zombie', { x: sx + 0.5, y: FEET_Y + 7, z: sz + 12.5 });
        await b.truth.effect(pillar.entityId, 'slowness', 90, 255);
        const ids = [...near, pillar.entityId];
        const goneS: (number | null)[] = ids.map(() => null);
        let left = ids;
        let nearGoneAt: number | undefined;
        let linesAtNear = 0;
        while (Date.now() - t0 < 60_000 && left.length) {
          await sleep(500);
          const m = new Set((await b.truth.mobs()).map((x) => x.entityId));
          left = ids.filter((id) => m.has(id));
          ids.forEach((id, i) => {
            if (goneS[i] === null && !left.includes(id)) goneS[i] = r3((Date.now() - t0) / 1000);
          });
          if (nearGoneAt === undefined && near.every((id) => !left.includes(id))) {
            nearGoneAt = Date.now();
            linesAtNear = botLines.length;
          }
        }
        const s = r3((Date.now() - t0) / 1000);
        const c1 = counts();
        const ls = [...botLines];
        const before = ls.slice(0, nearGoneAt === undefined ? ls.length : linesAtNear);
        const hurt = (await b.truth.hurtlog(t0n)).events.filter((h) => h.victimType === 'minecraft:player' && h.victimName === b.name);
        const k = (xs: string[], re: RegExp): number => xs.filter((l) => re.test(l)).length;
        // the bow's starts before guard's last fight on a ground zombie began, as the bot saw it (the truth's poll lags)
        const pillarIds = new Set(ls.map((l) => /bow: zombie #(\d+) [\d.]+ off \(no way to it on foot\)/.exec(l)?.[1]).filter((x): x is string => x !== undefined));
        const lastNear = ls.reduce((a, l, i) => {
          const g = /guard: zombie #(\d+) within/.exec(l);
          return g && !pillarIds.has(g[1]!) ? i : a;
        }, -1);
        const swapsBetween = k(ls.slice(0, lastNear + 1), /process: bow started \(was guard\)/);
        keepLines(`between-${arm}-${rep}`);
        note(JSON.stringify({ case: 'between', arm, rep, s, left: left.length, goneS, swapsBetween, swapsBeforeNearDead: k(before, /process: bow started \(was guard\)/), pillarShotBeforeNearDead: k(before, /bow: zombie #\d+ [\d.]+ off \(no way to it on foot\), shooting/), handBacks: k(before, /left to the sword/), cut: k(before, /combat: \S+ interrupted after/), noBow: k(ls, /no bow to hold/), episodes: c1.episodes - c0.episodes, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, damage: r3(hurt.reduce((a, h) => a + h.damage, 0)) }));
        await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
        await b.truth.cleanup().catch(() => undefined);
      }
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 1_200_000);

  /**
   * Track BW4: a walk paused by guard's fight (RC19: a `!goto` paused by guard, then `bow started (was guard)` on a phantom
   * 22.8 off, 0 shots, the walk 3 to 4 s later). Guard on (radius 16), an iron sword, the bow and 64 arrows, `mobBow` on; a
   * walk of 40 blocks along x with a zombie coming down the way from 26 off (guard fights it: the walk waits) and a zombie
   * slowed on a 3 x 3 pillar 7 high 17 along and 10 to the side (out of the sword's reach, no threat to the body; 19 off
   * at the start, about 10 from the fight's place).
   * BOW_PAUSED_REPS (2) runs. Per run: the walk's time and end, the bow's starts during it and on which mob, the shots.
   */
  it('paused: a walk guard paused is still a job (Track BW4)', async () => {
    const b = bot!;
    const reps = Number(process.env.BOW_PAUSED_REPS ?? 2);
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    b.pve.setGuard({ on: true, radius: 16 });
    for (let rep = 0; rep < reps; rep++) {
      const c = await fresh(b);
      await giveKit(b, [['iron_sword', 1], ['bow', 1], ['arrow', 64]]);
      await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
      b.pve.settings.set('mobBow' as never, 'true');
      const sx = Math.floor(c.x);
      const sz = Math.floor(c.z);
      // (the pillar 19 off at the start: out of guard's radius, not shot before the walk)
      await b.truth.fill({ x: sx + 16, y: FEET_Y, z: sz + 9 }, { x: sx + 18, y: FEET_Y + 6, z: sz + 11 }, 'stone');
      await sleep(1500);
      const pillar = await b.truth.summon('zombie', { x: sx + 17.5, y: FEET_Y + 7, z: sz + 10.5 });
      await b.truth.effect(pillar.entityId, 'slowness', 90, 255);
      // (out of guard's radius from the start: the walk starts, then guard meets the zombie on the way)
      const onWay = await b.truth.summon('zombie', { x: sx + 26.5, y: FEET_Y, z: sz + 0.5 });
      await b.truth.effect(onWay.entityId, 'slowness', 90, 1);
      await sleep(500);
      botLines.splice(0);
      const c0 = counts();
      const t0 = Date.now();
      const r = await b.pve.walk({ type: 'block', p: { x: sx + 40, y: FEET_Y, z: sz } }, { timeoutTicks: 1600 });
      const s = r3((Date.now() - t0) / 1000);
      const c1 = counts();
      const ls = [...botLines];
      const m = new Set((await b.truth.mobs()).map((x) => x.entityId));
      keepLines(`paused-${rep}`);
      note(JSON.stringify({ case: 'paused', rep, ok: r.ok, reason: r.ok ? null : (r.reason ?? null), s, guardFights: ls.filter((l) => /guard: zombie #\d+ within/.test(l)).length, bowStarts: ls.filter((l) => l.includes('process: bow started')).length, bowWasGuard: ls.filter((l) => l.includes('process: bow started (was guard)')).length, bowWasGoto: ls.filter((l) => l.includes('process: bow started (was goto)')).length, episodes: c1.episodes - c0.episodes, shots: c1.shots - c0.shots, wayZombieDead: !m.has(onWay.entityId), pillarZombieDead: !m.has(pillar.entityId), bowLines: ls.filter((l) => l.includes('bow: zombie')).map((l) => l.slice(0, 160)) }));
      await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
      await b.truth.cleanup().catch(() => undefined);
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 900_000);

  /**
   * Track BW4: the walk for a line on a creeper (RC19: a creeper 15.4 off and 7 up with no line from the bot's place;
   * `stepping to ... (8 blocks)` walked 11.3 and left it about 17 off, out of the bow's 9 to 16, never shot). Guard on,
   * an iron sword, the bow and 64 arrows, `mobBow` on; a creeper slowed at the back of a 3 x 3 pillar's top BOW_CREEPER_H
   * (6; a comma list: each in turn) high whose near face is BOW_CREEPER_P (12) off; BOW_CREEPER_REPS (2) runs a height.
   * At 6 high (RC19's 15.4 off) no place within 12 has a line with the creeper in the band; at 5 high one to the side
   * does. Per run: the walks for a line and where each ended (the creeper's distance from there, level and 3D), the
   * shots, whether it died, in 30 s.
   */
  it('creeper: the walk for a line keeps a creeper in the bow\'s band (Track BW4)', async () => {
    const b = bot!;
    const reps = Number(process.env.BOW_CREEPER_REPS ?? 2);
    const Hs = (process.env.BOW_CREEPER_H ?? '6').split(',').map(Number);
    const P = Number(process.env.BOW_CREEPER_P ?? 12);
    const counts = () => ({ ...b.pve.bow.stats, byRange: undefined, ...b.pve.bowProcess.counts });
    b.pve.setGuard({ on: true, radius: 16 });
    for (const H of Hs) {
    for (let rep = 0; rep < reps; rep++) {
      const c = await fresh(b);
      await giveKit(b, [['iron_sword', 1], ['bow', 1], ['arrow', 64]]);
      await b.truth.effect(b.name, 'resistance', 60, 4).catch(() => undefined);
      b.pve.settings.set('mobBow' as never, 'true');
      const sx = Math.floor(c.x);
      const sz = Math.floor(c.z);
      await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + P }, { x: sx + 1, y: FEET_Y + H - 1, z: sz + P + 2 }, 'stone');
      await sleep(1500);
      botLines.splice(0);
      const c0 = counts();
      const t0 = Date.now();
      const cr = await b.truth.summon('creeper', { x: sx + 0.5, y: FEET_Y + H, z: sz + P + 2.7 });
      await b.truth.effect(cr.entityId, 'slowness', 60, 255);
      const ends: { level: number; d3: number; at: number[] }[] = [];
      let wasMoving = false;
      let dead = false;
      while (Date.now() - t0 < 30_000 && !dead) {
        await sleep(250);
        const moving = b.pve.bowProcess.behaviour().startsWith('walking for a line');
        if (wasMoving && !moving) {
          const p = loop(b).state.pos;
          const m = (await b.truth.mobs()).find((x) => x.entityId === cr.entityId);
          if (m) ends.push({ level: r3(Math.hypot(m.location.x - p.x, m.location.z - p.z)), d3: r3(Math.hypot(m.location.x - p.x, m.location.y - p.y, m.location.z - p.z)), at: [r3(p.x - sx), r3(p.y - FEET_Y), r3(p.z - sz)] });
        }
        wasMoving = moving;
        dead = !(await b.truth.mobs()).some((x) => x.entityId === cr.entityId);
      }
      const c1 = counts();
      const ls = [...botLines];
      keepLines(`creeper-${H}-${rep}`);
      note(JSON.stringify({ case: 'creeper', rep, H, P, dead, s: r3((Date.now() - t0) / 1000), walks: c1.moves - c0.moves, ends, shots: c1.shots - c0.shots, hits: c1.hits - c0.hits, steps: ls.filter((l) => l.includes('stepping to')).map((l) => l.slice(0, 200)), said: ls.filter((l) => l.includes('no clear line from here, nor')).length }));
      await pveCmd('kill', '@e[type=!player]').catch(() => undefined);
      await b.truth.cleanup().catch(() => undefined);
    }
    }
    b.pve.settings.set('mobBow' as never, 'false');
    b.pve.setGuard({ on: false });
  }, 900_000);

  /**
   * Track BW3: how near a block's edge an arrow passes and still gets by (RC18: 3 misses in a row at a zombie held on a
   * pillar's top 13.2 off, the model's path 0.04 over the top's near edge). A 3 x 3 stone pillar 5 high, its near face 9
   * off; a held zombie on its top BOW_EDGE_K behind the near face; one full draw a zombie, aimed by the bow module: the
   * model path's least distance to the pillar's box before the body (`clear`, the 0.6 by the body not counted), and whether
   * it hit (truth meleelog) or where the arrow stuck (combatlog `land`).
   */
  it('edge: the arrow past a block edge (Track BW3)', async () => {
    const b = bot!;
    await fresh(b);
    await giveKit(b, [['bow', 1], ['arrow', 64]]);
    const slot = slotOf(b, 'bow');
    const ks = (process.env.BOW_EDGE_K ?? '1.5,1.8,2.0,2.2,2.35,2.5,2.6,2.7').split(',').map(Number);
    const reps = Number(process.env.BOW_EDGE_REPS ?? 3);
    const H = Number(process.env.BOW_EDGE_H ?? 5);
    const P = Number(process.env.BOW_EDGE_P ?? 9);
    for (const k of ks) {
      for (let rep = 0; rep < reps; rep++) {
        const c = await fresh(b);
        await b.truth.ok('give', [b.name, 'arrow', 4]);
        const sx = Math.floor(c.x);
        const sz = Math.floor(c.z);
        await b.truth.fill({ x: sx - 1, y: FEET_Y, z: sz + P }, { x: sx + 1, y: FEET_Y + H - 1, z: sz + P + 2 }, 'stone');
        const z = await heldZombie(b, { x: sx + 0.5, y: FEET_Y + H, z: sz + P + k });
        await sleep(800);
        await b.truth.setHealth(b.name, 20);
        const ents = b.built.mobility!.world.entities;
        const grid = targeting.gridOf(b.pve.mover);
        const t0 = await now(b);
        let last: { yaw: number; pitch: number; at: Vec3; dist: number } | undefined;
        const arrow = await shoot(b, slot, 22, () => {
          const e = ents.get(z.rid);
          if (!e) return { yaw: 0, pitch: 0 };
          const a = aimAt(ARROW_MODEL, eye(b), { type: e.type, pos: e.pos, vel: { x: 0, y: 0, z: 0 } }, 1, 2, grid);
          if (!a) return { yaw: 0, pitch: 0 };
          last = { yaw: a.yaw, pitch: a.pitch, at: { ...e.pos }, dist: a.dist };
          return { yaw: a.yaw, pitch: a.pitch };
        });
        await sleep(2500);
        const recs = await clog(b, t0);
        const land = recs.find((r) => r.kind === 'land' && (arrow === undefined || r.entityId === arrow));
        const hurt = (await mlog(b, t0)).filter((m) => m.victimId === z.id && m.cause === 'projectile');
        // the model's path: its least signed distance to the pillar's box (negative: inside) before the body less 0.6
        let clear = Infinity;
        let overTop: number | undefined;
        const e0 = eye(b);
        if (last) {
          const pts = flight(ARROW_MODEL, e0, last.yaw, last.pitch, ARROW_MODEL.speed, Math.ceil(last.dist / 2) + 4);
          const lo = { x: sx - 1, y: FEET_Y, z: sz + P };
          const hi = { x: sx + 2, y: FEET_Y + H, z: sz + P + 3 };
          for (let i = 0; i + 1 < pts.length; i++) {
            for (let s = 0; s <= 20; s++) {
              const a = pts[i]!;
              const n = pts[i + 1]!;
              const p = { x: a.x + ((n.x - a.x) * s) / 20, y: a.y + ((n.y - a.y) * s) / 20, z: a.z + ((n.z - a.z) * s) / 20 };
              if (Math.hypot(p.x - e0.x, p.z - e0.z) > last.dist - 0.6) continue;
              const ox = Math.max(lo.x - p.x, 0, p.x - hi.x);
              const oy = Math.max(lo.y - p.y, 0, p.y - hi.y);
              const oz = Math.max(lo.z - p.z, 0, p.z - hi.z);
              const d = ox || oy || oz ? Math.hypot(ox, oy, oz) : -Math.min(p.x - lo.x, hi.x - p.x, p.y - lo.y, hi.y - p.y, p.z - lo.z, hi.z - p.z);
              clear = Math.min(clear, d);
              if (overTop === undefined && p.z >= lo.z) overTop = p.y - hi.y;
            }
          }
        }
        const rel = (p: Vec3): number[] => [r3(p.x - sx), r3(p.y - FEET_Y), r3(p.z - sz)];
        note(JSON.stringify({ case: 'edge', k, rep, H, P, clear: r3(clear), overTop: overTop === undefined ? null : r3(overTop), pitch: last ? r3(last.pitch) : null, mobAt: last ? rel(last.at) : null, me: rel({ x: e0.x, y: e0.y - EYE, z: e0.z }), fired: !!arrow, hit: hurt.length > 0, damage: hurt.map((h) => h.damage), land: land?.location ? rel(land.location) : null, landOn: land?.item ?? null }));
        await b.truth.cleanup().catch(() => undefined);
      }
    }
  }, 900_000);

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
