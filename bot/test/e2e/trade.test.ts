// On a core-style server (docs/trading.md, decision 0162): villager trading on a real bot process with the panel on, in
// a flat area of its own. A farmer is summoned next to a composter (`minecraft:become_farmer`: an adult farmer every
// time), slowed so it stays, 8 blocks from the bot.
//   memory     `!trades` before any reading: nothing known, and what to do
//   read       `!trades near`: the bot walks up to the farmer, reads its window and lists its offers with their age
//   buy        `!trade bread 6` with 3 emeralds: done; the inventory as the server holds it
//   sell       `!trade sell <crop> <2 trades>` with the crop given: done; the emeralds
//   partly     `!trade bread 12` with 1 emerald (no home, so no chest to fetch from): 6 of 12, out of emeralds
//   never hit  no hurt event on the farmer in the whole run (the server's hurt log); `!kill villager` refused
// At the end the farmer, the composter and the drops are gone, the area flat again, the bot's inventory cleared and the
// two gamerules set (dodaylightcycle, domobspawning) back to true.
// Env: V1_PANEL_PORT (default a random port in 10670..10679), V1_CELL=0..63 (the area, default random), V1_OUT=<file>
// (the measured lines appended), core-truth.ts (CORE_BDS_HOST / CORE_BDS_PORT / CORE_BDS_CONTAINER: bds-world on
// 19142). Needs BDS_E2E=1.
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { itemsText } from '../../src/skills/home/bring.ts';
import { clearArea, coreCmd, CORE_CONTAINER, CORE_TARGET, E2E, FEET_Y, sleep, uniqueName, until, waitOnline, type CoreCli } from './core-truth.ts';
import { connectObserver, panelClient, panelPort, quitPanelCli, startPanelCli, type Observer, type PanelCli } from './panel-e2e.ts';
import type { MobInfo } from './pve-truth.ts';

const panel = panelClient(panelPort(process.env.V1_PANEL_PORT, 10670));

/** A cell of its own: a 256-block grid at x, z = 24 576. */
function area(): { x: number; z: number; cell: number } {
  const cell = process.env.V1_CELL ? Number(process.env.V1_CELL) : randomInt(64);
  return { cell, x: 24576 + 256 * (cell % 8) + 128, z: 24576 + 256 * Math.floor(cell / 8) + 128 };
}

interface BookOffer {
  netId: number;
  buyA: { name: string; count: number };
  buyB?: { name: string; count: number };
  sell: { name: string; count: number };
  uses: number;
  maxUses: number;
  tier: number;
}

describe.skipIf(!E2E)('villager trading: !trades, !trade (decision 0162)', () => {
  const A = area();
  const X = A.x;
  const Z = A.z;
  const G = FEET_Y;
  const notes: string[] = [];
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;
  let obs: Observer | undefined;
  let farmer: MobInfo | undefined;
  let t0 = 0;
  const VILLAGER = { x: X + 8.5, y: G, z: Z + 0.5 };
  const note = (line: string): void => {
    notes.push(line);
    console.log(`[v1] ${line}`);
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
  const runJob = async (text: string, end: RegExp, ms = 120_000): Promise<{ line: string; ms: number; replies: string[] }> => {
    const before = await listed();
    const t = Date.now();
    const replies = await cmd(text);
    const line = await said(end, before, ms).catch(async (e: unknown) => {
      const lines = (await panel.state()).chat.filter((c) => !before.has(key(c))).map((c) => c.text);
      throw new Error(`${String(e)}; ${text} answered ${JSON.stringify(replies)}, then said ${JSON.stringify(lines)}; log: ${cli!.output().split('\n').filter((l) => /trade|\[process\]/.test(l)).slice(-15).join(' / ')}`);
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
  /** The trade book's own directory (the e2e CLI runs with --no-config: BEDROCKBOT_TRADES_DIR keeps it in a file). */
  const tdir = mkdtempSync(join(tmpdir(), 'bot-e2e-v1-trades-'));
  /** The farmer's offers as the bot keeps them (the trade book's file). */
  const book = (): { profession: string; level: number; offers: BookOffer[] }[] => {
    const f = readdirSync(tdir).find((n) => n.endsWith('.json'));
    expect(f, `a trade book in ${tdir}`).toBeDefined();
    return (JSON.parse(readFileSync(join(tdir, f!), 'utf8')) as { traders: { profession: string; level: number; offers: BookOffer[] }[] }).traders;
  };

  beforeAll(async () => {
    obs = await connectObserver(uniqueName('V1Obs'), CORE_TARGET, CORE_CONTAINER);
    await coreCmd('time', 'set', 'noon');
    await coreCmd('gamerule', 'dodaylightcycle', 'false');
    await coreCmd('gamerule', 'domobspawning', 'false');
    await truth().tp(obs.name, { x: X - 6.5, y: G, z: Z - 6.5 }, 0, 0);
    await clearArea(truth(), { x: X, y: G, z: Z }, 16, 6);
    const keep = process.env.BEDROCKBOT_TRADES_DIR;
    process.env.BEDROCKBOT_TRADES_DIR = tdir;
    try {
      run = startPanelCli(panel, { prefix: 'bot-e2e-v1-', args: ['--walk', '--owner', obs.name] });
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
    t0 = await truth().now();
    // the farmer: next to its workstation, slowed so it stays where it was read
    await coreCmd('setblock', String(X + 9), String(G), String(Z + 1), 'composter');
    await coreCmd('summon', 'villager', String(VILLAGER.x), String(G), String(VILLAGER.z), '0', '0', 'minecraft:become_farmer', 'v1farmer');
    farmer = await until(async () => (await truth().near(VILLAGER, 3)).find((m) => m.typeId.includes('villager')), 20_000, 'the farmer', 500);
    await truth().effect(farmer.entityId, 'slowness', 3600, 255);
    note(`area cell ${A.cell}; the farmer ${farmer.entityId} at ${VILLAGER.x} ${G} ${VILLAGER.z}`);
  }, 180_000);

  afterAll(async () => {
    try {
      if (cli) {
        const hurt = await truth().hurtlog(t0).catch(() => undefined);
        note(`hurt events on villagers in the run: ${hurt ? hurt.events.filter((e) => e.victimType.includes('villager')).length : '?'}`);
        await truth().ok('clear', [bot()], 20_000).catch(() => undefined);
      }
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
      const text = `[trade e2e] port ${panel.port}\n  ${notes.join('\n  ')}\n`;
      console.log(text);
      if (process.env.V1_OUT) appendFileSync(process.env.V1_OUT, text);
    }
  }, 120_000);

  it('memory, read, buy, sell, partly done, and the farmer never hit', async () => {
    // memory: nothing yet
    expect(await cmd('!trades')).toEqual(["trades: I know no villager's trades yet: !trades near reads the villagers near me"]);

    // read: walks up to the farmer, reads its window; a read moves nothing, so no whole-inventory request on the close
    const out0 = cli!.output().length;
    const read = await runJob('!trades near', /^trades: (read [0-9]|no villager)/);
    const resyncs = cli!.output().slice(out0).split('\n').filter((l) => l.includes('the trades made'));
    note(`read: ${resyncs.length} whole-inventory requests for the trades made`);
    expect(resyncs).toEqual([]);
    expect(read.replies[0]).toBe('trades: reading the villagers within 24 blocks of me (I walk up to each)');
    expect(read.line).toBe('trades: read 1 of 1 villagers near me: !trades lists what they trade');
    const me = (await panel.state()).self.pos!;
    note(`read: ${read.ms} ms from the post to the end line; the bot stopped ${Math.hypot(me.x - VILLAGER.x, me.z - VILLAGER.z).toFixed(1)} blocks from the farmer`);
    const [rec] = book();
    expect(rec).toMatchObject({ profession: 'farmer', level: 0 });
    const list = await cmd('!trades');
    expect(list[0]).toBe('trades: 1 villager I know, nearest first:');
    expect(list[1]).toMatch(/^farmer \(novice\), \d+ blocks? away, read just now: /);
    note(`!trades: ${list.slice(1).join(' | ')}`);
    const open = rec!.offers.filter((o) => o.tier <= rec!.level);
    const bread = open.find((o) => o.sell.name === 'bread' && o.buyA.name === 'emerald')!;
    const crop = open.find((o) => o.sell.name === 'emerald' && !o.buyB)!;
    expect(bread, JSON.stringify(open)).toBeDefined();
    expect(crop, JSON.stringify(open)).toBeDefined();

    // buy
    await holding({ emerald: 3 });
    const buy = await runJob(`!trade bread ${bread.sell.count}`, /^trade: (bought|could|no |the )/);
    expect(buy.replies[0]).toMatch(new RegExp(`^trade: buying ${bread.sell.count} bread for ${bread.buyA.count} emeralds? from a farmer \\(novice\\) \\d+ blocks? away$`));
    expect(buy.line).toMatch(new RegExp(`^trade: bought ${bread.sell.count} bread for ${bread.buyA.count} emeralds? from a farmer \\(novice\\) in \\d+\\.\\d s$`));
    expect(await inv()).toEqual({ emerald: 3 - bread.buyA.count, bread: bread.sell.count });
    note(`buy: ${buy.line} (post to end line ${buy.ms} ms)`);

    // sell: two trades of the crop
    const n = crop.buyA.count * 2;
    await holding({ [crop.buyA.name]: n });
    const sell = await runJob(`!trade sell ${crop.buyA.name} ${n}`, /^trade: (sold|could|no |the )/);
    expect(sell.line).toMatch(new RegExp(`^trade: sold ${itemsText(n, crop.buyA.name)} for 2 emeralds to a farmer \\(novice\\) in \\d+\\.\\d s$`));
    expect(await inv()).toEqual({ emerald: 2 });
    note(`sell: ${sell.line} (post to end line ${sell.ms} ms)`);

    // partly done: emeralds for one trade of two
    await holding({ emerald: bread.buyA.count });
    const part = await runJob(`!trade bread ${bread.sell.count * 2}`, /^trade: (bought|could|no |the )/);
    expect(part.line).toBe(`trade: bought ${bread.sell.count} of ${bread.sell.count * 2} bread for ${bread.buyA.count} emerald${bread.buyA.count === 1 ? '' : 's'}: out of emerald (none left carried, in my boxes or in the chests I know): bring emerald, or get some with !trade sell <item>`);
    expect(await inv()).toEqual({ bread: bread.sell.count });
    note(`partly done: ${part.line}`);
    const status = await cmd('!trade status');
    expect(status[0]).toMatch(/^trade: idle \(last: trade: bought /);

    // never hit: the server's hurt log has no villager in the run; !kill refuses one
    expect(await cmd('!kill villager')).toEqual(['refused: I never attack villagers, wandering traders or iron golems']);
    const hurt = await truth().hurtlog(t0);
    expect(hurt.events.filter((e) => e.victimType.includes('villager'))).toEqual([]);
    const still = await truth().entity(farmer!.entityId);
    expect(still.valid).not.toBe(false);
    note(`the farmer's health at the end: ${still.health}; uses in the book: ${JSON.stringify(book()[0]!.offers.filter((o) => o.uses > 0).map((o) => [o.sell.name, o.uses]))}`);
  }, 600_000);
});
