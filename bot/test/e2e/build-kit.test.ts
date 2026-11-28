// e2e (tag @bds), Track F23 (docs/build.md "The kit is never a material"; decision 0143): a fetch build that places 2
// shulker boxes of the fireworks box's colour, with the fireworks box carried. On the Realm the bot's fireworks box (a
// red box of rockets) was counted as one of a house's 6 red boxes: the fetch brought 5 and the kit's box would have been
// built into the house with its rockets. On a flat, peaceful server with the truth pack (bds-build by default).
//   the bot carries the flight kit: a red shulker box of 128 rockets in hotbar slot 0 (the slot the placer would take
//   first), 16 rockets loose and an elytra; the home chest holds 2 empty red boxes and 16 stone bricks. The build: a
//   floor of 12 stone bricks and the 2 red boxes on it, `!build file kitbox ... fetch`.
//   Passes when the end is `done`, every cell matches, the bill said the fireworks box kept, the fetch brought both red
//   boxes (`bring red_shulker_box 2 home`), both placed boxes are empty, and the fireworks box with its 128 rockets is
//   still carried.
//   KIT_KEPT=1   run it (with BDS_E2E=1)
//   KIT_KEPT_OUT a file the summary line is appended to
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeCounts } from '../../src/chat/commands-build.ts';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { readStructure } from '../../src/skills/build/formats/index.ts';
import { writeSchem, type JavaCell } from '../../src/skills/build/formats/schem.ts';
import { resolveBlocks, stateText } from '../../src/skills/build/states.ts';
import { isShulkerBox, shulkerContents } from '../../src/skills/container/chest.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.KIT_KEPT === '1';
const OUT = process.env.KIT_KEPT_OUT;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const ROCKETS_IN_BOX = 128;
const KEPT_NOTE = '1 more is the fireworks box, kept';

/** A 4 x 2 x 3 build: a stone brick floor and 2 red shulker boxes on it. */
function kitbox(): { size: Vec3; cells: JavaCell[] } {
  const cells: JavaCell[] = [];
  for (let x = 0; x < 4; x++) for (let z = 0; z < 3; z++) cells.push({ pos: { x, y: 0, z }, java: 'stone_bricks' });
  cells.push({ pos: { x: 1, y: 1, z: 1 }, java: 'red_shulker_box' });
  cells.push({ pos: { x: 2, y: 1, z: 1 }, java: 'red_shulker_box' });
  return { size: { x: 4, y: 2, z: 3 }, cells };
}

describe.skipIf(!RUN)('@bds build: the fireworks box is never a build block (Track F23)', () => {
  const area = privateArea();
  const notes: string[] = [];
  const builds = RUN ? mkdtempSync(join(tmpdir(), 'bedrockbot-builds-')) : '';
  let bot: BuildBot | undefined;
  const c = area;
  const L = {
    home: { x: c.x, y: F, z: c.z },
    chest: { x: c.x - 3, y: F, z: c.z + 2 },
    site: { x: c.x + 4, y: F, z: c.z + 4 },
    /** Where the fireworks box is made and dropped. */
    make: { x: c.x + 2, y: F, z: c.z - 3 },
  };

  /** Every cell of the file at `at` against the world (states too). */
  async function compare(b: BuildBot, file: string, at: Vec3): Promise<{ diffs: number; compared: number; first: unknown[] }> {
    const s = readStructure(readFileSync(join(builds, file)), 'schem', file);
    const resolved = resolveBlocks(s.blocks);
    const want = new Map<string, (typeof s.blocks)[number]>(s.blocks.map((blk) => [`${blk.pos.x},${blk.pos.y},${blk.pos.z}`, blk] as const));
    const keysAt = new Map<string, string[]>();
    for (const r of resolved.cells) {
      const p = r.placement;
      keysAt.set(`${r.block.pos.x},${r.block.pos.y},${r.block.pos.z}`, [...new Set([...Object.keys(p.check), ...Object.keys(p.final), ...Object.keys(p.derived)])]);
    }
    const entry = (p: Vec3): string => {
      const w = want.get(`${p.x - at.x},${p.y - at.y},${p.z - at.z}`);
      if (!w) return 'air';
      const st = (keysAt.get(`${p.x - at.x},${p.y - at.y},${p.z - at.z}`) ?? []).filter((n) => w.states?.[n] !== undefined).map((n) => `${n}=${stateText(w.states![n])}`);
      return st.length ? `${w.name}[${st.join(';')}]` : w.name;
    };
    let diffs = 0;
    let compared = 0;
    const first: unknown[] = [];
    for (let y = 0; y < s.size.y; y++) {
      const d = await b.truth.blocksDiff({ x: at.x, y: at.y + y, z: at.z }, { x: at.x + s.size.x - 1, y: at.y + y, z: at.z + s.size.z - 1 }, entry);
      diffs += d.diffs;
      compared += d.count;
      first.push(...d.first.slice(0, 10));
    }
    return { diffs, compared, first };
  }

  /** The carried shulker boxes with their contents (the inventory model's wire items). */
  const boxes = (b: BuildBot): { slot: number; name: string; contents: Record<string, number> }[] => {
    const inv = b.built.mobility!.world.inventory;
    return inv.slots.slice(0, 36).flatMap((s, i) => (s && isShulkerBox(s.name) ? [{ slot: i, name: s.name, contents: shulkerContents(inv.rawItem(0, i)) }] : []));
  };

  beforeAll(async () => {
    const k = kitbox();
    writeFileSync(join(builds, 'kitbox.schem'), writeSchem(k.size, k.cells, 3));
    await prepareServer();
    bot = await startBuildBot('Kit', builds, { home: L.home }, { settings: { autoUnload: false, autoMend: false, autoFly: false } });
    await teleport(bot, centre(L.home));
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']).catch(() => undefined);
      await teleport(bot, centre(L.home)).catch(() => undefined);
      await clearArea(bot.truth, L.home, 14, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    rmSync(builds, { recursive: true, force: true });
    if (OUT) appendFileSync(OUT, `  notes: ${notes.join('\n  ')}\n`);
    console.log(`[build-kit e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 300_000);

  it('a build of 2 red boxes with a red fireworks box carried: the box kept, 2 fetched and placed empty, the rockets still in the kit', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await clearArea(b.truth, L.home, 14, 6);
    await b.truth.ok('clearmobs', [c.x + 0.5, F, c.z + 0.5, 60]);
    // the home chest: 2 empty red boxes and 16 stone bricks
    await truthLoaded(b.truth, 'set', [L.chest.x, L.chest.y, L.chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']);
    await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'red_shulker_box', 1, 2]);
    await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'stone_bricks', 16, 1]);
    // the fireworks box: a red box of 128 rockets made, broken by the console and picked up into slot 0
    await b.truth.ok('clear', [b.name]);
    await teleport(b, centre({ x: L.make.x, y: F, z: L.make.z - 2 }));
    await truthLoaded(b.truth, 'set', [L.make.x, L.make.y, L.make.z, 'red_shulker_box']);
    await truthLoaded(b.truth, 'chestput', [L.make.x, L.make.y, L.make.z, 'firework_rocket', 64, ROCKETS_IN_BOX / 64]);
    await until(async () => {
      const r = await b.truth.ok<{ counts?: Record<string, number> }>('container', [L.make.x, L.make.y, L.make.z]);
      return Object.values(r.counts ?? {}).reduce((a, v) => a + v, 0) === ROCKETS_IN_BOX ? true : undefined;
    }, 10_000, 'the fireworks box filled');
    await buildCmd('setblock', String(L.make.x), String(L.make.y), String(L.make.z), 'air', '[]', 'destroy');
    const kitBox = (): { slot: number; name: string; contents: Record<string, number> } | undefined => boxes(b).find((x) => (x.contents.firework_rocket ?? 0) > 0);
    for (let i = 0; i < 3 && !kitBox(); i++) {
      await mob.skills.collect(5 + 3 * i, 100, { origin: centre(L.make), filter: (it) => isShulkerBox(it.name) });
      await until(() => (kitBox() ? true : undefined), 4_000, 'the fireworks box in the inventory').catch(() => undefined);
    }
    const k0 = kitBox();
    if (!k0) throw new Error('the fireworks box was not picked up');
    // the rest of the kit (after the box: it keeps slot 0), at home
    await b.truth.ok('setslot', [b.name, 1, 'firework_rocket', 16]);
    await b.truth.ok('setslot', [b.name, 9, 'elytra', 1]);
    await teleport(b, centre(L.home));
    await sleep(1500);
    const scan = await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, retry: true });
    notes.push(`scan ${scan.found} found, ${scan.read.length} read; home holds ${JSON.stringify(Object.fromEntries(homeCounts(b.task)))}; the fireworks box in slot ${k0.slot} with ${k0.contents.firework_rocket} rockets`);
    expect(homeCounts(b.task).get('red_shulker_box')).toBe(2);

    const label = `file kitbox ${L.site.x} ${L.site.y} ${L.site.z}`;
    // the bill first (`!build materials`, then `!build more` for the full text): the fireworks box said kept
    const mFrom = b.said.length;
    await b.command(`!build materials ${label}`);
    await b.reply((x) => x.startsWith('materials for '), mFrom, 30_000);
    await sleep(1500);
    if (!b.said.slice(mFrom).some((l) => l.includes(KEPT_NOTE))) {
      await b.command('!build more');
      await sleep(2500);
    }
    const bill = b.said.slice(mFrom);
    notes.push(`bill: ${bill.join(' || ')}`);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!build ${label} fetch`);
    const end = await b.reply((x) => (x.startsWith(`build file kitbox at ${L.site.x} ${L.site.y} ${L.site.z}:`) && !x.includes(': fetching')) || /^build: (nothing fetched|fetch for .* stopped)/.test(x), from, 600_000);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 120_000, 'the build over', 500);
    const s = (Date.now() - t0) / 1000;
    const cmp = await compare(b, 'kitbox.schem', L.site);
    const placed = [];
    for (const x of [1, 2]) placed.push(await b.truth.ok<{ typeId?: string; total?: number }>('container', [L.site.x + x, L.site.y + 1, L.site.z + 1]).catch((e: unknown) => ({ error: String(e) })));
    const k1 = kitBox();
    const replies = b.said.slice(from);
    const fetched = b.build.fetched;
    const keptSaid = bill.find((l) => l.includes(KEPT_NOTE));
    const line = `kitbox: ${end} (${s.toFixed(0)} s); fetch steps ${fetched.join(' | ')}; blocksdiff ${cmp.diffs} of ${cmp.compared} ${JSON.stringify(cmp.first)}; placed boxes ${JSON.stringify(placed)}; the fireworks box after: ${k1 ? `slot ${k1.slot}, ${k1.name}, ${k1.contents.firework_rocket} rockets` : 'GONE'}; boxes carried ${JSON.stringify(boxes(b))}; the bill said kept: ${keptSaid ? 'yes' : 'no'}`;
    notes.push(line);
    notes.push(`replies: ${replies.join(' || ')}`);
    notes.push(`logs: ${b.logs.slice(logFrom).filter((l) => / build: (fetch|bill|job|time|plan)/.test(l)).slice(-30).join(' || ')}`);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
    expect(end).toMatch(/: done, /);
    expect(cmp.diffs).toBe(0);
    expect(fetched).toContain('bring red_shulker_box 2 home');
    for (const p of placed) expect(p).toMatchObject({ total: 0 });
    expect(k1?.name).toBe('red_shulker_box');
    expect(k1?.contents.firework_rocket).toBe(ROCKETS_IN_BOX);
    expect(keptSaid).toBeDefined();
  }, 900_000);
});
