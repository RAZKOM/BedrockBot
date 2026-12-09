// e2e (tag @bds), Track XP1 (decision 0110 addendum, docs/dev/survival.md "What each source pays"): what the experience
// sources the bot could choose from pay on BDS, and how their orbs reach the body, measured on a flat, peaceful server
// with the truth pack (bds-farm in the track: CRAFT_BDS_PORT=19186 CRAFT_BDS_CONTAINER=bds-farm).
//   XP_PROBE=fish    a pool beside the bot, a fishing rod (plain and with Lure III): the cast, the bite, the reel, the catch,
//                    the orbs (where they spawn, when they are picked up), the points to the bar, a Mending elytra worn,
//                    and the elytra brought into the hand the tick after the reel
//   XP_PROBE=trade   a farmer next to a composter: `!trade sell wheat`; the points, the orbs (at the villager or the bot)
//   XP_PROBE=breed   two cows: `!breed cow 1`; the points, the orbs
//   XP_PROBE=chore   the mend chore by itself: home by a pool, a worn Mending elytra and a rod with Lure III carried,
//                    no raw metal and no furnace; it fishes (XP_CHORE_MIN minutes at most, default 6)
// Each case XP_N times (default 3; fishing XP_FISH_N catches, default 6). Lines to XP_OUT.
// Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (craft-truth.ts), CRAFT_VERBOSE=1, XP_OUT=<file>.
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { lookAngles, EYE_HEIGHT } from '../../src/skills/dig/look.ts';
import { useItemTransaction } from '../../src/skills/survival/eat.ts';
import { xpTotal } from '../../src/tasks/mend-ledger.ts';
import { clearArea, craftCmd, E2E, FEET_Y, prepareServer, privateArea, sleep, startCraftBot, teleport, truthLoaded, until, type CraftBot } from './craft-truth.ts';

const F = FEET_Y;
const PROBE = new Set((process.env.XP_PROBE ?? '').split(',').filter((s) => s !== ''));
const N = Number(process.env.XP_N ?? 3);
const FISH_N = Number(process.env.XP_FISH_N ?? 6);
const OUT = process.env.XP_OUT;

interface OrbSeen {
  id: bigint;
  first: number;
  gone?: number;
  /** From the bot's feet when first seen. */
  dist: number;
  at: Vec3;
}

describe.skipIf(!E2E || PROBE.size === 0)('@bds xp sources: what each pays and how its orbs come (Track XP1)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const feet = { x: area.x + 0.5, y: F, z: area.z + 0.5 };
  const tdir = mkdtempSync(join(tmpdir(), 'xp1-trades-'));
  const note = (line: string): void => {
    notes.push(line);
    console.log(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
  };
  const inv = (b: CraftBot) => b.built.mobility!.world.inventory;
  const world = (b: CraftBot) => b.built.mobility!.world;
  const self = (b: CraftBot) => world(b).self;
  const xp = (b: CraftBot): number => xpTotal(self(b).level ?? 0, self(b).xpProgress ?? 0);
  const orbs = new Map<bigint, OrbSeen>();
  let orbTimer: ReturnType<typeof setInterval> | undefined;
  const watchOrbs = (b: CraftBot): void => {
    orbTimer = setInterval(() => {
      const w = world(b);
      const me = b.task.position() ?? w.self.pos;
      const seen = new Set<bigint>();
      for (const e of w.entities.values()) {
        if (!e.type.endsWith('xp_orb')) continue;
        seen.add(e.runtimeId);
        if (!orbs.has(e.runtimeId)) orbs.set(e.runtimeId, { id: e.runtimeId, first: Date.now(), dist: Math.hypot(e.pos.x - me.x, e.pos.y - me.y, e.pos.z - me.z), at: { ...e.pos } });
      }
      for (const o of orbs.values()) if (o.gone === undefined && !seen.has(o.id)) o.gone = Date.now();
    }, 25);
  };
  const orbsSince = (t: number): OrbSeen[] => [...orbs.values()].filter((o) => o.first >= t);
  const orbLine = (l: OrbSeen[]): string =>
    l.length === 0 ? 'no orbs seen' : `${l.length} orbs, first seen ${l.map((o) => o.dist.toFixed(1)).join('/')} from the feet, picked up after ${l.map((o) => (o.gone === undefined ? '-' : ((o.gone - o.first) / 1000).toFixed(2))).join('/')} s`;
  const resetXp = async (b: CraftBot): Promise<void> => {
    await craftCmd('xp', '-30000L', b.name);
    await until(() => ((self(b).level ?? 0) === 0 && (self(b).xpProgress ?? 0) < 0.01 ? true : undefined), 5000, 'xp 0').catch(() => undefined);
  };
  /** The server's wear of the chest slot and of the inventory slots. */
  const wear = async (b: CraftBot): Promise<{ chest?: number; slots: Record<number, { typeId: string; damage: number }> }> => {
    const d = await b.truth.ok<{ slots: { slot: number; typeId: string; damage: number }[]; equipment: Record<string, { typeId: string; damage: number | null } | null> }>('durability', [b.name]);
    const slots: Record<number, { typeId: string; damage: number }> = {};
    for (const s of d.slots) slots[s.slot] = { typeId: s.typeId.replace(/^minecraft:/, ''), damage: s.damage };
    const c = d.equipment.Chest;
    return { ...(c?.damage != null ? { chest: c.damage } : {}), slots };
  };
  /** An item into hotbar slot `slot` (selected while it is given and enchanted), the hand back to slot 8. */
  const item = async (b: CraftBot, slot: number, name: string, damage: number, enchants: readonly (readonly [string, number])[]): Promise<void> => {
    b.task.pve!.hotbar.select(slot);
    await b.built.mobility!.loop.waitTicks(4);
    await b.truth.ok('setslot', [b.name, slot, name, 1, damage]);
    await until(() => (inv(b).slots[slot]?.name === name ? true : undefined), 5000, `the ${name} in slot ${slot}`);
    for (const [e, l] of enchants) {
      await craftCmd('enchant', b.name, e, String(l));
      await sleep(300);
    }
    if (enchants.length) await until(() => ((inv(b).slots[slot]?.enchants ?? []).length >= enchants.length ? true : undefined), 5000, `the enchantments on the ${name}`);
    b.task.pve!.hotbar.select(8);
    await b.built.mobility!.loop.waitTicks(10);
  };
  const clean = async (b: CraftBot): Promise<void> => {
    await b.truth.ok('clear', [b.name]).catch(() => undefined);
    await b.truth.ok('unequip', [b.name]).catch(() => undefined);
    await b.truth.clearAround(feet, 24).catch(() => undefined);
    await sleep(500);
  };

  beforeAll(async () => {
    await prepareServer();
    process.env.BEDROCKBOT_TRADES_DIR = tdir;
    const b = await startCraftBot('Xp');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    b.settings.set('autoMend', 'off');
    await teleport(b, feet);
    await clearArea(b.truth, { x: area.x, z: area.z }, 16, 10);
    watchOrbs(b);
  }, 180_000);

  afterAll(async () => {
    if (orbTimer) clearInterval(orbTimer);
    if (bot) {
      await clean(bot);
      await clearArea(bot.truth, { x: area.x, z: area.z }, 16, 10).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [area.x - 16, F - 3, area.z - 16, area.x + 16, F - 3, area.z + 16, 'dirt']).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [area.x - 16, F - 2, area.z - 16, area.x + 16, F - 2, area.z + 16, 'dirt']).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [area.x - 16, F - 1, area.z - 16, area.x + 16, F - 1, area.z + 16, 'grass_block']).catch(() => undefined);
      await bot.stop();
    }
    rmSync(tdir, { recursive: true, force: true });
    console.log(`[xp-sources e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  // ---- fishing --------------------------------------------------------------------------------------------------------
  it.skipIf(!PROBE.has('fish'))('probe fish: the cast, the bite, the reel, the catch and its orbs', async () => {
    const b = bot!;
    const loop = b.built.mobility!.loop;
    // a pool 7 x 7, 3 deep, its near edge 2 blocks east of the bot
    const pool = { x0: area.x + 2, x1: area.x + 8, z0: area.z - 3, z1: area.z + 3 };
    await truthLoaded(b.truth, 'fill', [pool.x0, F - 3, pool.z0, pool.x1, F - 1, pool.z1, 'water']);
    await sleep(1500);
    const target = { x: area.x + 6.5, y: F - 0.9, z: area.z + 0.5 };
    // the hook's events and the catches
    const events: { t: number; id: bigint; ev: string; data: number }[] = [];
    const offEv = b.conn.on('entity_event', (raw) => {
      const p = raw as unknown as { runtime_entity_id: bigint | number; event_id: string | number; data: number };
      events.push({ t: Date.now(), id: BigInt(p.runtime_entity_id), ev: String(p.event_id), data: p.data });
    });
    const hook = (): { id: bigint; pos: Vec3 } | undefined => {
      for (const e of world(b).entities.values()) if (e.type.includes('fishing_hook')) return { id: e.runtimeId, pos: e.pos };
      return undefined;
    };
    const use = (slot: number): void => {
      const me = b.task.position()!;
      const raw = inv(b).rawItem(0, slot);
      if (!raw) throw new Error(`nothing in slot ${slot} to use`);
      b.conn.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: raw, eye: { x: me.x, y: me.y + EYE_HEIGHT, z: me.z } }));
    };
    const caught = (): Record<string, number> => {
      const m: Record<string, number> = {};
      for (const s of inv(b).slots.slice(0, 36)) if (s && s.name !== 'fishing_rod' && s.name !== 'elytra') m[s.name] = (m[s.name] ?? 0) + s.count;
      return m;
    };
    /** One cast to the reel (or `maxMs` with no bite: reeled in empty). `after`: what the hand does the tick after the reel. */
    const fishOnce = async (rod: number, maxMs: number, after?: () => Promise<void>): Promise<{ ok: boolean; biteMs?: number; hookAt?: Vec3; got: string; seen: OrbSeen[]; ev: string; points: number }> => {
      const me = b.task.position()!;
      b.task.pve!.hotbar.select(rod);
      loop.setCommand(lookAngles({ x: me.x, y: me.y + EYE_HEIGHT, z: me.z }, target));
      await loop.waitTicks(4);
      const c0 = caught();
      const x0 = xp(b);
      const t0 = Date.now();
      const e0 = events.length;
      use(rod);
      const h = await until(() => hook(), 3000, 'the hook').catch(() => undefined);
      if (!h) return { ok: false, got: 'no hook', seen: [], ev: '', points: 0 };
      // settle: where the hook floats
      await sleep(2500);
      const at = hook()?.pos;
      let bite: number | undefined;
      while (Date.now() - t0 < maxMs) {
        const e = events.slice(e0).find((x) => x.id === h.id && (x.ev === 'fish_hook_hook' || x.ev === '13'));
        if (e) {
          bite = e.t;
          break;
        }
        await loop.waitTicks(1);
      }
      const tr = Date.now();
      use(rod);
      if (after) {
        await loop.waitTicks(1);
        await after();
      }
      await sleep(3000);
      const c1 = caught();
      const got = Object.entries(c1)
        .map(([k, v]) => [k, v - (c0[k] ?? 0)] as const)
        .filter(([, v]) => v > 0)
        .map(([k, v]) => `${v} ${k}`)
        .join(', ');
      const evs = events
        .slice(e0)
        .filter((x) => x.id === h.id)
        .map((x) => `${x.ev}@${((x.t - t0) / 1000).toFixed(1)}`)
        .join(' ');
      return { ok: bite !== undefined, ...(bite !== undefined ? { biteMs: bite - t0 } : {}), ...(at ? { hookAt: at } : {}), got: got || 'nothing', seen: orbsSince(tr - 200), ev: evs, points: xp(b) - x0 };
    };
    const runCase = async (label: string, rod: number, n: number, after?: () => Promise<void>, wornSlot?: boolean): Promise<void> => {
      const bites: number[] = [];
      let pts = 0;
      let catches = 0;
      const t0 = Date.now();
      for (let i = 0; i < n; i++) {
        const w0 = await wear(b);
        const r = await fishOnce(rod, 45_000, after);
        const w1 = await wear(b);
        const mended = wornSlot ? (w0.chest ?? 0) - (w1.chest ?? 0) : (w0.slots[1]?.damage ?? 0) - (w1.slots[1]?.damage ?? 0);
        if (r.ok) {
          bites.push(r.biteMs!);
          catches++;
        }
        pts += r.points;
        const me = b.task.position()!;
        note(`fish ${label} ${i + 1}: ${r.ok ? `bite after ${(r.biteMs! / 1000).toFixed(1)} s` : 'no bite'}; hook ${r.hookAt ? `${(r.hookAt.x - me.x).toFixed(1)} ${(r.hookAt.y - me.y).toFixed(1)} ${(r.hookAt.z - me.z).toFixed(1)} off` : '-'}; got ${r.got}; ${orbLine(r.seen)}; bar +${r.points.toFixed(1)}; elytra uses +${mended}; rod ${inv(b).slots[rod]?.damage ?? '?'} damage; events ${r.ev}`);
      }
      const min = (Date.now() - t0) / 60_000;
      note(`fish ${label}: ${catches} of ${n} bites, ${(bites.reduce((a, x) => a + x, 0) / Math.max(1, bites.length) / 1000).toFixed(1)} s a bite on average (${bites.map((x) => (x / 1000).toFixed(1)).join('/')}), ${pts.toFixed(1)} points to the bar in ${min.toFixed(1)} min: ${(pts / min).toFixed(2)} points a minute`);
    };
    // (a) a plain rod, nothing with Mending: the points to the bar
    await clean(b);
    await resetXp(b);
    await item(b, 0, 'fishing_rod', 0, []);
    await runCase('plain', 0, Math.max(3, Math.floor(FISH_N / 2)));
    // (b) Lure III: the bite time
    await clean(b);
    await resetXp(b);
    await item(b, 0, 'fishing_rod', 0, [['lure', 3]]);
    await runCase('lure3', 0, FISH_N);
    // (c) Lure III with a damaged Mending elytra worn (the chest): what the catch mends
    await clean(b);
    await resetXp(b);
    await item(b, 1, 'elytra', 300, [['mending', 1]]);
    const from = b.said.length;
    await b.command('!equip slot 1');
    await b.reply((s) => s.startsWith('equip'), from, 8000).catch(() => undefined);
    await until(() => (inv(b).window(120)?.slots[1]?.name === 'elytra' ? true : undefined), 8000, 'the elytra worn').catch(() => undefined);
    await item(b, 0, 'fishing_rod', 0, [['lure', 3]]);
    await runCase('lure3-elytra-worn', 0, FISH_N, undefined, true);
    // (d) the elytra carried in slot 1, brought into the hand the tick after the reel for 40 ticks
    await clean(b);
    await resetXp(b);
    await item(b, 1, 'elytra', 300, [['mending', 1]]);
    await item(b, 0, 'fishing_rod', 0, [['lure', 3]]);
    await runCase('lure3-elytra-hand-after-reel', 0, FISH_N, async () => {
      b.task.pve!.hotbar.select(1);
      await loop.waitTicks(40);
      b.task.pve!.hotbar.select(0);
    });
    offEv();
    await truthLoaded(b.truth, 'fill', [pool.x0, F - 3, pool.z0, pool.x1, F - 1, pool.z1, 'air']);
    expect(true).toBe(true);
  }, 1_800_000);

  // ---- the chore fishes (nobody types !mend) ----------------------------------------------------------------------------
  // Home by a pool, a Mending elytra at 132/432 carried in slot 1, a fishing rod with Lure III carried, no raw metal at
  // home and no furnace: before Track XP1 the chore found no source and never started. Now, by day, it walks to the bank
  // and fishes until the elytra is mended or its 10-minute bound. XP_CHORE_MIN (default 6) minutes at most.
  it.skipIf(!PROBE.has('chore'))('the chore: idle at home by day with a worn Mending elytra and a rod, it fishes by itself', async () => {
    const b = bot!;
    const pool = { x0: area.x + 3, x1: area.x + 9, z0: area.z - 3, z1: area.z + 3 };
    const limit = Number(process.env.XP_CHORE_MIN ?? 6) * 60_000;
    try {
      b.settings.set('autoMend', false);
      await clean(b);
      await resetXp(b);
      await teleport(b, feet);
      await truthLoaded(b.truth, 'fill', [pool.x0, F - 3, pool.z0, pool.x1, F - 1, pool.z1, 'water']);
      await craftCmd('time', 'set', '1000'); // (morning: the night, which ends the chore, 9 min off)
      b.task.home!.set({ x: area.x, y: F, z: area.z });
      await item(b, 2, 'fishing_rod', 0, [['lure', 3]]);
      await item(b, 1, 'elytra', 300, [['mending', 1]]);
      b.task.pve!.hotbar.select(8);
      await sleep(1000);
      const w0 = await wear(b);
      const d0 = Object.values(w0.slots).find((s) => s.typeId === 'elytra')?.damage ?? 0;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      // the server's own selection packets for the bot (a selection the model takes that the client did not make)
      const sel: string[] = [];
      const self = world(b).self.runtimeId;
      const offSel = [
        b.conn.on('mob_equipment', (raw) => {
          const p = raw as { runtime_entity_id?: bigint | number; selected_slot?: number; item?: { network_id?: number } };
          if (p.runtime_entity_id !== undefined && BigInt(p.runtime_entity_id) === self) sel.push(`${((Date.now() - t0) / 1000).toFixed(2)} s mob_equipment slot ${p.selected_slot} (model ${inv(b).selected})`);
        }),
        b.conn.on('player_hotbar', (raw) => {
          const p = raw as { selected_slot?: number; select_slot?: boolean };
          sel.push(`${((Date.now() - t0) / 1000).toFixed(2)} s player_hotbar slot ${p.selected_slot} select ${p.select_slot} (model ${inv(b).selected})`);
        }),
      ];
      b.settings.set('autoMend', true);
      const start = await until(() => b.logs.slice(logFrom).find((l) => l.includes('mend chore: ') && !l.includes('not now')), 120_000, 'the chore starting').catch(() => undefined);
      note(`chore: started ${start ? `after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${start.replace(/^.*mend chore: /, '')}` : 'never (120 s)'}`);
      let last = '';
      const marks: string[] = [];
      while (Date.now() - t0 < limit) {
        await sleep(30_000);
        const w = await wear(b);
        const d = Object.values(w.slots).find((s) => s.typeId === 'elytra')?.damage ?? (w.chest ?? 0);
        marks.push(`${((Date.now() - t0) / 60_000).toFixed(1)} min: ${432 - d}/432`);
        last = b.logs.slice(logFrom).filter((l) => l.includes('mend chore: mend: ')).pop() ?? '';
        if (last || d === 0) break;
      }
      const w1 = await wear(b);
      const d1 = Object.values(w1.slots).find((s) => s.typeId === 'elytra')?.damage ?? (w1.chest ?? 0);
      const min = (Date.now() - t0) / 60_000;
      note(`chore: elytra ${432 - d0} -> ${432 - d1}/432 (+${d0 - d1} uses) in ${min.toFixed(1)} min: ${((d0 - d1) / min).toFixed(1)} uses a minute; ${marks.join(', ')}; bar ${xp(b).toFixed(1)}`);
      if (last) note(`chore: ${last.replace(/^.*mend chore: /, '')}`);
      for (const l of b.logs.slice(logFrom).filter((x) => /mend( chore)?: |fish: /.test(x)).slice(0, 30)) note(`  log ${l.slice(0, 240)}`);
      for (const off of offSel) off();
      note(`chore: the server's selection packets for the bot: ${sel.length}${sel.length ? `: ${sel.slice(0, 12).join('; ')}` : ''}`);
      // every log line of the run, for the reading after (the notes keep the first 30 of the mend's)
      if (OUT) appendFileSync(OUT.replace(/(\.txt)?$/, '-chore-log.txt'), `${b.logs.slice(logFrom).join('\n')}\n`);
      expect(start).toBeDefined();
      expect(d0 - d1).toBeGreaterThan(0);
    } finally {
      b.settings.set('autoMend', false);
      b.task.home!.set(undefined);
      await truthLoaded(b.truth, 'fill', [pool.x0, F - 3, pool.z0, pool.x1, F - 1, pool.z1, 'air']).catch(() => undefined);
    }
  }, 900_000);

  // ---- trading --------------------------------------------------------------------------------------------------------
  it.skipIf(!PROBE.has('trade'))('probe trade: what a trade pays and where its orbs come', async () => {
    const b = bot!;
    await clean(b);
    const V = { x: area.x + 5, z: area.z };
    await craftCmd('setblock', String(V.x), String(F), String(V.z + 2), 'composter');
    await craftCmd('summon', 'villager', String(V.x + 0.5), String(F), String(V.z + 0.5), '0', '0', 'minecraft:become_farmer', 'xp1farmer');
    const farmer = await until(async () => (await b.truth.near({ x: V.x, y: F, z: V.z }, 4)).find((m) => m.typeId.includes('villager')), 20_000, 'the farmer', 500);
    await b.truth.effect(farmer.entityId, 'slowness', 3600, 255);
    let from = b.said.length;
    await b.command('!trades near');
    note(`trade read: ${await b.reply((s) => /^trades: (read \d|no villager)/.test(s), from, 90_000).catch((e: unknown) => String(e))}`);
    for (let run = 0; run < N; run++) {
      // the crops the farmer buys (the first in the window): wheat, potatoes, carrots or beetroot
      await b.truth.ok('kit', [b.name, 'wheat:64', 'potato:64', 'carrot:64', 'beetroot:64'], 20_000).catch(() => undefined);
      await sleep(800);
      await resetXp(b);
      const x0 = xp(b);
      const t0 = Date.now();
      from = b.said.length;
      await b.command(`!trade sell ${['wheat', 'potato', 'carrot', 'beetroot'][run % 4]} 40`);
      // (the start line says the plan: `trade: selling 40 wheat to ...`; the end line what was done or why not)
      const line = await b.reply((s) => s.startsWith('trade: ') && !s.startsWith('trade: selling') && !s.includes('so I look at'), from, 120_000).catch((e: unknown) => String(e));
      await sleep(3000);
      const me = b.task.position()!;
      const seen = orbsSince(t0);
      const vf = (await b.truth.near({ x: V.x, y: F, z: V.z }, 6)).find((m) => m.typeId.includes('villager'));
      note(`trade run ${run + 1}: ${line}; bar ${x0.toFixed(1)} -> ${xp(b).toFixed(1)}; ${orbLine(seen)}; orbs from the villager ${vf ? seen.map((o) => Math.hypot(o.at.x - vf.location.x, o.at.z - vf.location.z).toFixed(1)).join('/') : '?'}; the bot ${me.x.toFixed(1)} ${me.z.toFixed(1)}, the villager ${vf ? `${vf.location.x.toFixed(1)} ${vf.location.z.toFixed(1)}` : '?'}`);
    }
    const logs = b.logs.filter((l) => l.includes('trade ')).slice(-8);
    note(`trade logs: ${logs.join(' | ')}`);
    expect(true).toBe(true);
  }, 900_000);

  // ---- breeding -------------------------------------------------------------------------------------------------------
  it.skipIf(!PROBE.has('breed'))('probe breed: what a breed pays and where its orbs come', async () => {
    const b = bot!;
    for (let run = 0; run < N; run++) {
      await clean(b);
      await b.truth.ok('kit', [b.name, 'wheat:8'], 20_000).catch(() => undefined);
      await sleep(500);
      const at = { x: area.x + 3.5, y: F, z: area.z + 3.5 + run * 0 };
      await craftCmd('summon', 'cow', String(at.x), String(F), String(at.z));
      await craftCmd('summon', 'cow', String(at.x + 1), String(F), String(at.z));
      await sleep(1500);
      await resetXp(b);
      const x0 = xp(b);
      const t0 = Date.now();
      const from = b.said.length;
      await b.command('!breed cow 1');
      const line = await b.reply((s) => s.startsWith('breed'), from, 60_000).catch((e: unknown) => String(e));
      await sleep(12_000);
      const seen = orbsSince(t0);
      note(`breed run ${run + 1}: ${line}; bar ${x0.toFixed(1)} -> ${xp(b).toFixed(1)}; ${orbLine(seen)}; ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
    expect(true).toBe(true);
  }, 900_000);
});
