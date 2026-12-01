// On a core-style server (docs/trading.md "A Mending book for your gear", decision 0162): `!mending` on a real bot
// process with the panel on, in a flat area of its own.
//   librarian  librarians are summoned one at a time next to a lectern (`minecraft:become_librarian`, slowed) and the
//              bot reads each one (`!trades near`, its trade book's file) until one sells a Mending book at a level it
//              has reached (the book a librarian sells is drawn at random); the others are removed
//   status     `!mending status`: the iron pickaxe without Mending, the Mending book on offer with its price and age
//   apply      `!mending iron_pickaxe` with the price in emeralds, a book and level 30: done; the server holds the
//              emeralds, the book and the Mending book spent and the pickaxe kept, the level 2 lower (a /testfor of the
//              level), and `!mending status` (the inventory as the server sent it, with the item's enchantments) shows
//              Mending on the pickaxe
//   again      `!mending iron_pickaxe` once more: refused, it has Mending
//   missing    a plain iron pickaxe and too few emeralds: the line that says how many are missing
// At the end the librarian, the lectern, the anvil and the drops are gone, the area flat again, the bot's inventory
// cleared and the two gamerules set (dodaylightcycle, domobspawning) back to true.
// Env: MK2_PANEL_PORT (default a random port in 10690..10699), MK2_CELL=0..63 (the area, default random), MK2_OUT=<file>
// (the measured lines appended), MK2_TRIES (librarians at most, default 400), core-truth.ts (CORE_BDS_HOST /
// CORE_BDS_PORT / CORE_BDS_CONTAINER: bds-world on 19142). Needs BDS_E2E=1.
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandRequestPacket } from '../../src/chat/route.ts';
import type { TradeWindow } from '../../src/skills/trade/offers.ts';
import { clearArea, coreCmd, CORE_CONTAINER, CORE_TARGET, E2E, FEET_Y, sleep, uniqueName, until, waitOnline, type CoreCli } from './core-truth.ts';
import { connectObserver, panelClient, panelPort, quitPanelCli, startPanelCli, type Observer, type PanelCli } from './panel-e2e.ts';

const panel = panelClient(panelPort(process.env.MK2_PANEL_PORT, 10690));
const MENDING = 26;

/** A cell of its own: a 256-block grid at x, z = 26 624 (the trade e2e's is at 24 576). */
function area(): { x: number; z: number; cell: number } {
  const cell = process.env.MK2_CELL ? Number(process.env.MK2_CELL) : randomInt(64);
  return { cell, x: 26624 + 256 * (cell % 8) + 128, z: 26624 + 256 * Math.floor(cell / 8) + 128 };
}

/** The open Mending book offer of a window (the villager's level reaches it), if any. */
function mendingOffer(w: TradeWindow): TradeWindow['offers'][number] | undefined {
  return w.offers.find((o) => o.tier <= w.level && o.sell.name === 'enchanted_book' && (o.sell.enchants ?? []).some((e) => e.id === MENDING) && o.maxUses > o.uses);
}

describe.skipIf(!E2E)('the Mending kit: !mending (docs/trading.md)', () => {
  const A = area();
  const X = A.x;
  const Z = A.z;
  const G = FEET_Y;
  const notes: string[] = [];
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;
  let obs: Observer | undefined;
  let libTag: string | undefined;
  let offer: TradeWindow['offers'][number] | undefined;
  const LIB = { x: X + 2.5, y: G, z: Z + 0.5 };
  const LECTERN = { x: X + 3, y: G, z: Z + 2 };
  const ANVIL = { x: X - 2, y: G, z: Z + 3 };
  const note = (line: string): void => {
    notes.push(line);
    console.log(`[mk2] ${line}`);
  };
  const truth = () => obs!.truth;
  const bot = (): string => cli!.name;
  const cmd = async (text: string): Promise<string[]> => {
    const r = await panel.cmd(text);
    expect(r.status, `${text}: ${JSON.stringify(r.body)}`).toBe(200);
    return r.body.replies;
  };
  const key = (c: { ts: number; text: string }): string => `${c.ts} ${c.text}`;
  const listed = async (): Promise<Set<string>> => new Set((await panel.state()).chat.map(key));
  const said = (re: RegExp, before: Set<string>, ms = 60_000): Promise<string> =>
    until(async () => (await panel.state()).chat.find((c) => !before.has(key(c)) && re.test(c.text))?.text, ms, `a line like ${re}`, 200);
  /** Run `text`, wait for its end line; the time from the post to the line. */
  const runJob = async (text: string, end: RegExp, ms = 180_000): Promise<{ line: string; ms: number; replies: string[] }> => {
    const before = await listed();
    const t = Date.now();
    const replies = await cmd(text);
    const line = await said(end, before, ms).catch(async (e: unknown) => {
      const lines = (await panel.state()).chat.filter((c) => !before.has(key(c))).map((c) => c.text);
      throw new Error(`${String(e)}; ${text} answered ${JSON.stringify(replies)}, then said ${JSON.stringify(lines)}; log: ${cli!.output().split('\n').filter((l) => /mending|trade|anvil|\[process\]/.test(l)).slice(-20).join(' / ')}`);
    });
    return { line, ms: Date.now() - t, replies };
  };
  const inv = async (): Promise<Record<string, number>> => {
    const r = await truth().ok<{ counts: Record<string, number> }>('inv', [bot()], 20_000);
    return Object.fromEntries(Object.entries(r.counts).map(([k, v]) => [k.replace(/^minecraft:/, ''), v]));
  };
  /** Clear the bot's inventory and give it these, then wait until the bot's own model holds them (its status). */
  const holding = async (items: Record<string, number>): Promise<void> => {
    await truth().ok('clear', [bot()], 20_000);
    for (const [k, n] of Object.entries(items)) await truth().ok('give', [bot(), k, n], 20_000);
    await until(async () => {
      const have = await inv();
      return Object.entries(items).every(([k, n]) => have[k] === n) ? true : undefined;
    }, 20_000, `the bot holding ${JSON.stringify(items)}`, 300);
    await sleep(1500); // the bot's model has the slots too
  };
  /** A command as the observer (an operator): the server's success count. */
  const obsCommand = async (command: string): Promise<number> => {
    const conn = obs!.conn;
    let got: number | undefined;
    const off = conn.on('command_output', (p) => {
      got ??= Number((p as { success_count?: unknown }).success_count ?? 0);
    });
    try {
      conn.queue('command_request', commandRequestPacket(command));
      return await until(() => got, 10_000, `the output of ${command}`, 50);
    } finally {
      off();
    }
  };
  /** The bot's level on the server: the first level `lm..l` a /testfor finds it at. */
  const serverLevel = async (from: number, to: number): Promise<number | undefined> => {
    for (let l = from; l >= to; l--) if ((await obsCommand(`/testfor @a[name="${bot()}",lm=${l},l=${l}]`)) > 0) return l;
    return undefined;
  };
  const tdir = mkdtempSync(join(tmpdir(), 'bot-e2e-mk2-trades-'));
  /** The villagers in the bot's trade book (its file, BEDROCKBOT_TRADES_DIR under --no-config). */
  const book = (): (TradeWindow & { id: string })[] => {
    const f = readdirSync(tdir).find((n) => n.endsWith('.json'));
    if (!f) return [];
    return (JSON.parse(readFileSync(join(tdir, f), 'utf8')) as { traders: (TradeWindow & { id: string })[] }).traders;
  };
  /**
   * Summon librarians one at a time next to the bot and have the bot read each (`!trades near`), until one sells a
   * Mending book at a level it has reached (the book is drawn at random); the others are removed.
   */
  const findMendingLibrarian = async (): Promise<void> => {
    const conn = obs!.conn;
    const seen = new Set<string>();
    const off = conn.on('add_entity', (p) => {
      const e = p as { entity_type?: string; unique_id?: unknown };
      if (String(e.entity_type ?? '').includes('villager')) seen.add(String(e.unique_id));
    });
    const max = Number(process.env.MK2_TRIES ?? 400);
    const t = Date.now();
    const books: Record<string, number> = {};
    let windows = 0;
    try {
      for (let n = 0; n < max && !offer; n++) {
        const tag = `mk2lib${n}`;
        const before = new Set(seen);
        await obsCommand(`/summon villager ${LIB.x} ${LIB.y} ${LIB.z} 0 0 minecraft:become_librarian ${tag}`);
        const uid = await until(() => [...seen].find((k) => !before.has(k)), 5000, 'the librarian on the observer', 25).catch(() => undefined);
        if (uid !== undefined) {
          await obsCommand(`/effect @e[type=villager_v2,name=${tag}] slowness 3600 255 true`);
          await runJob('!trades near', /^trades: (read [0-9]|no villager)/, 30_000).catch(() => undefined);
          const w = book().find((x) => x.id === uid);
          if (w) {
            windows++;
            for (const o of w.offers) if (o.sell.name === 'enchanted_book') for (const e of o.sell.enchants ?? []) books[`${e.id}@${o.tier}`] = (books[`${e.id}@${o.tier}`] ?? 0) + 1;
            if (n === 0) note(`the first librarian: level ${w.level}, offers ${w.offers.map((x) => `${x.tier}:${x.buyA.count} ${x.buyA.name}${x.buyB ? `+${x.buyB.count} ${x.buyB.name}` : ''}->${x.sell.count} ${x.sell.name}${x.sell.enchants?.length ? `(${x.sell.enchants.map((e) => `${e.id}/${e.lvl}`).join(',')})` : ''}`).join(' | ')}`);
            const o = mendingOffer(w);
            if (o) {
              offer = o;
              libTag = tag;
              note(`a Mending librarian after ${n + 1} summoned (${windows} read) in ${((Date.now() - t) / 1000).toFixed(0)} s: ${o.buyA.count} ${o.buyA.name}${o.buyB ? ` + ${o.buyB.count} ${o.buyB.name}` : ''} at level ${w.level}`);
              break;
            }
          }
        }
        await obsCommand(`/kill @e[type=villager_v2,name=${tag}]`);
      }
    } finally {
      off();
    }
    note(`enchanted books seen (enchantment id@tier): ${JSON.stringify(books)}`);
    expect(offer, `no Mending librarian in ${max} summoned`).toBeDefined();
  };

  beforeAll(async () => {
    obs = await connectObserver(uniqueName('Mk2Obs'), CORE_TARGET, CORE_CONTAINER);
    await coreCmd('time', 'set', 'noon');
    await coreCmd('gamerule', 'dodaylightcycle', 'false');
    await coreCmd('gamerule', 'domobspawning', 'false');
    await truth().tp(obs.name, { x: X - 6.5, y: G, z: Z - 6.5 }, 0, 0);
    await clearArea(truth(), { x: X, y: G, z: Z }, 16, 6);
    await coreCmd('setblock', String(LECTERN.x), String(LECTERN.y), String(LECTERN.z), 'lectern');
    await coreCmd('setblock', String(ANVIL.x), String(ANVIL.y), String(ANVIL.z), 'anvil');
    const keep = process.env.BEDROCKBOT_TRADES_DIR;
    process.env.BEDROCKBOT_TRADES_DIR = tdir;
    try {
      run = startPanelCli(panel, { prefix: 'bot-e2e-mk2-', args: ['--walk', '--owner', obs.name] });
    } finally {
      if (keep === undefined) delete process.env.BEDROCKBOT_TRADES_DIR;
      else process.env.BEDROCKBOT_TRADES_DIR = keep;
    }
    cli = run.cli;
    await waitOnline(truth(), bot());
    await panel.healthy(30_000);
    await until(
      async () => {
        const p = (await panel.state()).self.pos;
        if (p && Math.abs(p.x - X - 0.5) < 2 && Math.abs(p.z - Z - 0.5) < 2) return true;
        await truth().tp(bot(), { x: X + 0.5, y: G, z: Z + 0.5 }, 0, 0);
        return undefined;
      },
      60_000,
      'the bot in the area',
      1000,
    );
    await truth().ok('clear', [bot()], 20_000);
    await findMendingLibrarian();
  }, 1_800_000);

  afterAll(async () => {
    try {
      if (cli) await truth().ok('clear', [bot()], 20_000).catch(() => undefined);
      await coreCmd('xp', '-1000L', cli?.name ?? obs?.name ?? '@p').catch(() => undefined);
      await truth().clearAround({ x: X, y: G, z: Z }, 24).catch(() => undefined);
      await clearArea(truth(), { x: X, y: G, z: Z }, 16, 6).catch(() => undefined);
      const left = await truth().near({ x: X, y: G, z: Z }, 24).catch(() => undefined);
      note(`after the clean-up: ${left ? left.filter((m) => !m.typeId.includes('player')).map((m) => m.typeId).join(', ') || 'no mob or item' : '?'} within 24 blocks of the area`);
    } finally {
      await coreCmd('gamerule', 'dodaylightcycle', 'true').catch(() => undefined);
      await coreCmd('gamerule', 'domobspawning', 'true').catch(() => undefined);
      await quitPanelCli(panel, cli);
      await obs?.close();
      run?.cleanup();
      rmSync(tdir, { recursive: true, force: true });
      const text = `[mending e2e] port ${panel.port}, cell ${A.cell}\n  ${notes.join('\n  ')}\n`;
      console.log(text);
      if (process.env.MK2_OUT) appendFileSync(process.env.MK2_OUT, text);
    }
  }, 120_000);

  it('status, apply with a bought book, refused again, the emeralds missing', async () => {
    expect(libTag).toBeDefined();
    if (process.env.MK2_PROBE === 'lib') return;
    const price = offer!.buyA.name === 'emerald' ? offer!.buyA.count : offer!.buyB!.count;

    // status: the pickaxe without Mending, the book on offer
    await holding({ iron_pickaxe: 1, emerald: price, book: 1 });
    await coreCmd('xp', '-1000L', bot());
    await coreCmd('xp', '30L', bot());
    expect(await serverLevel(30, 30)).toBe(30);
    await sleep(1000);
    const st = (await cmd('!mending status')).join(' | ');
    note(`status: ${st}`);
    expect(st).toMatch(/no Mending on iron pickaxe/);
    expect(st).toMatch(new RegExp(`on offer, cheapest first: ${price} emeralds \\+ 1 book \\(librarian \\(novice\\), \\d+ blocks away, read `));
    expect(st).toMatch(/I am at level 30; the nearest anvil at /);

    // apply: the book bought, the anvil, the pickaxe with Mending
    const a = await runJob('!mending iron_pickaxe', /^mending: /, 180_000);
    note(`apply: ${a.line} (${(a.ms / 1000).toFixed(1)} s from the post to the end line)`);
    expect(a.line).toMatch(new RegExp(`^mending: the iron pickaxe has Mending now, for 2 levels \\(level 30 -> 28\\) and ${price} emeralds \\(the book from a librarian\\); the anvil is (intact|chipped now|damaged now)`));
    const after = await inv();
    note(`the server's inventory after: ${JSON.stringify(after)}`);
    expect(after.iron_pickaxe).toBe(1);
    expect(after.emerald ?? 0).toBe(0);
    expect(after.book ?? 0).toBe(0);
    expect(after.enchanted_book ?? 0).toBe(0);
    expect(await serverLevel(30, 25)).toBe(28);
    const st2 = (await cmd('!mending status')).join(' | ');
    note(`status after: ${st2}`);
    expect(st2).toMatch(/carried and worn: Mending on iron pickaxe/);

    // again: refused, nothing bought
    const again = await runJob('!mending iron_pickaxe', /^mending: /, 30_000);
    note(`again: ${again.line} (${(again.ms / 1000).toFixed(1)} s)`);
    expect(again.line).toBe('mending: my iron pickaxe has Mending already');
    expect((await inv()).iron_pickaxe).toBe(1);

    // missing: a plain pickaxe, one emerald short
    await holding({ iron_pickaxe: 1, emerald: price - 1, book: 1 });
    const miss = await runJob('!mending iron_pickaxe', /^mending: /, 30_000);
    note(`missing: ${miss.line} (${(miss.ms / 1000).toFixed(1)} s)`);
    const m = /^mending: the Mending book costs (\d+) emeralds and a book; I have (\d+) emeralds \((\d+) carried\): (\d+) missing; /.exec(miss.line);
    expect(m, miss.line).not.toBeNull();
    expect(Number(m![2])).toBe(price - 1);
    expect(Number(m![4])).toBe(Number(m![1]) - (price - 1));
    const kept = await inv();
    expect([kept.emerald, kept.book, kept.iron_pickaxe]).toEqual([price - 1, 1, 1]);
  }, 900_000);
});
