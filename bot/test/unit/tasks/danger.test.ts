// The danger alert (tasks/danger.ts, docs/survival.md "When the bot is in danger"): one line when the bot has been
// starving with nothing to eat or at critical health for a minute, the same again every 30 min while it lasts, one
// line when it is over; nothing for a bot that is fine, nothing new after a death, a whole minute again after it was
// not spawned. Where it says it is, who hears it in the game (a whisper to each owner in the game), the notes it makes
// (the panel, Discord) and the panel's alert slot.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat, parseOwners } from '../../../src/chat/chat.ts';
import { inScope, newScope } from '../../../src/chat/scope.ts';
import { silentLogger } from '../../../src/log.ts';
import { connectAndSpawn, setup } from '../connection-fakes.ts';
import { EventBus } from '../../../src/events/bus.ts';
import type { BotEvent } from '../../../src/events/registry.ts';
import { noteFor } from '../../../src/health/panel/notes.ts';
import { payloadFor } from '../../../src/health/notify/discord.ts';
import { renderPanelPage } from '../../../src/health/panel/page.ts';
import { AT_HOME, canEatNow, DANGER_HOLD_MS, DANGER_REPEAT_MS, dangerLine, dangerWhere, DangerWatch, minutesText, tellOwners, type DangerReading } from '../../../src/tasks/danger.ts';
import { vitalsOf } from '../../../src/chat/vitals.ts';
import { runPage } from '../health/panel-dom.ts';
import { fullState } from '../health/panel-fixtures.ts';

const S = 1000;
const MIN = 60 * S;

/** A watch over a settable reading; what it said and emitted. */
function rig(start: DangerReading | undefined, o: { where?: string; home?: boolean } = {}) {
  const h = { r: start, said: [] as string[], ev: [] as BotEvent[], t: 1_000_000 };
  const bus = new EventBus();
  bus.strict = true;
  bus.subscribe((e) => h.ev.push(e));
  const w = new DangerWatch({
    read: () => h.r,
    where: () => o.where,
    hasHome: () => o.home ?? true,
    say: (m) => h.said.push(m),
    prefix: '!',
    bus,
    now: () => h.t,
  });
  /** Advance by `ms`, a tick a second (as the timer does). */
  const run = (ms: number): void => {
    for (let i = 0; i < ms / S; i++) {
      h.t += S;
      w.tick(h.t);
    }
  };
  w.tick(h.t); // the first reading, at t0 (a change is seen at the next tick: a start or an end a minute after that)
  return { h, w, run };
}

const FINE: DangerReading = { health: 20, food: 20, dead: false, canEat: true };
const STARVING: DangerReading = { health: 0.558391, food: 0, dead: false, canEat: false };

describe('the danger alert', () => {
  it('nothing for a bot that is fine, hurt but not critical, or hungry with food to eat', () => {
    for (const r of [FINE, { health: 8, food: 3, dead: false, canEat: true }, { health: 14, food: 0, dead: false, canEat: true }, { health: 7, food: 0, dead: false, canEat: undefined }]) {
      const { h, w, run } = rig(r);
      run(2 * DANGER_REPEAT_MS);
      expect(h.said, JSON.stringify(r)).toEqual([]);
      expect(h.ev).toEqual([]);
      expect(w.current()).toBeUndefined();
    }
  });

  it('starving with nothing to eat: one line after a minute, again every 30 min while it lasts, one when it is over', () => {
    const { h, w, run } = rig(STARVING, { where: '300 blocks from home' });
    run(DANGER_HOLD_MS - S);
    expect(h.said).toEqual([]);
    run(S);
    expect(h.said).toEqual(["I'm starving with nothing to eat and my health is low (0.6 of 20), 300 blocks from home: bring me food, or !home go sends me home"]);
    expect(h.ev.map((e) => [e.kind, e.sev])).toEqual([['life.danger', 'alert']]);
    expect(h.ev[0]!.data).toMatchObject({ why: 'both', health: 0.6, food: 0, sinceS: 60, again: false });
    expect(w.current()).toMatchObject({ why: 'both', since: 1_000_000 });
    // once: nothing more for the next 30 min
    run(DANGER_REPEAT_MS - S);
    expect(h.said).toHaveLength(1);
    run(S);
    expect(h.said).toHaveLength(2);
    expect(h.said[1]).toBe("still in danger after 31 min: I'm starving with nothing to eat and my health is low (0.6 of 20), 300 blocks from home: bring me food, or !home go sends me home");
    expect(h.ev[1]!.data).toMatchObject({ again: true, sinceS: 31 * 60 });
    run(DANGER_REPEAT_MS);
    expect(h.said).toHaveLength(3);
    // it ate: over once the bars have been clear for a minute
    h.r = { health: 12, food: 18, dead: false, canEat: true };
    run(DANGER_HOLD_MS);
    expect(h.said).toHaveLength(3);
    run(S);
    expect(h.said[3]).toBe('out of danger after 1 h 2 min: health 12 of 20 (hurt), food 18 of 20 (fed)');
    expect(h.ev.at(-1)).toMatchObject({ kind: 'life.recovered', sev: 'notable', data: { health: 12, food: 18, afterS: 62 * 60 + 1 } });
    expect(w.current()).toBeUndefined();
    run(2 * DANGER_REPEAT_MS);
    expect(h.said).toHaveLength(4);
    expect(w.stats).toEqual({ episodes: 1, said: 3, over: 1 });
  });

  it('health low first and starving a moment later (two updates from the server): the line names both', () => {
    // seen on BDS: health set, then food 300 ms later; the minute of the health ends a tick before the food's
    const { h, run } = rig({ health: 0.5, food: 20, dead: false, canEat: false });
    run(S);
    h.r = STARVING;
    run(DANGER_HOLD_MS - 2 * S);
    expect(h.said).toEqual([]);
    run(S); // the health's minute is up, the food's is 2 s short
    expect(h.said).toEqual(["I'm starving with nothing to eat and my health is low (0.6 of 20): bring me food, or !home go sends me home"]);
    expect(h.ev[0]!.data).toMatchObject({ why: 'both', sinceS: 60 });
  });

  it('critical health with food carried: "come and help"; without a home "!come brings me to you"', () => {
    const { h, run } = rig({ health: 3.04, food: 15, dead: false, canEat: true }, { home: false });
    run(DANGER_HOLD_MS);
    expect(h.said).toEqual(['my health has stayed low: health 3 of 20 (critical), food 15 of 20 (fed): come and help, or !come brings me to you']);
    expect(h.ev[0]!.data).toMatchObject({ why: 'health' });
  });

  it('a short dip is no danger: the minute starts again after a break, and a break of under a minute does not end one', () => {
    const { h, run } = rig(STARVING);
    run(DANGER_HOLD_MS - 5 * S);
    h.r = FINE;
    run(S);
    h.r = STARVING;
    run(DANGER_HOLD_MS);
    expect(h.said).toEqual([]);
    run(S);
    expect(h.said).toHaveLength(1);
    h.r = FINE;
    run(DANGER_HOLD_MS - S);
    h.r = STARVING;
    run(10 * S);
    h.r = FINE;
    run(DANGER_HOLD_MS);
    expect(h.said).toHaveLength(1); // still the same episode: no "over", no second start
    run(S);
    expect(h.said[1]).toMatch(/^out of danger after 3 min: /);
  });

  it('a death ends it without a line (the death has its own note); not spawned, a start needs a whole minute seen again', () => {
    const { h, w, run } = rig(STARVING);
    run(DANGER_HOLD_MS);
    expect(h.said).toHaveLength(1);
    h.r = { health: 0, food: 0, dead: true, canEat: false };
    run(S);
    expect(w.current()).toBeUndefined();
    h.r = FINE;
    run(2 * DANGER_HOLD_MS);
    expect(h.said).toHaveLength(1);
    // not spawned: nothing is known, so the minute starts again once it is back
    const b = rig(STARVING);
    b.run(30 * S);
    b.h.r = undefined;
    b.run(10 * MIN);
    b.h.r = STARVING;
    b.run(DANGER_HOLD_MS);
    expect(b.h.said).toEqual([]);
    b.run(S);
    expect(b.h.said).toHaveLength(1);
  });

  it('nothing to eat is the eater\'s own rule: rotten flesh counts at food 0, a golden apple only under health 6', () => {
    const stack = (name: string) => ({ name, count: 1 }) as never;
    expect(canEatNow(undefined, 10, 0)).toBeUndefined();
    expect(canEatNow([], 10, 0)).toBe(false);
    expect(canEatNow([stack('rotten_flesh')], 10, 0)).toBe(true);
    expect(canEatNow([stack('golden_apple')], 10, 0)).toBe(false);
    expect(canEatNow([stack('golden_apple')], 4, 0)).toBe(true);
    expect(canEatNow([null, stack('bread')], 20, 0)).toBe(true);
  });

  it('the lines fit the chat and say what the owner can do, never what the bot will do by itself', () => {
    expect(minutesText(30 * MIN)).toBe('30 min');
    expect(minutesText(90 * MIN)).toBe('1 h 30 min');
    expect(minutesText(120 * MIN)).toBe('2 h');
    const v = vitalsOf({ health: 0.6, food: 0, canEat: false });
    const long = dangerLine('both', v, { where: 'near a_very_long_waypoint_name_of_forty_chars (12345 blocks)', hasHome: true, forMs: 600 * MIN });
    expect(Buffer.byteLength(long)).toBeLessThan(240);
    for (const why of ['both', 'starving', 'health'] as const) expect(dangerLine(why, v, {})).toMatch(/: (bring me food|come and help), or !(home go sends me home|come brings me to you)$/);
  });
});

describe('the notes and the panel', () => {
  const ev = (kind: 'life.danger' | 'life.recovered', data: Record<string, unknown>): BotEvent => ({ id: 1, ts: 1, kind, sev: kind === 'life.danger' ? 'alert' : 'notable', data }) as BotEvent;

  it('life.danger is an urgent note (never behind the window), life.recovered a note too; on Discord red, then blurple', () => {
    const text = "I'm starving with nothing to eat (health 14 of 20), at 10 64 -3: bring me food, or !home go sends me home";
    const n = noteFor(ev('life.danger', { why: 'starving', health: 14, food: 0, sinceS: 60, again: false, text }))!;
    expect(n).toMatchObject({ key: 'life.danger', urgent: true, title: 'the bot is starving', line: text });
    expect(n.body).toBe(`${text}. The panel's Activity shows what led to it.`);
    expect(noteFor(ev('life.danger', { why: 'health', health: 3, food: 15, sinceS: 1860, again: true, text }))!.title).toBe("the bot's health stays low (for 31 min)");
    expect(noteFor(ev('life.danger', { why: 'both', health: 0.6, food: 0, sinceS: 60, again: false, text }))!.title).toBe('the bot is starving and its health is low');
    const over = noteFor(ev('life.recovered', { health: 12, food: 18, afterS: 120, text: 'out of danger after 2 min: health 12 of 20 (hurt), food 18 of 20 (fed)' }))!;
    expect(over).toMatchObject({ key: 'life.recovered', urgent: false, title: 'the bot is out of danger' });
    const note = (d: typeof n) => ({ title: d.title, body: d.body, ts: 1, ask: null, kind: d.kind, n: 1, line: d.line });
    expect(payloadFor(note(n)).embeds?.[0]?.color).toBe(0xd9534f);
    expect(payloadFor(note(over)).embeds?.[0]?.color).toBe(0x5865f2);
  });

  it("the panel's state carries the episode; the alert slot shows it first, with Send it home (through the preview)", () => {
    expect(fullState().danger).toBeNull();
    const text = "I'm starving with nothing to eat and my health is low (0.6 of 20), 300 blocks from home: bring me food, or !home go sends me home";
    const s = fullState({ danger: () => ({ why: 'both', text, since: Date.now() - 2 * MIN }), brake: () => ({ trigger: 'deaths', why: '3 deaths', since: Date.now() }) });
    expect(s.danger).toMatchObject({ why: 'both', text });
    const h = runPage(renderPanelPage(s), { stream: true });
    expect(h.els.get('alert')!.hidden).toBe(false);
    expect(h.els.get('alert')!.className).toBe('alert crit');
    expect(h.els.get('al-lab')!.textContent).toBe('Starving');
    expect(h.els.get('al-text')!.textContent).toBe(`I${text.slice(1)}.`);
    const acts = h.els.get('al-acts')!.children;
    expect(acts.map((b) => b.textContent)).toEqual(['Send it home', 'See what happened']);
    acts[0]!.fire('click');
    expect(h.els.get('pv-cmd')!.textContent).toBe('!home go');
  });
});

describe('where it is and who hears it', () => {
  it('"at home" only within the home radius, else how far from home; without a home or in another dimension the status words', () => {
    const home = { x: 100, y: 64, z: 100 };
    expect(dangerWhere({ pos: { x: 110.5, y: 64, z: 100.5 }, home, radius: 16 })).toBe(AT_HOME);
    expect(dangerWhere({ pos: { x: 100.5, y: 30, z: 116.5 }, home, radius: 16 })).toBe(AT_HOME); // under it, within the radius
    expect(dangerWhere({ pos: { x: 100.5, y: 64, z: 117.5 }, home, radius: 16 })).toBe('17 blocks from home');
    expect(dangerWhere({ pos: { x: 400.5, y: 70, z: 100.5 }, home, radius: 16 })).toBe('300 blocks from home');
    expect(dangerWhere({ pos: { x: 400.5, y: 70, z: 100.5 }, home, radius: 48 })).toBe('300 blocks from home');
    expect(dangerWhere({ pos: { x: 10, y: 70, z: 10 }, dimension: 1, home, radius: 16, fallback: 'at 10 70 10 in nether' })).toBe('at 10 70 10 in nether');
    expect(dangerWhere({ pos: { x: 10, y: 70, z: 10 }, radius: 16, fallback: 'near woods (12 blocks)' })).toBe('near woods (12 blocks)');
    expect(dangerWhere({ home, radius: 16 })).toBeUndefined();
  });

  it('at home the line asks for help there, not for !home go', () => {
    const v = vitalsOf({ health: 3, food: 15, canEat: true });
    expect(dangerLine('health', v, { where: AT_HOME, hasHome: true })).toBe('my health has stayed low: health 3 of 20 (critical), food 15 of 20 (fed), at home: come and help, or !come brings me to you');
    expect(dangerLine('health', v, { where: '300 blocks from home', hasHome: true })).toMatch(/, 300 blocks from home: come and help, or !home go sends me home$/);
  });

  describe('the game line: a whisper to each owner in the game, the public chat only with none', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function spawned() {
      const { conn, clients } = setup({ username: 'Bot' });
      const chat = new Chat(conn, { owners: parseOwners(['Steve', 'Alex']), log: silentLogger });
      chat.start();
      const client = await connectAndSpawn(conn, clients);
      const tells = (): string[] => client.sentOf('command_request').map((p) => String(p.command));
      const texts = (): string[] => client.sentOf('text').map((p) => String(p.message));
      return { chat, tells, texts };
    }
    const LINE = "I'm starving with nothing to eat (health 14 of 20), 300 blocks from home: bring me food, or !home go sends me home";

    it('each owner in the game gets it as a whisper; a guest and the bot get nothing; nothing in the public chat', async () => {
      const { chat, tells, texts } = await spawned();
      expect(tellOwners(chat, ['Bot', 'steve', 'Guest1', 'Alex'], LINE)).toEqual(['steve', 'Alex']);
      await vi.advanceTimersByTimeAsync(100); // the packets go out on the next tick
      expect(tells()).toEqual([`/tell "steve" ${LINE}`, `/tell "Alex" ${LINE}`]);
      expect(texts()).toEqual([]);
    });

    it('no owner in the game: the public chat', async () => {
      const { chat, tells, texts } = await spawned();
      expect(tellOwners(chat, ['Bot', 'Guest1'], LINE)).toEqual([]);
      await vi.advanceTimersByTimeAsync(100);
      expect(tells()).toEqual([]);
      expect(texts()).toEqual([LINE]);
    });

    it('past the rate limit both whispers wait for a slot (the same line for two owners is two lines), then go out', async () => {
      const { chat, tells, texts } = await spawned();
      for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, 'quiet'); // replies fill the window
      tellOwners(chat, ['Steve', 'Alex'], LINE);
      tellOwners(chat, ['Steve', 'Alex'], LINE); // said again before a slot: still one each
      await vi.advanceTimersByTimeAsync(100);
      expect(tells()).toEqual([]);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(tells()).toEqual([`/tell "Steve" ${LINE}`, `/tell "Alex" ${LINE}`]);
      expect(texts().filter((t) => t === LINE)).toEqual([]);
    });

    it('the danger line and "out of danger" are alerts: they go before replies said earlier and through a job\'s steps (decision 0164)', async () => {
      const { chat, tells, texts } = await spawned();
      for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, 'quiet'); // the window full of replies
      chat.say('a reply said before the danger', 'quiet');
      const job = newScope('queue', '!busy');
      for (let i = 0; i < 6; i++) inScope(job, () => chat.say(`busy: step ${i}`)); // progress
      tellOwners(chat, ['Steve'], LINE);
      tellOwners(chat, [], 'out of danger after 2 minutes: health 20 of 20, food 18 of 20');
      await vi.advanceTimersByTimeAsync(11_000);
      expect(tells()).toEqual([`/tell "Steve" ${LINE}`]);
      const after = texts().slice(8);
      expect(after.indexOf('out of danger after 2 minutes: health 20 of 20, food 18 of 20')).toBeLessThan(after.indexOf('a reply said before the danger'));
      expect(after.findIndex((t) => t.startsWith('busy: step'))).toBeGreaterThan(after.indexOf('a reply said before the danger'));
    });
  });
});
