// docs/chat-style.md "The reply queue": replies past the chat's rate limit wait for a slot instead of being
// dropped, oldest first, bounded; the waiting lines of one command go out merged while the bytes allow; an overflow is
// told once. The limit on the wire (maxReplies per replyWindowMs) is unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat, KEPT_MS, MERGE_SEP, parseOwners, PROGRESS_RESERVE, REPLY_QUEUE_MAX, REPLY_QUEUE_MS } from '../../../src/chat/chat.ts';
import { newScope, inScope } from '../../../src/chat/scope.ts';
import { MAX_WIRE, wireSize } from '../../../src/chat/style.ts';
import { parseText } from '../../../src/chat/text.ts';
import type { TextPacket } from '../../../src/connection/types.ts';
import { ChatTap } from '../../../src/health/panel/index.ts';
import { silentLogger, type Logger } from '../../../src/log.ts';
import { connectAndSpawn, setup, type FakeClient } from '../connection-fakes.ts';

/** These cases are about replies (a quiet line is one: docs/chat-style.md "Which line goes first"); progress lines have their own below. */
const R = 'quiet' as const;

const consoleSay = (msg: string): TextPacket => ({ needs_translation: false, category: 'authored', type: 'announcement', source_name: 'Server', message: `[Server] ${msg}`, xuid: '' });

describe('the reply queue (Track REL2)', () => {
  let client: FakeClient;
  let chat: Chat;
  /** [time sent, text] of every chat packet, in order. */
  let wire: [number, string][];
  let t0: number;

  async function start(lines: Record<string, number> = {}) {
    const { conn, clients } = setup({ username: 'Bot' });
    chat = new Chat(conn, { owners: parseOwners(['Steve']), log: silentLogger });
    // commands that answer with `n` lines, like !help or !status
    for (const [name, n] of Object.entries(lines)) {
      chat.register({ name, help: '(test)', run: ({ reply }) => { for (let i = 1; i <= n; i++) reply(`${name} line ${i} of ${n}`); } });
    }
    chat.start();
    client = await connectAndSpawn(conn, clients);
    wire = [];
    t0 = Date.now();
    const q = client.queue.bind(client);
    client.queue = (name: string, params: object) => {
      if (name === 'text') wire.push([Date.now() - t0, String((params as { message: unknown }).message)]);
      q(name, params);
    };
    return conn;
  }

  /** The most chat messages sent in any window of `ms`. */
  function busiest(ms = 10_000): number {
    let most = 0;
    for (const [s] of wire) most = Math.max(most, wire.filter(([t]) => t >= s && t < s + ms).length);
    return most;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('5 commands typed in 1 s with the window full: every reply arrives, in order, never more than 8 in 10 s', async () => {
    await start({ help: 2, status: 1, pos: 1, inv: 1, wp: 1 });
    for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, R); // other replies filled the window
    for (const c of ['!help', '!status', '!pos', '!inv', '!wp']) {
      client.receive('text', consoleSay(c));
      await vi.advanceTimersByTimeAsync(200);
    }
    await vi.advanceTimersByTimeAsync(30_000);
    const texts = wire.map(([, m]) => m);
    expect(texts.slice(0, 8)).toEqual([...Array(8).keys()].map((i) => `chore line ${i}`));
    // the two lines of !help are one command's: merged into one message
    expect(texts.slice(8)).toEqual([`help line 1 of 2${MERGE_SEP}help line 2 of 2`, 'status line 1 of 1', 'pos line 1 of 1', 'inv line 1 of 1', 'wp line 1 of 1']);
    expect(busiest()).toBeLessThanOrEqual(8);
    expect(chat.waitingCount).toBe(0);
  });

  it('before the queue (the cause, reproduced): the same burst lost every reply; now none is lost', async () => {
    await start({ status: 1 });
    for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, R);
    expect(chat.say('a reply past the limit', R)).toBe(true); // was false: `chat rate limit, dropping: ...`
    expect(chat.waitingCount).toBe(1);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(wire.map(([, m]) => m).at(-1)).toBe('a reply past the limit');
  });

  it('a long answer of one command is merged into messages of at most MAX_WIRE bytes', async () => {
    await start({ big: 30 });
    for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, R);
    client.receive('text', consoleSay('!big'));
    await vi.advanceTimersByTimeAsync(60_000);
    const merged = wire.slice(8).map(([, m]) => m);
    expect(merged.length).toBeLessThan(30);
    expect(merged.join(MERGE_SEP).split(MERGE_SEP)).toEqual([...Array(30).keys()].map((i) => `big line ${i + 1} of 30`));
    for (const m of merged) expect(wireSize(m)).toBeLessThanOrEqual(MAX_WIRE);
    expect(merged.filter((m) => wireSize(m) > MAX_WIRE - 20).length).toBeGreaterThan(0); // filled close to the limit
  });

  it('lines of different commands, or of no command, are not merged; multi-line blocks are not merged', async () => {
    await start();
    for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, R);
    chat.say('no scope a', R);
    chat.say('no scope b', R);
    const a = newScope('chat', '!a');
    const b = newScope('chat', '!b');
    inScope(a, () => chat.say('a 1', R));
    inScope(b, () => chat.say('b 1', R));
    inScope(a, () => chat.say('a 2', R)); // not next to a 1: stays apart (order first)
    inScope(b, () => { chat.say('block\nof two lines', R); chat.say('b 3', R); });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(wire.slice(8).map(([, m]) => m)).toEqual(['no scope a', 'no scope b', 'a 1', 'b 1', 'a 2', 'block\nof two lines', 'b 3']);
  });

  it('a full queue drops the newest lines and says how many once, after the queue', async () => {
    await start();
    for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, R);
    for (let i = 0; i < REPLY_QUEUE_MAX; i++) expect(chat.say(`waiting ${i}`, R)).toBe(true);
    for (let i = 0; i < 3; i++) expect(chat.say(`lost ${i}`, R)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    const texts = wire.slice(8).map(([, m]) => m);
    expect(texts).toEqual([...[...Array(REPLY_QUEUE_MAX).keys()].map((i) => `waiting ${i}`), '(3 lines dropped: too fast)']);
    expect(busiest()).toBeLessThanOrEqual(8);
  });

  it('a reply loop still sends no more than 8 in any 10 s (the spam guard holds)', async () => {
    await start();
    for (let s = 0; s < 120; s++) {
      for (let i = 0; i < 5; i++) chat.say(`loop ${s}.${i}`, R);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(busiest()).toBeLessThanOrEqual(8);
    expect(wire.length).toBeLessThanOrEqual(8 * 7);
    expect(chat.waitingCount).toBeLessThanOrEqual(REPLY_QUEUE_MAX);
    expect(wire.filter(([, m]) => m.includes('lines dropped: too fast')).length).toBeLessThanOrEqual(1); // once while it never drains
  });

  it('a kept line (Track E7) goes after the replies waiting before it, and still waits out a reconnect', async () => {
    const conn = await start();
    for (let i = 0; i < 8; i++) chat.say(`chore line ${i}`, R);
    chat.say('reply first', R);
    expect(chat.sayKept('get kit: done in 80 s')).toBe(false);
    chat.say('reply after', R);
    await vi.advanceTimersByTimeAsync(10_200);
    expect(wire.slice(8).map(([, m]) => m)).toEqual(['reply first', 'get kit: done in 80 s', 'reply after']);
    for (let i = 0; chat.waitingCount === 0; i++) chat.say(`more ${i}`, R); // the window full again
    chat.sayKept('kept over a death');
    chat.say('waiting too', R);
    conn.disconnect('x');
    expect(chat.keptCount).toBe(1);
    expect(chat.waitingCount).toBe(2);
    await vi.advanceTimersByTimeAsync(REPLY_QUEUE_MS + 1_500);
    expect(chat.waitingCount).toBe(0); // a reply waits at most REPLY_QUEUE_MS
    expect(chat.keptCount).toBe(1); // the kept line longer
    await vi.advanceTimersByTimeAsync(KEPT_MS);
    expect(chat.keptCount).toBe(0);
  });
});

// docs/chat-style.md "Which line goes first": alert before reply before progress, in order within each; progress uses at
// most maxReplies - PROGRESS_RESERVE of the window, so a typed command is answered at once on a busy bot; under pressure
// progress lines are merged or dropped (the log says how many), never replies or alerts.
describe('which line goes first', () => {
  let client: FakeClient;
  let chat: Chat;
  let wire: [number, string][];
  let t0: number;
  let logs: string[];
  const ALERT = { level: 'quiet', priority: 'alert' } as const;

  async function start(register: (c: Chat) => void = () => undefined) {
    const { conn, clients } = setup({ username: 'Bot' });
    logs = [];
    const log: Logger = { debug: () => undefined, info: (m) => void logs.push(m), warn: (m) => void logs.push(m), error: (m) => void logs.push(m) };
    chat = new Chat(conn, { owners: parseOwners(['Steve']), log });
    chat.register({ name: 'pos', help: '(test)', run: ({ reply }) => reply('pos 1 -60 2') });
    register(chat);
    chat.start();
    client = await connectAndSpawn(conn, clients);
    wire = [];
    t0 = Date.now();
    const q = client.queue.bind(client);
    client.queue = (name: string, params: object) => {
      if (name === 'text') wire.push([Date.now() - t0, String((params as { message: unknown }).message)]);
      q(name, params);
    };
    return conn;
  }

  const texts = () => wire.map(([, m]) => m);
  const busiest = (ms = 10_000, only?: (m: string) => boolean) => {
    const w = only ? wire.filter(([, m]) => only(m)) : wire;
    let most = 0;
    for (const [s] of w) most = Math.max(most, w.filter(([t]) => t >= s && t < s + ms).length);
    return most;
  };
  /** Progress lines dropped from the chat, as the log counts them. */
  const droppedInLog = () => logs.reduce((n, l) => n + Number(/^chat: dropped (\d+) progress line/.exec(l)?.[1] ?? 0), 0);

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a job saying a line every 100 ms leaves room: every typed !pos is answered at once, at most 8 in 10 s', async () => {
    await start();
    const job = newScope('queue', '!busy');
    let n = 0;
    // (the fake timers do not carry the scope as Node's do: the job says its lines in it)
    const timer = setInterval(() => inScope(job, () => chat.say(`busy: step ${++n} of a long job, with a few words about what it is doing now`)), 100);
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(3_700);
      const typed = Date.now() - t0;
      client.receive('text', consoleSay('!pos'));
      await vi.advanceTimersByTimeAsync(60); // the connection sends its queued packets every 50 ms tick
      const got = wire.filter(([, m]) => m === 'pos 1 -60 2');
      waits.push(got.length > i ? got[i]![0] - typed : Infinity);
    }
    clearInterval(timer);
    await vi.advanceTimersByTimeAsync(30_000);
    for (const w of waits) expect(w).toBeLessThanOrEqual(50); // the next packet tick; before: up to 10 s behind the job's lines
    expect(busiest()).toBeLessThanOrEqual(8);
    expect(busiest(10_000, (m) => m.startsWith('busy'))).toBeLessThanOrEqual(8 - PROGRESS_RESERVE);
    expect(n).toBeGreaterThan(290);
    // the job's lines were merged (in order) and the rest dropped from the chat: the log says so
    const sent = texts().filter((m) => m.startsWith('busy')).flatMap((m) => m.split(MERGE_SEP)).map((m) => Number(/step (\d+)/.exec(m)?.[1]));
    expect([...sent].sort((a, b) => a - b)).toEqual(sent);
    expect(logs.some((l) => /^chat: sent \d+ progress lines of busy as one message$/.test(l))).toBe(true);
    expect(sent.length + droppedInLog()).toBe(n);
  });

  it('alerts go before replies and replies before progress; within one priority, in the order said', async () => {
    await start();
    for (let i = 0; i < 8; i++) chat.say(`fill ${i}`, R);
    inScope(newScope('queue', '!a'), () => chat.say('progress a'));
    inScope(newScope('queue', '!b'), () => chat.say('progress b'));
    chat.say('reply 1', R);
    chat.say('brake: I stopped working', ALERT);
    chat.say('reply 2', R);
    chat.sayKept('died at 1 2 3', ALERT);
    await vi.advanceTimersByTimeAsync(30_000);
    // the window frees at 10 s: the alerts and replies take 4 slots, which is all progress may find taken, so the
    // progress lines (said at 0 s) wait on and leave the chat at 10 s
    expect(texts().slice(8)).toEqual(['brake: I stopped working', 'died at 1 2 3', 'reply 1', 'reply 2']);
    expect(droppedInLog()).toBe(2);
    // with room for them after the reply
    wire = [];
    for (let i = 0; i < 8; i++) chat.say(`fill ${i}`, R);
    inScope(newScope('queue', '!a'), () => chat.say('progress a'));
    inScope(newScope('queue', '!b'), () => chat.say('progress b'));
    chat.say('reply 3', R);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(texts().slice(8)).toEqual(['reply 3', 'progress a', 'progress b']);
  });

  it("a job's steps waiting together go out as one message, in order", async () => {
    await start();
    for (let i = 0; i < 8; i++) chat.say(`fill ${i}`, R);
    const job = newScope('queue', '!quarry 5 5 5');
    for (let i = 1; i <= 5; i++) inScope(job, () => chat.say(`quarry: layer ${i} of 5`));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(texts().slice(8)).toEqual([[1, 2, 3, 4, 5].map((i) => `quarry: layer ${i} of 5`).join(MERGE_SEP)]);
    expect(logs).toContain('chat: sent 5 progress lines of quarry as one message');
  });

  it('under pressure the oldest progress lines are dropped, never a reply or an alert; the log says how many', async () => {
    await start();
    const said: string[] = [];
    let p = 0;
    for (let s = 0; s < 240; s++) {
      // a chore line (no command: never merged) every 250 ms, a reply every 2 s, an alert every 5 s (7 in 10 s)
      chat.say(`chore ${++p}`);
      if (s % 8 === 0) {
        said.push(`reply ${s}`);
        chat.say(`reply ${s}`, R);
      }
      if (s % 20 === 0) {
        said.push(`alert ${s}`);
        chat.say(`alert ${s}`, ALERT);
      }
      await vi.advanceTimersByTimeAsync(250);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    const got = texts();
    for (const m of said) expect(got).toContain(m); // every reply and alert arrived
    expect(logs.some((l) => l.includes('dropping'))).toBe(false); // no reply or alert was dropped
    expect(busiest()).toBeLessThanOrEqual(8);
    const chores = got.filter((m) => m.startsWith('chore')).map((m) => Number(m.slice(6)));
    expect(chores.length).toBeLessThan(p); // the chat could not carry them all
    expect(chores.length + droppedInLog()).toBe(p); // and the log counts every one it left out
    expect([...chores].sort((a, b) => a - b)).toEqual(chores); // in order
    expect(chat.waitingCount).toBe(0);
  });

  it("a job's end line goes after its newest waiting step; the older steps are dropped", async () => {
    await start();
    for (let i = 0; i < 8; i++) chat.say(`fill ${i}`, R);
    const a = newScope('queue', '!get iron 3');
    inScope(a, () => chat.say('get: mining iron (1 of 3)'));
    inScope(newScope('queue', '!milk'), () => chat.say('milk: walking to a cow'));
    inScope(a, () => chat.say('get: mining iron (2 of 3)'));
    inScope(a, () => chat.say('get iron: done 3 of 3', R));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(texts().slice(8)).toEqual([`get: mining iron (2 of 3)${MERGE_SEP}get iron: done 3 of 3`, 'milk: walking to a cow']); // one job's: merged
    expect(logs).toContain("chat: dropped 1 progress line from the chat (get 1): the chat was full, replies and alerts went first; the panel's list has them");
  });

  it("a typed command's first line is a reply even after an await, its later lines progress; a queued command's are progress", async () => {
    await start((c) =>
      c.register({
        name: 'slow',
        help: '(test)',
        run: ({ reply }) => {
          setTimeout(() => reply('building a house'), 100);
          setTimeout(() => reply('build: section 1 of 4'), 200);
        },
      }),
    );
    const share = 8 - PROGRESS_RESERVE;
    for (let i = 0; i < share; i++) chat.say(`chore ${i}`); // the progress share of the window is used
    client.receive('text', consoleSay('!slow'));
    await vi.advanceTimersByTimeAsync(300);
    expect(texts().slice(share)).toEqual(['building a house']); // in the reserve
    expect(chat.progressCount).toBe(1);
    // the queue's own dispatch is no person waiting: its answer is progress
    inScope(newScope('queue', '!pos'), () => chat.handle(parseText(consoleSay('!pos'))));
    expect(chat.progressCount).toBe(2);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(texts().slice(share + 1)).toEqual(['build: section 1 of 4', 'pos 1 -60 2']);
  });

  it("a dropped progress line is still in the panel's list (it got the line when it was said)", async () => {
    await start();
    const tap = new ChatTap(100);
    tap.attach(chat);
    for (let i = 0; i < 8; i++) chat.say(`fill ${i}`, R);
    for (let i = 0; i < 10; i++) chat.say(`chore ${i}`);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(droppedInLog()).toBeGreaterThan(0);
    const listed = tap.list(undefined, 100).map((l) => l.text);
    for (let i = 0; i < 10; i++) expect(listed).toContain(`chore ${i}`);
    expect(texts().filter((m) => m.startsWith('chore')).length).toBe(10 - droppedInLog());
  });

  it('an alert in a full reply queue takes the place of the newest reply', async () => {
    await start();
    for (let i = 0; i < 8; i++) chat.say(`fill ${i}`, R);
    for (let i = 0; i < REPLY_QUEUE_MAX; i++) chat.say(`waiting ${i}`, R);
    expect(chat.say('the bot is under attack', ALERT)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    const got = texts().slice(8);
    expect(got[0]).toBe('the bot is under attack');
    expect(got).not.toContain(`waiting ${REPLY_QUEUE_MAX - 1}`);
    expect(got.at(-1)).toBe('(1 line dropped: too fast)');
  });
});
