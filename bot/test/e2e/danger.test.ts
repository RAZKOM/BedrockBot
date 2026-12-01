// On a core-like server (docs/survival.md "Health and food in words" and "When the bot is in danger"): the bot's
// health and food set low through the truth pack (the Script API's health and hunger components, exact values), then
//   1. `!health` rounds and words them (critical, starving, nothing to eat; never "healthy"), `!status` the same;
//   2. a minute later the bot says the danger line once, and records life.danger (the panel's and Discord's note);
//   3. healed and fed again, a minute later it says once that it is out of danger (life.recovered), and `!health` says
//      healthy and fed.
// Who hears it in the game: with no owner in the game, the public chat (a player who is not an owner hears it); with an
// owner in the game (a second test client, named an owner of the bot), the danger line and the over line come to that
// owner as whispers, and the other player hears neither in the public chat.
// Needs BDS_E2E=1 and a server with the truth pack. Env: CORE_BDS_HOST / CORE_BDS_PORT / CORE_BDS_CONTAINER
// (core-truth.ts), e.g. bds-reg: CORE_BDS_PORT=19192 CORE_BDS_CONTAINER=bds-reg.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events } from '../../src/events/bus.ts';
import type { BotEvent } from '../../src/events/registry.ts';
import { noteFor } from '../../src/health/panel/notes.ts';
import { canEatNow, DANGER_HOLD_MS, dangerOf } from '../../src/tasks/danger.ts';
import { connectPlayer, E2E, prepareServer, startCoreBot, truthLoaded, uniqueName, until, type CoreBot } from './core-truth.ts';

type Player = Awaited<ReturnType<typeof connectPlayer>>;
/** A text packet a player got: its type, who sent it, the text (colour codes taken out). */
interface Got {
  type: string;
  from: string;
  text: string;
}
/** A player_list record (the fields read here). */
interface Rec {
  type?: string;
  username?: string;
}

const STARVING = "I'm starving with nothing to eat";
const OVER = 'out of danger';

describe.skipIf(!E2E)('core: the danger alert and !health in words', () => {
  const measurements: string[] = [];
  const seen: BotEvent[] = [];
  let off: (() => void) | undefined;
  let bot: CoreBot | undefined;
  const ownerName = uniqueName('DgOwner');
  let owner: Player | undefined;
  let other: Player | undefined;
  const got = new Map<string, Got[]>();
  /** The player names in the bot's player list (the server's player_list adds). */
  const listed = new Set<string>();

  function watch(p: Player): void {
    const list: Got[] = [];
    got.set(p.name, list);
    p.conn.on('text', (t) => list.push({ type: String(t.type), from: (t.source_name ?? '').replace(/§./g, ''), text: String(t.message ?? '').replace(/§./g, '') }));
  }
  /** What `p` got from the bot after mark `from` that starts with `head`. */
  const fromBot = (p: Player, from: number, head: string): Got[] => got.get(p.name)!.slice(from).filter((g) => g.from === bot!.name && g.text.startsWith(head));

  beforeAll(async () => {
    await prepareServer();
    off = events.subscribe((e) => {
      if (e.kind === 'life.danger' || e.kind === 'life.recovered') seen.push(e);
    });
    bot = await startCoreBot('CoreDanger', {}, { statusNow: true, owners: [ownerName] });
    // the records as a list (BDS 1.26.60) or under records.records with the type outside (discord-people.ts OnlinePlayers)
    bot.conn.on('player_list', (p: { records?: Rec[] | { records?: Rec[]; type?: string } }) => {
      const recs = p.records;
      const list = Array.isArray(recs) ? recs : (recs?.records ?? []);
      const outer = Array.isArray(recs) ? undefined : recs?.type;
      for (const r of list) if ((r.type ?? outer) === 'add' && r.username) listed.add(r.username.replace(/§./g, ''));
    });
    // a player who is not an owner hears the public chat in both cases
    other = await connectPlayer(uniqueName('DgOther'));
    watch(other);
    await until(() => (listed.has(other!.name) ? true : undefined), 20_000, 'the other player in the bot\'s list', 100);
  }, 180_000);

  afterAll(async () => {
    off?.();
    if (bot) {
      // leave the bot as it came: full health and food (it leaves the server below anyway)
      await truthLoaded(bot.truth, 'sethealth', [bot.name, 20]).catch(() => undefined);
      await truthLoaded(bot.truth, 'setfood', [bot.name, 20, 5]).catch(() => undefined);
      await bot.stop().catch(() => undefined);
    }
    for (const p of [owner, other]) await p?.close().catch(() => undefined);
    console.log(`measurements:\n  ${measurements.join('\n  ')}`);
  }, 60_000);

  /** Bars low (health 0.5, food 0): the danger line after a minute; healed: the over line a minute later. */
  async function episode(label: string): Promise<{ line: string; over: string }> {
    const b = bot!;
    const self = b.built.mobility!.world.self;
    const tSet = Date.now();
    const events0 = seen.length;
    // what the bot read, each change (the watch decides on these): health, food, food it may eat
    const reads: string[] = [];
    let last = '';
    const sampler = setInterval(() => {
      const w = b.built.mobility!.world;
      const r = `h ${self.health} f ${self.food} eat ${String(canEatNow(w.inventory.slots, self.health, self.food))} ${b.conn.state}`;
      if (r !== last) reads.push(`${Date.now() - tSet} ms: ${(last = r)}`);
    }, 100);
    try {
      return await lowThenHealed(label, tSet, events0);
    } finally {
      clearInterval(sampler);
      measurements.push(`${label}: the bot's readings: ${reads.slice(0, 40).join(' | ')}`);
    }
  }

  async function lowThenHealed(label: string, tSet: number, events0: number): Promise<{ line: string; over: string }> {
    const b = bot!;
    const self = b.built.mobility!.world.self;
    const h = await truthLoaded<{ health: number }>(b.truth, 'sethealth', [b.name, 0.5]);
    const f = await truthLoaded<Record<string, unknown>>(b.truth, 'setfood', [b.name, 0, 0, 0]);
    measurements.push(`${label}: set ${JSON.stringify(h)} ${JSON.stringify(f)}`);
    await until(() => (self.health < 1 && self.food === 0 ? true : undefined), 10_000, 'the bars on the bot');
    measurements.push(`${label}: the bot read health ${self.health}, food ${self.food} after ${Date.now() - tSet} ms`);
    const from = b.said.length;
    const line = await until(() => b.said.slice(from).find((s) => s.startsWith(STARVING)), DANGER_HOLD_MS + 30_000, 'the danger line', 100);
    const tLine = Date.now() - tSet;
    measurements.push(`${label}: danger line ${tLine} ms after the set: ${line}`);
    expect(line).toMatch(/^I'm starving with nothing to eat and my health is low \(0\.5 of 20\)(, .*)?: bring me food, or !(home go sends me home|come brings me to you)$/);
    expect(tLine).toBeGreaterThanOrEqual(DANGER_HOLD_MS);
    const danger = seen.slice(events0).filter((e) => e.kind === 'life.danger');
    expect(danger).toHaveLength(1);
    expect(danger[0]!.sev).toBe('alert');
    const note = noteFor(danger[0]!)!;
    measurements.push(`${label}: note: ${note.title} | ${note.body}`);
    expect(note).toMatchObject({ title: 'the bot is starving and its health is low', urgent: true });

    const tHeal = Date.now();
    await truthLoaded(b.truth, 'sethealth', [b.name, 20]);
    await truthLoaded(b.truth, 'setfood', [b.name, 20, 5]);
    const from2 = b.said.length;
    const over = await until(() => b.said.slice(from2).find((s) => s.startsWith(OVER)), DANGER_HOLD_MS + 30_000, 'the over line', 100);
    measurements.push(`${label}: over line ${Date.now() - tHeal} ms after the heal: ${over}`);
    expect(over).toMatch(/^out of danger after \d+ min: health 20 of 20 \(healthy\), food 20 of 20 \(fed\)$/);
    expect(seen.slice(events0).map((e) => e.kind)).toEqual(['life.danger', 'life.recovered']);
    expect(b.said.slice(from).filter((s) => s.startsWith(STARVING) || s.startsWith('still in danger'))).toHaveLength(1);
    return { line, over };
  }

  it('no owner in the game: !health and !status say it, the line in the public chat once after a minute, the end once healed', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory.slots.slice(0, 36).filter((s) => s && s.count > 0).map((s) => `${s!.name} x${s!.count}`);
    measurements.push(`inventory at the start: ${inv.length ? inv.join(', ') : 'empty'}`);
    await truthLoaded(b.truth, 'sethealth', [b.name, 0.5]);
    await truthLoaded(b.truth, 'setfood', [b.name, 0, 0, 0]);
    const self = b.built.mobility!.world.self;
    await until(() => (self.health < 1 && self.food === 0 ? true : undefined), 10_000, 'the bars on the bot');
    let n = b.said.length;
    await b.command('!health');
    const health = await b.reply((s) => s.startsWith('health '), n);
    measurements.push(`!health: ${health}`);
    expect(health).toMatch(/^health 0\.5 of 20 \(critical\), food 0 of 20 \(starving, nothing to eat\); deaths \d+/);
    expect(health).not.toMatch(/healthy/);
    n = b.said.length;
    await b.command('!status');
    const status = await b.reply((s) => s.includes('!status all: details'), n);
    measurements.push(`!status: ${status}`);
    expect(status).toContain('health 0.5 of 20 (critical), food 0 of 20 (starving)');
    // back to full before the episode, so its minute starts at its own set
    await truthLoaded(b.truth, 'sethealth', [b.name, 20]);
    await truthLoaded(b.truth, 'setfood', [b.name, 20, 5]);
    await until(() => (self.health === 20 && self.food === 20 ? true : undefined), 10_000, 'the bars full');
    // the watch reads the bars once a second: a dip it never saw full is the same minute (seen: the line 59.4 s after)
    await new Promise((r) => setTimeout(r, 3_000));
    expect(dangerOf(b.task)?.current()).toBeUndefined();

    const mark = got.get(other!.name)!.length;
    const { line, over } = await episode('no owner');
    // the other player (no owner) heard both in the public chat, not as whispers
    const heard = await until(() => {
      const a = fromBot(other!, mark, STARVING);
      const o = fromBot(other!, mark, OVER);
      return a.length && o.length ? [...a, ...o] : undefined;
    }, 10_000, 'the lines in the public chat', 100);
    measurements.push(`no owner: the other player heard ${heard.map((g) => `[${g.type}] ${g.text.slice(0, 40)}`).join(' | ')}`);
    expect(heard.map((g) => g.text)).toEqual([line, over]);
    expect(heard.every((g) => g.type !== 'whisper')).toBe(true);
    n = b.said.length;
    await b.command('!health');
    const after = await b.reply((s) => s.startsWith('health '), n);
    measurements.push(`!health after: ${after}`);
    expect(after).toMatch(/^health 20 of 20 \(healthy\), food 20 of 20 \(fed\); deaths \d+/);
  }, 300_000);

  it('an owner in the game: the danger line and the over line come to the owner as whispers, nothing in the public chat', async () => {
    expect(dangerOf(bot!.task)?.current()).toBeUndefined(); // the first case's danger is over
    owner = await connectPlayer(ownerName);
    watch(owner);
    await until(() => (listed.has(ownerName) ? true : undefined), 20_000, "the owner in the bot's list", 100);
    const markOwner = got.get(owner.name)!.length;
    const markOther = got.get(other!.name)!.length;
    const { line, over } = await episode('owner');
    const told = await until(() => {
      const a = fromBot(owner!, markOwner, STARVING);
      const o = fromBot(owner!, markOwner, OVER);
      return a.length && o.length ? [...a, ...o] : undefined;
    }, 10_000, 'the whispers to the owner', 100);
    measurements.push(`owner: the owner got ${told.map((g) => `[${g.type}] ${g.text.slice(0, 40)}`).join(' | ')}`);
    expect(told.map((g) => [g.type, g.text])).toEqual([
      ['whisper', line],
      ['whisper', over],
    ]);
    // the public chat did not carry them: the other player got neither, the owner no chat copy
    const leaked = [...fromBot(other!, markOther, STARVING), ...fromBot(other!, markOther, OVER)];
    measurements.push(`owner: the other player got ${leaked.length} of the lines`);
    expect(leaked).toEqual([]);
    expect(fromBot(owner, markOwner, STARVING).filter((g) => g.type !== 'whisper')).toEqual([]);
  }, 300_000);
});
