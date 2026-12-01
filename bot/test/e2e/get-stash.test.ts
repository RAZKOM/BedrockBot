// e2e (tag @bds), docs/dev/get.md "Stash": the stash step on bds-get (flat, peaceful,
// truth pack). One afk-task bot (walking, the CLI's wiring) in its own random area, 4 coal ore buried
// 3 blocks under the floor next to it, the inventory full: stone pickaxe (slot 0), a shulker box
// (slot 1) and 34 stacks of cobblestone (truth:stuff), 0 slots free.
//   shulker  `!get coal 4`: the mine process pauses at once, the stash step places the shulker box next
//            to the bot, moves 27 stacks of cobblestone into it (27 item_stack_requests on the task's
//            Containers), breaks it and picks it up; the job finishes 4/4. Contents: the server's own
//            inventory packet for the box carries NBT `Items` with 1728 cobblestone, and the box placed
//            again holds 1728 cobblestone (truth:container); no box or drop is left in the world.
//            (Script API 2.10.0 has no reader for a shulker box item's contents: ItemInventoryComponent
//            is absent on it, verified with truth:getinv.)
//   chest    the same with `!set stashChest <x y z>` (a chest 10 blocks away): 27 stacks go into the
//            chest (truth:container), the shulker box stays in the inventory, empty
//   count    `!mine coal_ore 1` with 2 slots free and a home 60 blocks off: the coal leaves 1 free, the job ends
//            `1/1 done` where it stands, no stash attempt, no trip
//   far      `!mine coal_ore 3` with 1 slot free and a home 5 000 blocks off: the trip is refused with why and what to
//            do, the job ends where it stands, and the walk home after a full-inventory end does not start either
//   junk     a closed stone room (3 x 3 inside), 64 rotten flesh and 1 slot free, `!mine coal_ore 2`: the stash step
//            throws the flesh at most once (it comes back: not thrown again there, by the stash nor the room chore), and
//            the walk away digs no wall
// Env: GET_BDS_HOST / GET_BDS_PORT / GET_BDS_CONTAINER (get-truth.ts), GET_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { stashFor, type StashAttempt } from '../../src/skills/container/stash.ts';
import { clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startGetBot, teleport, truthLoaded, until, type GetBot } from './get-truth.ts';

const F = FEET_Y;

interface NbtItem {
  Name?: { value: string };
  Count?: { value: number };
}

/** Item counts in a shulker box item's NBT `Items` (the raw wire item of the inventory model). */
function nbtContents(raw: unknown): Record<string, number> {
  const list = (raw as { extra?: { nbt?: { nbt?: { value?: { Items?: { value?: { value?: NbtItem[] } } } } } } } | undefined)?.extra?.nbt?.nbt?.value?.Items?.value?.value ?? [];
  const out: Record<string, number> = {};
  for (const it of list) {
    const n = String(it.Name?.value ?? '?').replace(/^minecraft:/, '');
    out[n] = (out[n] ?? 0) + Number(it.Count?.value ?? 0);
  }
  return out;
}

describe.skipIf(!E2E)('@bds get: the stash step (Track AD)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: GetBot | undefined;
  const home: Vec3 = { x: area.x + 0.5, y: F, z: area.z + 0.5 };

  /** Fresh floor, stone 2 deep under it, 4 coal ore at 3 under the floor 2 blocks east of `at`. */
  async function buildOres(at: { x: number; z: number }): Promise<Vec3[]> {
    const b = bot!;
    await clearArea(b.truth, at, 16, 6);
    await truthLoaded(b.truth, 'fill', [at.x - 6, F - 3, at.z - 6, at.x + 8, F - 2, at.z + 6, 'stone']);
    const ores = [
      { x: at.x + 2, y: F - 3, z: at.z },
      { x: at.x + 3, y: F - 3, z: at.z },
      { x: at.x + 2, y: F - 3, z: at.z + 1 },
      { x: at.x + 3, y: F - 3, z: at.z + 1 },
    ];
    for (const p of ores) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'coal_ore']);
    return ores;
  }

  /** Pickaxe (slot 0), shulker box (slot 1), 34 stacks of cobblestone: 0 slots free (truth and model). */
  async function fillInventory(): Promise<void> {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await b.truth.ok('give', [b.name, 'undyed_shulker_box', 1]);
    const s = await b.truth.stuff(b.name, 'cobblestone', 34);
    expect(s.stacks).toBe(34);
    const inv = b.built.mobility!.world.inventory;
    await until(() => (inv.freeSlots().length === 0 ? true : undefined), 10_000, 'a full inventory in the model');
  }

  async function runCoal(label: string): Promise<{ attempt: StashAttempt; ms: number; replies: string[] }> {
    const b = bot!;
    const stash = stashFor(b.processes)!;
    const n0 = stash.attempts.length;
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get coal 4');
    expect(await b.reply((s) => s.startsWith('getting '), from)).toBe('getting 4 coal: mining coal_ore');
    const end = await b.reply((s) => s.startsWith('mine '), from, 240_000);
    const ms = Date.now() - t0;
    const replies = b.said.slice(from);
    const attempt = stash.attempts[n0];
    notes.push(`${label}: ${replies.join(' | ')}; ${(ms / 1000).toFixed(1)} s; stash log: ${b.logs.filter((l) => l.includes('stash (mine)')).slice(-2).join(' / ')}`);
    if (end !== 'mine coal_ore: 4/4 done') notes.push(`${label} log:\n    ${b.logs.filter((l) => /:(farm|stash|process|survival|nav) /.test(l)).slice(-60).join('\n    ')}`);
    expect(end).toBe('mine coal_ore: 4/4 done');
    expect(attempt).toBeDefined();
    return { attempt: attempt!, ms, replies };
  }

  beforeAll(async () => {
    await prepareServer();
    bot = await startGetBot('Stash');
    await teleport(bot, home);
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await clearArea(bot.truth, area, 16, 6).catch(() => undefined);
      await bot.truth.clearAround(home, 30).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[get-stash e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('a carried shulker box takes 27 stacks and comes back with them; the job finishes', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await teleport(b, home);
    const ores = await buildOres(area);
    await fillInventory();
    await sleep(500);
    const { attempt } = await runCoal('shulker');
    const step = attempt.steps.find((s) => s.kind === 'shulker');
    notes.push(`shulker attempt: free ${attempt.freeBefore} -> ${attempt.freeAfter} in ${attempt.ms} ms; ${JSON.stringify(step)}`);
    expect(attempt.freeBefore).toBe(0);
    expect(attempt.ok).toBe(true);
    expect(step?.moved).toEqual({ cobblestone: 27 * 64 });
    expect(step?.requests).toBe(27);
    expect(step?.shared ?? 0).toBeGreaterThanOrEqual(27);
    expect(step?.pickedUp).toBe(true);
    // the inventory: the box, 4 coal, the cobblestone that did not fit (7 stacks + what the digs dropped)
    const counts = await until(async () => {
      const c = await b.truth.counts(b.name);
      return (c.coal ?? 0) >= 4 ? c : undefined;
    }, 20_000, '4 coal', 500);
    notes.push(`shulker: inventory ${JSON.stringify(counts)}`);
    expect(counts.undyed_shulker_box).toBe(1);
    expect(counts.coal).toBe(4);
    expect(counts.cobblestone ?? 0).toBeGreaterThanOrEqual(7 * 64);
    // no box and no box drop left where it stood
    const where = step!.where!;
    expect(String((await truthLoaded<{ typeId: string }>(b.truth, 'block', [where.x, where.y, where.z])).typeId)).toBe('minecraft:air');
    expect((await b.truth.boxItems({ x: where.x + 0.5, y: where.y, z: where.z + 0.5 }, 3)).filter((i) => i.typeId.endsWith('shulker_box'))).toHaveLength(0);
    // contents: the server's inventory packet (NBT Items) ...
    const inv = mob.world.inventory;
    const slot = inv.slots.findIndex((s) => s?.name === 'undyed_shulker_box');
    const nbt = nbtContents(inv.rawItem(0, slot));
    notes.push(`shulker: box item NBT Items ${JSON.stringify(nbt)}`);
    expect(nbt).toEqual({ cobblestone: 27 * 64 });
    // ... and truth: the box placed again holds them (truth:container)
    const spot = { x: Math.floor(home.x) - 2, y: F, z: Math.floor(home.z) - 2 };
    await teleport(b, home);
    const pr = await mob.skills.place(spot, { face: 'up', item: 'undyed_shulker_box' });
    expect(pr.ok).toBe(true);
    const box = await b.truth.blockInv(spot);
    notes.push(`shulker: placed again at ${spot.x} ${spot.y} ${spot.z}: ${box.typeId} ${JSON.stringify(box.counts)}`);
    expect(box.counts['minecraft:cobblestone']).toBe(27 * 64);
    await b.truth.ok('set', [spot.x, spot.y, spot.z, 'air']);
    expect(ores.length).toBe(4);
  }, 300_000);

  it('with stashChest set, a chest 10 blocks away takes the 27 stacks instead', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const at = { x: area.x + 40, z: area.z };
    const start = { x: at.x + 0.5, y: F, z: at.z + 0.5 };
    await teleport(b, start);
    await buildOres(at);
    const chest = { x: at.x - 10, y: F, z: at.z };
    await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'chest']);
    const from = b.said.length;
    await b.command(`!set stashChest ${chest.x} ${chest.y} ${chest.z}`);
    expect(await b.reply((s) => s.startsWith('stashChest = '), from)).toMatch(new RegExp(`^stashChest = ${chest.x} ${chest.y} ${chest.z} \\(was none\\)`));
    await fillInventory();
    await sleep(500);
    try {
      const { attempt } = await runCoal('chest');
      const step = attempt.steps.find((s) => s.kind === 'chest');
      notes.push(`chest attempt: free ${attempt.freeBefore} -> ${attempt.freeAfter} in ${attempt.ms} ms; steps ${attempt.steps.map((s) => s.kind).join(',')}; ${JSON.stringify(step)}`);
      expect(attempt.ok).toBe(true);
      expect(attempt.steps.map((s) => s.kind)).toEqual(['chest']);
      expect(step?.moved).toEqual({ cobblestone: 27 * 64 });
      expect(step?.requests).toBe(27);
      expect(step?.shared ?? 0).toBeGreaterThanOrEqual(27);
      const c = await b.truth.blockInv(chest);
      notes.push(`chest: ${c.typeId} ${JSON.stringify(c.counts)}`);
      expect(c.counts['minecraft:cobblestone']).toBe(27 * 64);
      const counts = await b.truth.counts(b.name);
      notes.push(`chest: inventory ${JSON.stringify(counts)}`);
      expect(counts.undyed_shulker_box).toBe(1);
      expect(counts.coal).toBe(4);
      const inv = mob.world.inventory;
      expect(nbtContents(inv.rawItem(0, inv.slots.findIndex((s) => s?.name === 'undyed_shulker_box')))).toEqual({});
    } finally {
      const f2 = b.said.length;
      await b.command('!set stashChest default');
      await b.reply((s) => s.startsWith('stashChest = '), f2).catch(() => undefined);
      await truthLoaded(b.truth, 'container', [chest.x, chest.y, chest.z, 'clear']).catch(() => undefined);
      await truthLoaded(b.truth, 'set', [chest.x, chest.y, chest.z, 'air']).catch(() => undefined);
      await clearArea(b.truth, at, 16, 6).catch(() => undefined);
    }
  }, 300_000);

  /** Pickaxe (slot 0) and `blocks` stacks of iron blocks (neither junk nor a throwaway block: the stash moves none). */
  async function nearlyFull(blocks: number, extra?: [string, number]): Promise<void> {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    if (extra) await b.truth.ok('give', [b.name, extra[0], extra[1]]);
    const s = await b.truth.stuff(b.name, 'iron_block', blocks);
    expect(s.stacks).toBe(blocks);
    const inv = b.built.mobility!.world.inventory;
    const free = 35 - blocks - (extra ? 1 : 0);
    await until(() => (inv.freeSlots().length === free ? true : undefined), 10_000, `${free} free slots in the model`);
  }

  /** Coal ore let into the floor at these offsets from `at` (mined from beside it: nothing else dug). */
  async function floorOres(at: { x: number; z: number }, offsets: readonly [number, number][]): Promise<void> {
    const b = bot!;
    await clearArea(b.truth, at, 10, 6);
    for (const [dx, dz] of offsets) await truthLoaded(b.truth, 'set', [at.x + dx, F - 1, at.z + dz, 'coal_ore']);
  }

  it('a mine at its count with the inventory full after it ends done where it stands: no stash, no trip home', async () => {
    // the Realm 2026-12-01: a mine at 8 of 8 with 2 slots free started a trip toward a home 8 000 blocks away
    const b = bot!;
    const at = { x: area.x + 80, z: area.z };
    const start = { x: at.x + 0.5, y: F, z: at.z + 0.5 };
    await teleport(b, start);
    await floorOres(at, [[2, 0]]);
    b.task.home!.set({ x: at.x - 60, y: F, z: at.z }); // a home a walk would go to
    try {
      await nearlyFull(33); // 2 free: the coal takes one, then 1 free (under the stash step's 2)
      const stash = stashFor(b.processes)!;
      const n0 = stash.attempts.length;
      const from = b.said.length;
      const t0 = Date.now();
      await b.command('!mine coal_ore 1');
      const end = await b.reply((s) => s.startsWith('mine '), from, 120_000);
      await sleep(3000); // a stash step or a trip would start within this
      const replies = b.said.slice(from);
      const pos = b.task.position()!;
      notes.push(`count: ${replies.join(' | ')}; ${((Date.now() - t0) / 1000).toFixed(1)} s; stash attempts ${stash.attempts.length - n0}; at ${hdist2(pos, start).toFixed(1)} from the start; free ${b.built.mobility!.world.inventory.freeSlots().length}`);
      expect(end).toMatch(/^mine coal_ore: 1\/1 done( \(!unload at home\))?$/); // the hint to unload, no trip
      expect(stash.attempts.length - n0).toBe(0);
      expect(replies.filter((l) => /inventory full|unloading at home/.test(l))).toEqual([]);
      expect(hdist2(pos, start)).toBeLessThan(6);
      expect(b.built.mobility!.world.inventory.freeSlots().length).toBeLessThan(2);
    } finally {
      b.task.home!.set(undefined);
      await clearArea(b.truth, at, 10, 6).catch(() => undefined);
    }
  }, 200_000);

  it('a home more than 1000 blocks off: the trip is refused with why and what to do, the job ends where it stands and nothing walks home after it', async () => {
    const b = bot!;
    const at = { x: area.x + 120, z: area.z };
    const start = { x: at.x + 0.5, y: F, z: at.z + 0.5 };
    await teleport(b, start);
    await floorOres(at, [[2, 0], [2, 2], [2, -2]]);
    b.task.home!.set({ x: at.x + 5000, y: F, z: at.z });
    try {
      await nearlyFull(34); // 1 free: the stash step runs before the first coal
      const from = b.said.length;
      const logFrom = b.logs.length;
      await b.command('!mine coal_ore 3');
      const end = await b.reply((s) => s.startsWith('mine '), from, 120_000);
      await sleep(5000); // nothing walks off toward that home after the end either
      const replies = b.said.slice(from);
      const pos = b.task.position()!;
      notes.push(`far home: ${replies.join(' | ')}; at ${hdist2(pos, start).toFixed(1)} from the start 5 s after the end`);
      notes.push(`far home log:\n    ${b.logs.slice(logFrom).filter((l) => /home|trip|goto|walk|guard|process/i.test(l)).slice(-40).join('\n    ')}`);
      expect(end).toMatch(/^mine coal_ore: failed: got 0 of 3 coal_ore: inventory full and home is 50\d\d blocks away: I only go home to unload by myself within 1000 blocks; !home go sends me home, or !drop <item> makes room/);
      expect(replies.filter((l) => l.includes('unloading at home'))).toEqual([]);
      expect(hdist2(pos, start)).toBeLessThan(6);
    } finally {
      b.task.home!.set(undefined);
      await clearArea(b.truth, at, 10, 6).catch(() => undefined);
    }
  }, 200_000);

  it('junk thrown in a closed room that comes back is not thrown again there, and the walk away digs no wall', async () => {
    // the Realm 2026-12-01: in a tunnel the throw's walk away dug stone (more junk) and the same junk went round for minutes
    const b = bot!;
    const at = { x: area.x + 160, z: area.z };
    const start = { x: at.x + 0.5, y: F, z: at.z + 0.5 };
    await teleport(b, { ...start, y: F + 6 });
    await floorOres(at, [[1, 0], [-1, 0]]);
    // a stone room of 3 x 3 inside, 2 high, roofed: no way 4 blocks away without digging
    await truthLoaded(b.truth, 'fill', [at.x - 2, F, at.z - 2, at.x + 2, F + 2, at.z + 2, 'stone']);
    await truthLoaded(b.truth, 'fill', [at.x - 1, F, at.z - 1, at.x + 1, F + 1, at.z + 1, 'air']);
    await teleport(b, start);
    try {
      await nearlyFull(33, ['rotten_flesh', 64]); // 1 free: the stash step throws the rotten flesh
      const stash = stashFor(b.processes)!;
      const n0 = stash.attempts.length;
      const from = b.said.length;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command('!mine coal_ore 2');
      const end = await b.reply((s) => s.startsWith('mine '), from, 180_000).catch(() => 'none');
      await b.command('!mine stop');
      await sleep(1500);
      const attempts = stash.attempts.slice(n0);
      const thrown = attempts.flatMap((a) => a.steps).filter((s) => s.kind === 'drop' && (s.moved.rotten_flesh ?? 0) > 0).length;
      const notAgain = b.logs.slice(logFrom).filter((l) => l.includes('not throwing rotten_flesh again here'));
      let walls = 0;
      for (const [dx, dz] of [[-2, 0], [2, 0], [0, -2], [0, 2], [-2, -1], [2, 1]] as const)
        for (const dy of [0, 1]) {
          const t = String((await truthLoaded<{ typeId: string }>(b.truth, 'block', [at.x + dx, F + dy, at.z + dz])).typeId);
          if (t === 'minecraft:stone') walls++;
          else notes.push(`junk loop: wall cell ${dx} ${dy} ${dz} is ${t}`);
        }
      notes.push(`junk loop attempts: ${JSON.stringify(attempts).slice(0, 1500)}`);
      notes.push(`junk loop log:\n    ${b.logs.slice(logFrom).filter((l) => /stash|throw|dig|goto|break|inventory|trip|mine/i.test(l)).slice(-50).join('\n    ')}`);
      notes.push(`junk loop: ${((Date.now() - t0) / 1000).toFixed(1)} s, end "${end}"; ${attempts.length} stash attempts, rotten flesh thrown ${thrown} time(s), not thrown again ${notAgain.length} time(s); ${walls} of 12 wall cells stone`);
      expect(thrown).toBeLessThanOrEqual(1);
      expect(walls).toBe(12);
    } finally {
      await truthLoaded(b.truth, 'fill', [at.x - 2, F, at.z - 2, at.x + 2, F + 2, at.z + 2, 'air']).catch(() => undefined);
      await b.truth.clearAround(start, 8).catch(() => undefined);
      await clearArea(b.truth, at, 10, 6).catch(() => undefined);
    }
  }, 260_000);
});

const hdist2 = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
