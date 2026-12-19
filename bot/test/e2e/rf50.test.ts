// e2e (tag @bds), Track RF50 (Realm check 46): the farm's end stash after a chest that took only part, and a box `!get`
// emptied partly. On bds-home (flat, randomtickspeed 0, no mob spawning, truth pack), one bot in its own random area.
//   stash    a field of 8 x 8 ripe carrots, the bot with an iron hoe, `!farm 4`; a chest by the field's south edge (in
//            findChest's look) with room for 24 carrots only, and a chest the home logistics remember 16 and 16 off the
//            field's far corner: the run's end stores 24 in the first, then the rest of what it carries over its keep in
//            the second, and says nothing is left (on the Realm: the first took 85, was full, and the stash stopped: 850
//            carried with no line and no walk home).
//   getback  two chests of 27 full stacks of carrot (T, U) and a chest of 3 empty shulker boxes (S) by home; `!unload`
//            boxes the stacks (tidy steps: one full box of 1728 in each of T and U); `!get carrot 900` takes one box out
//            whole (half a box or more wanted) and 900 out of it; the box with 828 left goes back into the chest it came
//            from, that chest's record holds its 828 (`!stock carrot` true) and S's record counts its empty box as a spare
//            (on the Realm the box went to whichever chest the next unload chose, and the record had no contents for it
//            until the chest was read again).
//   forecast a chest 23 blocks from the chest of spares holding 14 full stacks of carrot, the bot at home with 14 full
//            stacks (64 kept): `!unload` forecasts 27 full stacks there after its deposit, takes an empty box first, and
//            the tidy step boxes them at that chest (on the Realm the record the tidy planned on after the deposit was
//            the window as it opened: no step came, the box went back).
//   useend   a sprint walk (forward and the sprint key held), a bite forced mid-walk (food 19, easy): the server's end
//            of the use (its `action` off) against the eater's let-go, and the corrections in the 40 inputs after it
//            (on the Realm 7 to 10 inputs after a let-go: 0.15 to 0.2, the server still slowing the body).
//   corner   a wall 3 high with an open wooden door, crossed going west after a diagonal approach (the Realm's door
//            corner, 0.94 there), walks with no bite and with a bite that ends a few inputs before the door: the
//            corrections of each (no bite: the model's own collisions at the door's panel).
// Env: HOME_BDS_* (home-truth.ts), RF50_ONLY=stash,forecast,getback,useend,corner, RF50_RUNS (4), RF50_BEFORE=1 (the old
// code's run: notes only), RF50_LOG=1.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import type { CorrectionEvent, InputLoopEvent } from '../../src/skills/input/inputLoop.ts';
import { isShulkerBox, shulkerContents } from '../../src/skills/container/chest.ts';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF50_BEFORE === '1';
const LOG = process.env.RF50_LOG === '1';
const W = 8;
const RUNS = Number(process.env.RF50_RUNS ?? 4);
const want = (k: string): boolean => process.env.RF50_ONLY === undefined || process.env.RF50_ONLY.split(',').includes(k);
const strip = (l: string): string => l.replace(/^\S+ \w+ /, '');

describe.skipIf(!E2E)("@bds Track RF50: the farm's end stash goes on after a partial store; a box `!get` emptied partly goes back to its chest", () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const seen = new Set<unknown>();

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf50');
    bot = b;
    b.settings.set('autoFood', 'off');
    await homeCmd('gamerule', 'randomtickspeed', '0');
    await teleport(b, { x: c.x + 8.5, y: F, z: c.z + 8.5 });
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, { x: c.x + 10, z: c.z + 10 }, 32, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      bot.task.home?.set(undefined);
      await bot.stop();
    }
    process.stdout.write(`[rf50 e2e] BDS ${E2E_VERSION}, area cell ${area.cell}${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  const counts = async (b: HomeBot, p: Vec3): Promise<Record<string, number>> => (await b.truth.ok<{ counts?: Record<string, number> }>('container', [p.x, p.y, p.z]).catch(() => ({ counts: {} }))).counts ?? {};
  const carrotsIn = (r: Record<string, number>): number => Object.entries(r).filter(([k]) => /(^|:)carrot$/.test(k)).reduce((n, [, v]) => n + v, 0);

  it.skipIf(!want('stash'))('stash: a chest in view takes 24 and is full; the rest of the surplus goes to the next chest (before: the stash stopped, the rest carried, nothing said)', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    b.settings.set('autoUnload', 'on');
    const x0 = c.x - W / 2;
    const z0 = c.z - W / 2;
    const near: Vec3 = { x: c.x, y: F, z: z0 + W + 2 }; // 2 south of the field: findChest's (radius 4 + 16 of the start)
    const far: Vec3 = { x: x0 + W - 1 + 16, y: F, z: z0 + W - 1 + 16 };
    await clearAreaHome(b.truth, { x: c.x + 10, z: c.z + 10 }, 32, 6);
    await truthLoaded(b.truth, 'field', [x0, F - 1, z0, W, W, 'carrots', 7]);
    for (const p of [near, far]) await truthLoaded(b.truth, 'fill', [p.x, p.y, p.z, p.x, p.y, p.z, 'chest']);
    await b.truth.chestPut(near, 'cobblestone', 64, 26);
    await b.truth.chestPut(near, 'carrot', 40, 1); // room for 24 carrots
    homeControlOf(b.task)!.memory().set({ x: far.x, y: far.y, z: far.z, kind: 'chest', size: 27, free: 27, stacks: 0, contents: {}, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: Date.now() });
    b.task.home!.set({ x: c.x - 40, y: F, z: c.z - 4 });
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await until(() => (mob.world.inventory.count('iron_hoe') >= 1 ? true : undefined), 10_000, 'hoe');
    await teleport(b, { x: c.x + 0.5, y: F, z: z0 - 1.5 });
    await until(() => (mob.world.blockAt({ x: x0 + W - 1, y: F, z: z0 + W - 1 })?.name === 'carrots' ? true : undefined), 15_000, 'the field in the world model');
    const from = b.logs.length;
    const t0 = Date.now();
    await b.command('!farm 4');
    const proc = await until(() => (b.processes.find('farm') as FarmProcess[]).find((p) => !seen.has(p)), 10_000, 'farm process');
    seen.add(proc);
    const end = await Promise.race([proc.result.then((r) => String(r)), new Promise<string>((r) => setTimeout(() => r('timeout'), 300_000))]);
    if (end === 'timeout') await b.command('!stop');
    const logs = b.logs.slice(from).map(strip);
    const said = logs.filter((l) => /\bfarm: .*(stored|not stored|using the chest|no chest near the field for|deposited|not the chest)/.test(l));
    const inNear = carrotsIn(await counts(b, near));
    const inFar = carrotsIn(await counts(b, far));
    const line = logs.find((l) => l.includes('over what I keep not stored'));
    notes.push(`stash: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${proc.task.endLine()}; carried ${mob.world.inventory.count('carrot')}; near chest ${inNear} carrot, far chest ${inFar}`, ...said.map((l) => `    ${l}`));
    if (BEFORE) return;
    expect(end).toBe('done');
    expect(inNear).toBe(64);
    expect(inFar).toBeGreaterThan(0);
    expect(line).toBeUndefined();
    expect(proc.task.unstashed).toBeUndefined();
    expect(proc.task.endLine()).not.toContain('container_full');
  }, 420_000);

  it.skipIf(!want('forecast'))("forecast: a deposit that leaves 27 full stacks at a far chest: the box taken first boxes them there (before: no tidy step after the deposit, the box carried back)", async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    b.settings.set('autoUnload', 'off');
    b.settings.set('throwawayMin', '0');
    const home: Vec3 = { x: c.x, y: F, z: c.z };
    const S: Vec3 = { x: c.x - 3, y: F, z: c.z + 3 };
    const X: Vec3 = { x: c.x + 20, y: F, z: c.z }; // 23 from the chest of spares
    await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 });
    await clearAreaHome(b.truth, { x: c.x + 8, z: c.z }, 20, 4);
    b.task.home!.set(home);
    b.settings.set('homeChestRadius', '32');
    for (const p of [S, X]) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
    await b.truth.chestPut(X, 'carrot', 64, 14);
    await b.truth.chestPut(S, 'undyed_shulker_box', 1, 3);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_pickaxe', 1]);
    for (let i = 0; i < 14; i++) await b.truth.ok('give', [b.name, 'carrot', 64]);
    await until(() => (inv.count('iron_pickaxe') >= 1 && inv.count('carrot') >= 14 * 64 ? true : undefined), 10_000, 'the kit');
    let from = b.said.length;
    await b.command('!chests scan');
    await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
    await until(() => (b.home.logistics.busy ? undefined : true), 60_000, 'the chore idle');
    await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 }); // (the scan walked to the far chest: home again)
    {
      // (a probe: the forecast and what it plans on)
      const lg = b.home.logistics as unknown as { tidyAfter(): unknown; plan(a: boolean, b: undefined, o: object): { moves: unknown[]; steps: unknown[] } };
      const m = homeControlOf(b.task)!.memory();
      notes.push(`forecast probe: tidyAfter ${JSON.stringify(lg.tidyAfter())}; moves ${JSON.stringify(lg.plan(false, undefined, { on: false }).moves)}; X ${JSON.stringify({ ...m.get(X), mending: undefined })}; S boxes ${JSON.stringify(m.get(S)?.boxes)}`);
    }
    const logFrom = b.logs.length;
    from = b.said.length;
    await b.command('!unload');
    const end = await b.reply((s) => s.startsWith('unloaded') || s.startsWith('unload: '), from, 300_000);
    await until(() => (b.home.logistics.busy ? undefined : true), 120_000, 'the chore idle');
    const rep = b.home.logistics.lastUnload!;
    const x = await counts(b, X);
    const s = await counts(b, S);
    const boxes = (r: Record<string, number>): number => Object.entries(r).filter(([k]) => isShulkerBox(k.replace(/^minecraft:/, ''))).reduce((n, [, v]) => n + v, 0);
    const lines = b.logs.slice(logFrom).map(strip).filter((l) => /unload|tidy|box|deposit/.test(l));
    const recX = homeControlOf(b.task)!.memory().get(X);
    notes.push(`forecast: \`${end}\`; boxed ${rep.boxed?.length ?? 0}; X boxes ${boxes(x)}, carrot ${carrotsIn(x)}; S boxes ${boxes(s)}; X record fullStacks ${JSON.stringify(recX?.fullStacks)}`, ...lines.slice(0, LOG ? 60 : 12).map((l) => `    ${l}`));
    if (BEFORE) return;
    expect(lines.some((l) => l.includes('took an empty box from'))).toBe(true);
    expect(lines.some((l) => l.includes('goes back to the chest of spares'))).toBe(false);
    expect(rep.boxed).toEqual([expect.objectContaining({ item: 'carrot', stacks: 27 })]);
    expect(boxes(x)).toBe(1);
    expect(boxes(s)).toBe(2);
    expect(inv.slots.slice(0, 36).some((st) => !!st && isShulkerBox(st.name))).toBe(false);
  }, 600_000);
  // (the forecast's far chest is outside the next case's area: gone, with its record and the radius)
  afterEach(async () => {
    const b = bot;
    if (!b || !c) return;
    b.settings.set('homeChestRadius', '16');
    for (const p of [{ x: c.x + 20, y: F, z: c.z }]) {
      await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'air']);
      homeControlOf(b.task)?.memory().delete(p);
    }
  });

  it.skipIf(!want('getback'))('getback: a box `!get` emptied partly goes back into its chest, its contents in the record; the spares counted (before: the box filed by the next unload anywhere, its contents not recorded)', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    b.settings.set('autoUnload', 'off');
    b.settings.set('throwawayMin', '0');
    const home: Vec3 = { x: c.x, y: F, z: c.z };
    const T: Vec3 = { x: c.x + 3, y: F, z: c.z };
    const U: Vec3 = { x: c.x, y: F, z: c.z - 3 };
    const S: Vec3 = { x: c.x - 3, y: F, z: c.z + 3 };
    await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 });
    await clearAreaHome(b.truth, c, 12, 4);
    b.task.home!.set(home);
    for (const p of [T, U, S]) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
    for (const p of [T, U]) await b.truth.chestPut(p, 'carrot', 64, 27);
    await b.truth.chestPut(S, 'undyed_shulker_box', 1, 3);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_pickaxe', 1]);
    await b.truth.ok('give', [b.name, 'cobblestone', 8]);
    await until(() => (inv.count('iron_pickaxe') >= 1 && inv.count('cobblestone') >= 8 ? true : undefined), 10_000, 'the kit');
    const ask = async (cmd: string, end: (s: string) => boolean, ms = 240_000): Promise<string> => {
      const from = b.said.length;
      await b.command(cmd);
      const r = await b.reply(end, from, ms);
      await until(() => (b.home.logistics.busy ? undefined : true), 60_000, 'the chore idle');
      return r;
    };
    const boxes = (r: Record<string, number>): number => Object.entries(r).filter(([k]) => isShulkerBox(k.replace(/^minecraft:/, ''))).reduce((n, [, v]) => n + v, 0);
    await ask('!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    // (a probe: every write of the two chests' records, with who wrote it)
    const memo = homeControlOf(b.task)!.memory();
    const realSet = memo.set.bind(memo);
    const writes: string[] = [];
    memo.set = (r) => {
      if ([T, U].some((p) => r.x === p.x && r.z === p.z)) writes.push(`${r.x} ${r.z}: boxes ${JSON.stringify(r.boxes)} inBoxes ${JSON.stringify(r.inBoxes)} carrot ${r.contents.carrot} <- ${(new Error().stack ?? '').split('\n').slice(2, 6).map((x) => x.trim().replace(/^at /, '').replace(/\(.*[\\/]/, '(')).join(' < ')}`);
      return realSet(r);
    };
    try {
      const tidy = await ask('!unload', (s) => s.startsWith('unloaded') || s.startsWith('unload: '));
      notes.push(`getback: tidy \`${tidy}\`; T ${JSON.stringify(await counts(b, T))}, U ${JSON.stringify(await counts(b, U))}`);
      const logFrom = b.logs.length;
      const got = await ask('!get carrot 900', (s) => s.startsWith('get carrot:'));
      // (the chest the take came out of: the bring's own line, else the chest that lost its box, as before the fix)
      const out = b.logs.slice(logFrom).map(strip).map((l) => / out of a shulker box from chest (-?\d+) -?\d+ (-?\d+)/.exec(l)).find((m) => !!m);
      const outAt = out ? { x: Number(out[1]), z: Number(out[2]) } : undefined;
      const src = outAt ? [T, U].find((p) => p.x === outAt.x && p.z === outAt.z) : boxes(await counts(b, T)) === 0 ? T : boxes(await counts(b, U)) === 0 ? U : undefined;
      await mob.loop.waitTicks(40);
      await until(() => (b.home.logistics.busy ? undefined : true), 120_000, 'the chore idle');
      const boxSlot = inv.slots.slice(0, 36).findIndex((s) => !!s && isShulkerBox(s.name));
      const carriedBox = boxSlot >= 0 ? JSON.stringify(shulkerContents(inv.rawItem(0, boxSlot))) : 'none';
      // the next unload (the Realm's home chore): where a box still carried goes
      if (boxSlot >= 0) await ask('!unload', (s) => s.startsWith('unloaded') || s.startsWith('unload: '));
      const after = { T: await counts(b, T), U: await counts(b, U), S: await counts(b, S) };
      const recSrc = src ? memo.get(src) : undefined;
      const recS = memo.get(S);
      const stock = await ask('!stock carrot', (s) => s.startsWith('carrot: '), 60_000);
      const lines = b.logs.slice(logFrom).map(strip).filter((l) => /bring|supply|unload|stored|box/.test(l));
      const where = (p: Vec3 | undefined): string => (p === T ? 'T' : p === U ? 'U' : 'none');
      notes.push(
        `getback: \`${got}\`; out of ${where(src)}; box carried after the get: ${carriedBox}; boxes T ${boxes(after.T)}, U ${boxes(after.U)}, S ${boxes(after.S)}; loose carrot T ${carrotsIn(after.T)}, U ${carrotsIn(after.U)}`,
        `    ${where(src)} record: boxes ${JSON.stringify(recSrc?.boxes)}, inBoxes ${JSON.stringify(recSrc?.inBoxes)}, boxList ${JSON.stringify(recSrc?.boxList)}, contents carrot ${recSrc?.contents.carrot}`,
        `    S record: boxes ${JSON.stringify(recS?.boxes)}; ${stock}`,
        ...lines.slice(0, LOG ? 80 : 14).map((l) => `    ${l}`),
        ...(LOG ? writes.map((w) => `    write ${w}`) : []),
      );
      if (BEFORE) return;
      expect(got).toBe('get carrot: took 900 carrot');
      expect(src).toBeDefined();
      expect(inv.slots.slice(0, 36).some((s) => !!s && isShulkerBox(s.name))).toBe(false);
      expect(boxes(after.T)).toBe(1);
      expect(boxes(after.U)).toBe(1);
      expect(boxes(after.S)).toBe(1);
      expect(recSrc?.inBoxes?.carrot).toBe(1728 - 900);
      expect(recSrc?.contents.carrot ?? 0).toBe(carrotsIn(src === T ? after.T : after.U));
      expect(recS?.boxes).toEqual({ empty: 1, full: 0 });
      expect(stock).toContain(`(${1728 + 1728 - 900} in all)`);
      expect(stock).toContain(`${1728 - 900} in boxes in chest ${src!.x} ${src!.y} ${src!.z}`);
    } finally {
      memo.set = realSet;
    }
  }, 900_000);
  /** food 19 (no bite of the kit's own), easy (the bar stays), carrots carried. */
  async function food19(b: HomeBot): Promise<void> {
    await homeCmd('difficulty', 'easy');
    const inv = b.built.mobility!.world.inventory;
    if (inv.count('carrot') < 16) {
      await b.truth.ok('give', [b.name, 'carrot', 16]);
      await until(() => (inv.count('carrot') >= 16 ? true : undefined), 10_000, 'carrots');
    }
    await b.truth.ok('setfood', [b.name, 19, 20, 0]);
    await until(() => (b.built.mobility!.world.self.food === 19 ? true : undefined), 5_000, 'food 19 in the model');
  }

  /** the loop's corrections and use events while `fn` runs, and the inputs the eater let a bite go at. */
  async function watched<T>(b: HomeBot, fn: () => Promise<T>): Promise<{ out: T; corrections: CorrectionEvent[]; uses: InputLoopEvent[]; letGo: number[] }> {
    const loop = b.built.mobility!.loop;
    const corrections: CorrectionEvent[] = [];
    const uses: InputLoopEvent[] = [];
    const letGo: number[] = [];
    const off = loop.onEvent((e) => {
      if (e.kind === 'correction') corrections.push(e);
      if (e.kind === 'use') uses.push(e);
    });
    const real = loop.setItemUse.bind(loop);
    loop.setItemUse = (on: boolean) => {
      if (!on) letGo.push(Number(loop.state.tick) + 1);
      real(on);
    };
    try {
      return { out: await fn(), corrections, uses, letGo };
    } finally {
      loop.setItemUse = real;
      off();
    }
  }

  it.skipIf(!want('useend'))(`useend: a bite mid-sprint with the sprint key held: the server's end against the let-go, the corrections after (${RUNS} runs)`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    await clearAreaHome(b.truth, c, 40, 4);
    const worst: number[] = [];
    let row = c.z - 16;
    try {
      for (let run = 1; run <= RUNS; run++) {
        await food19(b);
        await teleport(b, { x: c.x - 30 + 0.5, y: F, z: (row += 4) + 0.5 });
        await mob.loop.waitTicks(20);
        const w = await watched(b, async () => {
          mob.loop.setCommand({ forward: 1, strafe: 0, yaw: -90, pitch: 0, jump: false, sneak: false, sprint: true });
          await mob.loop.waitTicks(15);
          const eat = await kit.eater.eat({ force: true });
          await mob.loop.waitTicks(40);
          mob.loop.release();
          await mob.loop.waitTicks(5);
          return eat;
        });
        const ended = w.uses.find((e) => e.kind === 'use' && e.state === 'ended');
        const endTick = ended?.kind === 'use' ? Number(ended.tick) : undefined;
        const let1 = w.letGo[0];
        const after = w.corrections.filter((e) => let1 !== undefined && Number(e.tick) >= let1);
        const worstAfter = Math.max(0, ...after.map((e) => e.error ?? 0));
        worst.push(worstAfter);
        notes.push(
          `useend ${run}: eat ${w.out.ok ? 'ok' : w.out.reason}; let go at ${let1}, the server's end stamped ${endTick ?? '?'} (${endTick !== undefined && let1 !== undefined ? endTick - let1 : '?'} from the let-go), replayed ${ended?.kind === 'use' ? ended.replayed : '?'}; ` +
            `${after.length} corrections after the let-go, worst ${worstAfter.toFixed(3)}; in the bite ${w.corrections.length - after.length}` +
            (LOG ? `; ${w.corrections.map((e) => `tick ${e.tick}: ${e.error?.toFixed(3)} vel ${Math.hypot(e.delta.x, e.delta.z).toFixed(4)}`).join(', ')}` : ''),
        );
      }
    } finally {
      mob.loop.release();
      await homeCmd('difficulty', 'peaceful');
    }
    if (!BEFORE) for (const x of worst) expect(x).toBeLessThan(0.1);
  }, 600_000);

  it.skipIf(!want('corner'))(`corner: an open door in a wall crossed going west, with and without a bite before it (${RUNS} runs)`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    await clearAreaHome(b.truth, c, 20, 4);
    const xw = c.x;
    const door: Vec3 = { x: xw, y: F, z: c.z };
    await truthLoaded(b.truth, 'fill', [xw, F, c.z - 5, xw, F + 2, c.z + 5, 'stone']);
    await truthLoaded(b.truth, 'set', [door.x, door.y, door.z, 'air']);
    await truthLoaded(b.truth, 'set', [door.x, door.y + 1, door.z, 'air']);
    await truthLoaded(b.truth, 'door', [door.x, door.y, door.z, 'wooden_door', 'west', 0, 1]);
    const rows: { bite: boolean; worst: number }[] = [];
    try {
      for (let run = 1; run <= RUNS * 2; run++) {
        const bite = run % 2 === 0;
        await food19(b);
        await teleport(b, { x: xw + 5.5, y: F, z: c.z + 3.5 });
        await mob.loop.waitTicks(20);
        const logFrom = b.logs.length;
        const w = await watched(b, async () => {
          const eat = bite ? kit.eater.eat({ force: true }) : undefined;
          if (eat) await mob.loop.waitTicks(20); // (most of the bite standing: it ends a few inputs into the walk)
          const g = await mob.skills.goto({ type: 'block', p: { x: xw - 4, y: F, z: c.z - 1 } }, { timeoutTicks: 400, digWay: false });
          await eat;
          await mob.loop.waitTicks(10);
          return g;
        });
        const worst = Math.max(0, ...w.corrections.map((e) => e.error ?? 0));
        rows.push({ bite, worst });
        const fmt = (p: Vec3 | undefined): string => (p ? `${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}` : '?');
        notes.push(
          `corner ${run} (${bite ? 'a bite before' : 'no bite'}): goto ${w.out.ok ? 'ok' : w.out.reason}; ${w.corrections.length} corrections, worst ${worst.toFixed(3)}; ` +
            w.corrections.slice(0, 4).map((e) => `local ${fmt(e.local)} server ${fmt(e.server)} (${e.error?.toFixed(3)})`).join('; '),
          ...(LOG ? b.logs.slice(logFrom).filter((l) => /eat: |correction #|use at/.test(l)).map((l) => `    ${strip(l)}`) : []),
        );
      }
    } finally {
      await homeCmd('difficulty', 'peaceful');
      await clearAreaHome(b.truth, c, 20, 4);
    }
    // the model's own collisions at the door: no correction without a bite
    for (const r of rows.filter((x) => !x.bite)) expect(r.worst).toBeLessThan(0.1);
    if (!BEFORE) for (const r of rows) expect(r.worst).toBeLessThan(0.3);
  }, 900_000);
});
