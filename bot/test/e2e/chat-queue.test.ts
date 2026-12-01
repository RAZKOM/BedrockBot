// The reply queue on bds-core (docs/chat-style.md "The reply queue"): a real bot process (`--task afk --walk --no-config`,
// the owner a plain player connection) gets 5 commands typed within 1 s whose replies are more than the chat's 8
// messages in 10 s. Before the queue the replies past the limit were dropped (`chat rate limit, dropping: ...`, nothing
// in the game); now every command's reply arrives, oldest first, never more than 8 messages in 10 s on the wire, no kick.
//
// Which line goes first (docs/chat-style.md "Which line goes first"): the server's own limit on chat and whispers is
// measured with plain player connections, and a busy bot (a job in the bot saying a progress line every 250 ms into the
// public chat) is asked `!pos` by a player: the time from the whisper typed to the answer is measured. The busy cases use
// only names the code before the priorities had too, so the same file measures the before.
// Env: core-truth.ts (CORE_BDS_*); QUEUE_OUT=<file> appends the measured lines. Needs BDS_E2E=1 and bds-core (or bds-reg).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MERGE_SEP } from '../../src/chat/chat.ts';
import { commandRequestPacket, tellCommand } from '../../src/chat/route.ts';
import { inScope, newScope } from '../../src/chat/scope.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { connectPlayer, E2E, sleep, startCli, startCoreBot, uniqueName, until, type CoreBot, type CoreCli } from './core-truth.ts';

const note = (line: string): void => {
  console.log(line);
  if (process.env.QUEUE_OUT) appendFileSync(process.env.QUEUE_OUT, `${new Date().toISOString()} ${line}\n`);
};
const plain = (s: string): string => s.replace(/§./g, '');

/** The commands typed, and a pattern each one's first reply line matches. */
const BURST: [string, RegExp][] = [
  ['!help all', /^all commands \(\d+\): /],
  ['!help settings all', /^settings: mode /], // all: every setting (the plain form shows the first ones)
  ['!status all', /^status: up /], // all: the details (the plain form is two lines)
  ['!pos', /^pos -?\d/],
  ['!help', /^front door: /],
];

describe.skipIf(!E2E)('core: the reply queue (Track REL2)', () => {
  const ownerName = uniqueName('QOwner');
  let cli: CoreCli | undefined;
  let owner: Awaited<ReturnType<typeof connectPlayer>> | undefined;

  beforeAll(async () => {
    owner = await connectPlayer(ownerName);
    cli = startCli(['--no-config', '--walk', '--owner', ownerName, '--nudge-interval', '0'], uniqueName('QueueBot'));
    await until(() => (cli!.output().includes(`spawned as ${cli!.name}`) ? true : undefined), 60_000, 'the bot spawned');
    await sleep(3_000); // the start-up lines, if any, out of the window
  }, 90_000);

  afterAll(async () => {
    cli?.kill();
    await cli?.exit;
    await owner?.close();
  }, 30_000);

  it('5 commands typed in 1 s: every reply arrives, in order, at most 8 messages in 10 s, no kick, nothing dropped', async () => {
    const from = cli!.name;
    const t0 = Date.now();
    const at: { t: number; m: string }[] = [];
    const mark = owner!.heard.length;
    owner!.conn.on('text', (p) => {
      if ((p.source_name ?? '').replace(/§./g, '') === from && (p.type === 'chat' || p.type === 'whisper')) at.push({ t: Date.now() - t0, m: p.message.replace(/§./g, '') });
    });
    for (const [c] of BURST) {
      owner!.say(c);
      await sleep(200);
    }
    const typedMs = Date.now() - t0;
    // the last command's reply is the last to arrive
    const split = () => at.flatMap((x) => x.m.split(MERGE_SEP));
    await until(() => (split().some((l) => l.startsWith('front door: ')) ? true : undefined), 60_000, 'the last reply (!help)');
    await sleep(2_000);
    const lines = split();
    const firstIndex = BURST.map(([, re]) => lines.findIndex((l) => re.test(l)));
    let busiest = 0;
    for (const a of at) busiest = Math.max(busiest, at.filter((b) => b.t >= a.t && b.t < a.t + 9_500).length);
    const out = cli!.output();
    const line = `chat-queue: typed 5 in ${typedMs} ms; ${at.length} messages (${lines.length} lines) in ${at.at(-1)!.t} ms; first lines at ${firstIndex.join(', ')}; busiest 9.5 s window ${busiest}; waited ${(out.match(/waiting for a slot/g) ?? []).length}, dropped ${(out.match(/dropping/g) ?? []).length}; bot ${cli!.child.exitCode === null ? 'online' : `exited ${cli!.child.exitCode}`}, owner ${owner!.conn.state}`;
    console.log(line);
    if (process.env.QUEUE_OUT) appendFileSync(process.env.QUEUE_OUT, `${new Date().toISOString()} ${line}\n`);
    expect(owner!.heard.length).toBeGreaterThan(mark);
    for (const [i, [c]] of BURST.entries()) expect([c, firstIndex[i]! >= 0]).toEqual([c, true]);
    expect([...firstIndex].sort((a, b) => a - b)).toEqual(firstIndex); // oldest first
    expect(out).toMatch(/chat rate limit, waiting for a slot/); // the burst was past the limit: the queue was used
    expect(busiest).toBeLessThanOrEqual(8);
    expect(out).not.toMatch(/dropping/);
    expect(out).not.toMatch(/kicked/i);
    expect(cli!.child.exitCode).toBeNull();
    expect(owner!.conn.state).toBe('spawned');
  }, 120_000);
});

describe.skipIf(!E2E)('core: which line goes first', () => {
  it("the server's own limit: 40 chat lines, 40 whispers and 20 + 20 mixed from one player, each burst sent at once", async () => {
    const a = await connectPlayer(uniqueName('Burst'));
    const b = await connectPlayer(uniqueName('Ear'));
    try {
      await sleep(2_000);
      const tag = uniqueName('t');
      /** [arrival ms, text] of everything b got. */
      const at: [number, string][] = [];
      b.conn.on('text', (pk) => void at.push([Date.now(), plain(pk.message)]));
      /** Distinct indices b got of `kind` and the ms from the burst to the last (a whisper may come translated: matched anywhere). */
      const heard = (kind: string, t0: number): string => {
        const src = `(?:^|\\W)${kind} ${tag} (\\d+)`;
        const hits = at.filter(([, m]) => new RegExp(src).test(m));
        const ids = new Set(hits.flatMap(([, m]) => [...m.matchAll(new RegExp(src, 'g'))].map((x) => x[1])));
        return `${ids.size} (the last ${hits.length ? hits.at(-1)![0] - t0 : '-'} ms after)`;
      };
      const tell = (text: string) => a.conn.queue('command_request', commandRequestPacket(tellCommand(b.name, text)!));
      // each burst is queued at once: the connection sends it in its next packet ticks
      const tChat = Date.now();
      for (let i = 0; i < 40; i++) a.say(`chat ${tag} ${i}`);
      await sleep(3_000);
      const tTell = Date.now();
      for (let i = 0; i < 40; i++) tell(`tell ${tag} ${i}`);
      await sleep(3_000);
      const tMix = Date.now();
      for (let i = 0; i < 20; i++) {
        a.say(`mixchat ${tag} ${i}`);
        tell(`mixtell ${tag} ${i}`);
      }
      await sleep(3_000);
      note(`server limit: chat ${heard('chat', tChat)} of 40; whispers ${heard('tell', tTell)} of 40; mixed ${heard('mixchat', tMix)} + ${heard('mixtell', tMix)} of 20 + 20; sender ${a.conn.state}`);
      expect(a.conn.state).toBe('spawned');
    } finally {
      await a.close();
      await b.close();
    }
  }, 60_000);

  it('a bot busy with a job answers a typed !pos at once (n = 6), never more than 8 messages in 10 s', async () => {
    const settings = new RuntimeSettings();
    const bot: CoreBot = await startCoreBot('Busy', {}, { values: { 'no-config': true }, settings, chat: { maxReplies: 8, replyWindowMs: 10_000 } });
    const p = await connectPlayer(uniqueName('Asker'));
    /** [arrival ms, text] of what the player got from the bot. */
    const got: [number, string][] = [];
    p.conn.on('text', (pk) => {
      const from = plain(pk.source_name ?? '');
      const m = plain(pk.message);
      if (from === bot.name || m.includes(bot.name) || /\bpos -?\d/.test(m)) got.push([Date.now(), m]);
    });
    /** When the bot sent each chat message or whisper (the wire the limit counts). */
    const sent: number[] = [];
    const queue = bot.conn.queue.bind(bot.conn);
    bot.conn.queue = (name: string, params: { command?: unknown }) => {
      if (name === 'text' || (name === 'command_request' && String(params.command).startsWith('/tell '))) sent.push(Date.now());
      return queue(name as never, params as never);
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      settings.set('verboseChat', 'verbose'); // the job's steps go to the public chat
      await sleep(4_000); // the welcome whisper and the start-up lines out of the way
      const job = newScope('queue', '!busy');
      let n = 0;
      timer = inScope(job, () => setInterval(() => bot.chat.say(`busy: step ${++n} of a long job, with a few words about what it does now`), 250));
      await sleep(12_000); // the window and the line of waiting messages fill
      const waits: number[] = [];
      for (let i = 0; i < 6; i++) {
        const mark = got.length;
        const t = Date.now();
        p.say('!pos');
        const answer = await until(() => got.slice(mark).find(([, m]) => /\bpos -?\d/.test(m)), 25_000, 'the !pos answer', 10).catch(() => undefined);
        waits.push(answer ? answer[0] - t : Infinity);
        await sleep(3_000);
      }
      clearInterval(timer);
      timer = undefined;
      const said = n;
      await sleep(12_000);
      const steps = got.filter(([, m]) => m.includes('busy: step'));
      const stepLines = steps.flatMap(([, m]) => m.split(MERGE_SEP)).filter((m) => m.includes('busy: step')).length;
      let busiest = 0;
      for (const s of sent) busiest = Math.max(busiest, sent.filter((x) => x >= s && x < s + 10_000).length);
      note(`busy bot: !pos answered in ${waits.map((w) => (Number.isFinite(w) ? `${w}` : 'never')).join(', ')} ms; the job said ${said} lines, ${stepLines} reached the player in ${steps.length} messages; the bot sent at most ${busiest} messages in a 10 s window (${sent.length} in all); bot ${bot.conn.state}`);
      for (const w of waits) expect(w).toBeLessThan(1_000);
      expect(busiest).toBeLessThanOrEqual(8);
      expect(bot.conn.state).toBe('spawned');
    } finally {
      if (timer) clearInterval(timer);
      await p.close();
      await bot.stop();
    }
  }, 180_000);
});
