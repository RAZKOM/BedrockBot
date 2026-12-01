// On bds-core (docs/panel.md "Sign-in", docs/commands.md "Who may do what", decision 0155): the roles and the panel's
// sign-in on a real bot process, with players connected to the server.
//   signin  a browser with no device gets the sign-in page and 401 on the API; it starts a sign-in (a code); the owner
//           whispers `!panel login <code>` and is whispered what it would sign in (never the code); the page stays out
//           until `!panel login yes`, then GET /api/me signs it in as an owner (a device cookie) and /api/state answers;
//           the code is used up; the same code typed in the server console or by a player who is neither signs
//           nothing; no line any other player got holds the code
//   member  `!set members <name>`: the member's `!set guardRadius 20` in the game is refused with what to do and the
//           setting is unchanged; the member signs a device in (a member's), whose `!set` and `!run` are refused and
//           whose `!say` is said in the chat
//   replies (after member) the owner's `!discord people` from the owner's device: its late lines reach the owner's
//           state and stream; the member's device (its state, its open stream, a stream that opens after, the page)
//           gets none of them, and gets the reply to its own `!pos`; the owner's settings (`discordUsers` and the other
//           ids and gamertags) are in the owner's state and in no part of the member's, and its `!set discordUsers` is refused
//   owner   `!say <text>` from the owner in the game is in the chat for a player who is neither; `!run /time set day`
//           from the panel sends it and says the server's answer, the clock reads day; `!test cmd` is the same
//   token   the scripts' route: with panelTokenLogin on (the default) a POST /api/cmd with the panel token as a Bearer
//           runs the owner's `!test cmd` as an owner, the API paths answer the token, the token in an API call's query
//           too, and none of it makes a device
// Env: R1_PANEL_PORT (default a random port in 10620..10629), R1_CASE=signin,member,replies,owner,token (a subset; member
// needs signin, replies needs member), R1_OUT=<file> (the measured lines appended), core-truth.ts (CORE_BDS_*). Needs BDS_E2E=1 and bds-core.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandRequestPacket } from '../../src/chat/route.ts';
import { connectPlayer, coreCmd, E2E, prepareServer, sleep, uniqueName, until, type CoreCli } from './core-truth.ts';
import { panelClient, panelPort, quitPanelCli, startPanelCli, type PanelCli } from './panel-e2e.ts';

const ONLY = process.env.R1_CASE;
const want = (c: string): boolean => !ONLY || ONLY.split(',').includes(c);
const panel = panelClient(panelPort(process.env.R1_PANEL_PORT, 10620));

type Player = Awaited<ReturnType<typeof connectPlayer>>;
type Json = Record<string, unknown>;

/** A browser with no token: its own cookies (from each answer's Set-Cookie) and user agent. */
function browser(ua: string) {
  const jar = new Map<string, string>();
  return {
    jar,
    async req(path: string, body?: Json): Promise<{ status: number; json: Json; text: string }> {
      const headers: Record<string, string> = { 'user-agent': ua };
      if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      if (body) headers['content-type'] = 'application/json';
      const r = await fetch(`${panel.base}${path}`, { method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual' });
      for (const c of r.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const at = pair!.indexOf('=');
        const k = pair!.slice(0, at);
        const v = pair!.slice(at + 1);
        if (!v || /max-age=0/i.test(c)) jar.delete(k);
        else jar.set(k, v);
      }
      const text = await r.text();
      let json: Json = {};
      try {
        json = JSON.parse(text) as Json;
      } catch {
        // the page
      }
      return { status: r.status, json, text };
    },
  };
}

describe.skipIf(!E2E)('core: roles and the panel sign-in (decision 0155)', () => {
  const notes: string[] = [];
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;
  let owner: Player | undefined;
  let member: Player | undefined;
  let other: Player | undefined;
  /** [type, source, message] of every text packet each player got. */
  const got = new Map<string, [string, string, string][]>();
  const note = (line: string): void => {
    notes.push(line);
    console.log(`[r1] ${line}`);
  };
  const listen = (pl: Player): void => {
    const out: [string, string, string][] = [];
    got.set(pl.name, out);
    pl.conn.on('text', (p) => out.push([p.type, (p.source_name ?? '').replace(/§./g, ''), `${p.message.replace(/§./g, '')} ${(p.parameters ?? []).join(' ')}`.trim()]));
  };
  const bot = (): string => cli!.name;
  /** `/tell <bot> <text>` from a player (a whisper). */
  const whisper = (pl: Player, text: string): void => pl.conn.queue('command_request', commandRequestPacket(`/tell "${bot()}" ${text}`));
  /** The next whisper from the bot to `pl` after `from` lines that matches. */
  const told = (pl: Player, from: number, match: (m: string) => boolean, what: string, ms = 10_000): Promise<string> =>
    until(() => got.get(pl.name)!.slice(from).find(([type, src, m]) => type === 'whisper' && src.startsWith(bot()) && match(m))?.[2], ms, what, 50);
  const seen = (pl: Player): number => got.get(pl.name)!.length;
  /** The bot's `!say` line as a player who is neither got it (after `from` lines). */
  const heardSay = async (from: number, words: string): Promise<[string, string, string]> => {
    try {
      return await until(() => got.get(other!.name)!.slice(from).find(([type, src, m]) => type !== 'whisper' && !src.startsWith(owner!.name) && !src.startsWith(member!.name) && m.includes(words) && !m.includes('!say')), 10_000, '!say in the chat', 50);
    } catch (e) {
      console.log(`[r1] ${other!.name} got: ${JSON.stringify(got.get(other!.name)!.slice(from))}`);
      console.log(`[r1] the bot's log: ${cli!.output().split('\n').filter((l) => /say|chat|tell|command|refus/i.test(l)).slice(-25).join('\n')}`);
      throw e;
    }
  };
  const cmd = async (text: string): Promise<string[]> => {
    const r = await panel.cmd(text);
    expect(r.status, text).toBe(200);
    return r.body.replies;
  };
  let code = '';
  const ownerPage = browser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36');
  let memberPage = browser('');

  beforeAll(async () => {
    await prepareServer({ time: 'noon' });
    owner = await connectPlayer(uniqueName('R1Owner'));
    member = await connectPlayer(uniqueName('R1Member'));
    other = await connectPlayer(uniqueName('R1Other'));
    for (const p of [owner, member, other]) {
      listen(p);
      await coreCmd('deop', p.name); // a plain player: an operator also gets the server's feedback of other players' commands
    }
    run = startPanelCli(panel, { prefix: 'bot-e2e-r1-', args: ['--owner', owner.name] });
    cli = run.cli;
    await panel.healthy(30_000);
    await until(async () => ((await panel.state()).self.pos ? true : undefined), 30_000, 'the bot in the game', 250);
    await coreCmd('op', bot()); // !run sends slash commands as the bot
    await sleep(1500);
  }, 120_000);

  afterAll(async () => {
    await quitPanelCli(panel, cli);
    for (const p of [owner, member, other]) await p?.close().catch(() => undefined);
    run?.cleanup();
    const text = `[panel-signin e2e] port ${panel.port}\n  ${notes.join('\n  ')}\n`;
    console.log(text);
    if (process.env.R1_OUT) appendFileSync(process.env.R1_OUT, text);
  }, 60_000);

  it.runIf(want('signin') || want('member'))('signin: the page is shut until the owner whispers the code and confirms; the code is said to nobody', async () => {
    const page = await ownerPage.req('/');
    expect(page.status).toBe(401); // the sign-in page, as the answer to a browser that is not signed in
    expect(page.text).toContain('!panel login');
    expect(page.text).not.toContain('id="cmdform"'); // the sign-in page, not the panel
    for (const p of ['/api/state', '/api/jobs', '/api/stream', '/api/map/meta']) expect((await ownerPage.req(p)).status, p).toBe(401);
    expect((await ownerPage.req('/api/cmd', { text: '!pos' })).status).toBe(401);
    expect((await ownerPage.req('/api/me')).status).toBe(401);

    const start = await ownerPage.req('/api/login/start', {});
    expect(start.status).toBe(200);
    code = String(start.json.code);
    expect(code).toMatch(/^\d{6}$/);
    expect(ownerPage.jar.has('bbpend')).toBe(true);

    // the console and a player who is neither sign nothing in
    await coreCmd('tell', bot(), '!panel', 'login', code);
    let n = seen(other!);
    whisper(other!, `!panel login ${code}`);
    const guest = await told(other!, n, (m) => m.startsWith('!panel'), 'the refusal to a player who is neither');
    expect(guest).toMatch(/^!panel: only the bot's owners and members may use it/);
    await sleep(1000);
    expect((await ownerPage.req('/api/me')).status).toBe(401);

    // the owner: what it would sign in, then yes
    const t0 = Date.now();
    n = seen(owner!);
    whisper(owner!, `!panel login ${code}`);
    const preview = await told(owner!, n, (m) => m.startsWith('panel login:'), 'the preview');
    const previewMs = Date.now() - t0;
    expect(preview).toMatch(/^panel login: Chrome on Windows from this machine, asked .*, would open the panel as an owner for 90 days\. If that is your device: !panel login yes within 2 min\. If not, do nothing\.$/);
    expect(preview).not.toContain(code);
    expect((await ownerPage.req('/api/me')).status).toBe(401); // not before the yes
    n = seen(owner!);
    whisper(owner!, '!panel login yes');
    const yes = await told(owner!, n, (m) => m.startsWith('signed in:'), 'the sign-in');
    expect(yes).toMatch(/^signed in: Chrome on Windows opens the panel as an owner for 90 days/);
    const me = await until(async () => {
      const r = await ownerPage.req('/api/me');
      return r.status === 200 ? r.json : undefined;
    }, 5_000, 'GET /api/me signed in', 200);
    const inMs = Date.now() - t0;
    expect(me.role).toBe('owner');
    expect(ownerPage.jar.has('bbdev')).toBe(true);
    expect(ownerPage.jar.has('bbpend')).toBe(false);
    expect((await ownerPage.req('/api/state')).status).toBe(200);

    // used up
    n = seen(owner!);
    whisper(owner!, `!panel login ${code}`);
    const again = await told(owner!, n, (m) => m.startsWith('panel login:'), 'the second try');
    expect(again).not.toContain('would open');

    // nobody else got the code; the owner got it in no line from the bot
    await sleep(1500);
    for (const p of [member!, other!]) expect(got.get(p.name)!.filter(([, , m]) => m.includes(code)), p.name).toEqual([]);
    expect(got.get(owner!.name)!.filter(([, src, m]) => src.startsWith(bot()) && m.includes(code))).toEqual([]);
    note(`signin: the sign-in page and 401 on the API without a device; the preview whispered ${previewMs} ms after the whisper ("${preview}"); signed in ${inMs} ms after it, as ${String(me.role)} (${String((me.device as Json | undefined)?.name)}); the used code: "${again}"; a player who is neither: "${guest}"; the console's try signed nothing; no other player's packets held the code`);
  }, 90_000);

  it.runIf(want('member'))('member: refused !set in the game and from their own device; !say from the device is said', async () => {
    const add = await cmd(`!set members ${member!.name}`);
    expect(add.join(' ')).toContain(member!.name);
    const before = (await cmd('!set guardRadius')).join(' ');

    let n = seen(member!);
    member!.say('!set guardRadius 20');
    const refused = await told(member!, n, (m) => m.startsWith('!set:'), 'the refusal in the game');
    expect(refused).toBe("!set: only the bot's owner may do that (settings, roles, the brake, !run, !test and !quit are theirs); ask the owner");
    expect((await cmd('!set guardRadius')).join(' ')).toBe(before);
    n = seen(member!);
    member!.say('!role');
    expect(await told(member!, n, (m) => m.startsWith('role') || m.includes('member'), 'the role')).toMatch(/member/);

    // the member's own device
    memberPage = browser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1');
    const start = await memberPage.req('/api/login/start', {});
    const mcode = String(start.json.code);
    n = seen(member!);
    whisper(member!, `!panel login ${mcode}`);
    const preview = await told(member!, n, (m) => m.startsWith('panel login:'), 'the member preview');
    expect(preview).toContain('would open the panel as a member');
    whisper(member!, `!panel login ${mcode} yes`);
    const me = await until(async () => {
      const r = await memberPage.req('/api/me');
      return r.status === 200 ? r.json : undefined;
    }, 10_000, 'the member signed in', 200);
    expect(me.role).toBe('member');
    const post = async (text: string): Promise<string> => {
      await sleep(250); // the panel takes 5 commands a second from everyone
      const r = await memberPage.req('/api/cmd', { text });
      expect(r.status, text).toBe(200);
      return (r.json.replies as string[]).join(' | ');
    };
    const set = await post('!set guardRadius 20');
    expect(set).toContain("only the bot's owner may do that");
    const runR = await post('!run /time set night');
    expect(runR).toContain("!run: only the bot's owner may do that");
    expect((await cmd('!set guardRadius')).join(' ')).toBe(before);
    const k = seen(other!);
    const words = `hello from the member ${Date.now() % 10_000}`;
    await post(`!say ${words}`);
    const heard = await heardSay(k, words);
    const devices = await ownerPage.req('/api/devices');
    expect((devices.json.devices as Json[]).length).toBe(2);
    note(`member: in the game "${refused}"; the member's device (${String((me.device as Json | undefined)?.name)}) !set: "${set}"; !run: "${runR}"; !say heard by another player as [${heard[0]}, ${heard[1]}] "${heard[2]}"; guardRadius still "${before}"`);
  }, 90_000);

  it.runIf(want('replies'))("replies: the owner's !discord people from the panel reaches the owner's device alone, never the member's", async () => {
    /** The page's push channel as `page` opens it: everything it got, until closed. */
    const stream = (page: ReturnType<typeof browser>) => {
      const ac = new AbortController();
      let text = '';
      void (async () => {
        const r = await fetch(`${panel.base}/api/stream?topics=state,chat`, { headers: { cookie: [...page.jar].map(([k, v]) => `${k}=${v}`).join('; ') }, signal: ac.signal });
        const rd = (r.body as ReadableStream<Uint8Array>).getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { done, value } = await rd.read();
          if (done) return;
          text += dec.decode(value, { stream: true });
        }
      })().catch(() => undefined);
      return { text: () => text, close: () => ac.abort() };
    };
    const ID = '123456789012345678';
    await cmd(`!set discordUsers ${ID}=${member!.name}`);
    const mine = stream(memberPage);
    const ownerStream = stream(ownerPage);
    await sleep(1000);
    const t0 = Date.now();
    const r = await ownerPage.req('/api/cmd', { text: '!discord people' });
    expect(r.status).toBe(200);
    const chatOf = async (page: ReturnType<typeof browser>): Promise<string[]> => ((await page.req('/api/state')).json.chat as { text: string }[]).map((c) => c.text);
    const line = await until(async () => (await chatOf(ownerPage)).find((t) => t.startsWith('discord people')), 10_000, "the owner's people list", 200);
    const ms = Date.now() - t0;
    expect(line).toContain(`...${ID.slice(-4)}`);
    await until(() => Promise.resolve(ownerStream.text().includes('discord people') ? true : undefined), 5_000, "the list on the owner's stream", 100);
    await sleep(250);
    const pos = await memberPage.req('/api/cmd', { text: '!pos' });
    expect((pos.json.replies as string[])[0]).toMatch(/^pos /);
    await until(async () => ((await chatOf(memberPage)).some((t) => t.startsWith('pos ')) ? true : undefined), 5_000, "the member's own reply", 200);
    await sleep(1000);
    const late = stream(memberPage); // a page that opens after: its snapshot
    await sleep(1500);
    const views: [string, string][] = [
      ["the member's chat", (await chatOf(memberPage)).join('\n')],
      ["the member's open stream", mine.text()],
      ["the member's new stream", late.text()],
      ["the member's page", (await memberPage.req('/')).text],
    ];
    for (const st of [mine, late, ownerStream]) st.close();
    // the list itself (`discord people (1 of 10): ...5678: <gamertag>, a member`), not the command's name in the log
    const leak = (t: string): string => new RegExp(`.{0,80}(?:discord people \\(\\d+ of|\\.\\.\\.${ID.slice(-4)}).{0,80}`).exec(t)?.[0] ?? '';
    expect(line).toMatch(/^discord people \(\d+ of/);
    for (const [what, t] of views) expect(leak(t), what).toBe('');
    expect(views[1]![1]).toMatch(/event: chat\ndata: [^\n]*"pos /); // the member's own reply came on its stream
    // an owner's settings (ids, gamertags): in the owner's state, in none of the member's (state, stream, page, !set)
    const keys = async (page: ReturnType<typeof browser>): Promise<string[]> => ((await page.req('/api/state')).json.settings as { key: string }[]).map((x) => x.key);
    expect(await keys(ownerPage)).toEqual(expect.arrayContaining(['discordUsers', 'members']));
    const memberKeys = await keys(memberPage);
    expect(memberKeys).toContain('guardRadius');
    for (const k of ['discordUsers', 'discordChannels', 'discordNotes', 'members']) expect(memberKeys, k).not.toContain(k);
    await sleep(250);
    const readSet = await memberPage.req('/api/cmd', { text: '!set discordUsers' });
    expect((readSet.json.replies as string[]).join(' ')).toMatch(/only the bot's owner may do that/);
    await cmd('!set discordUsers none');
    note(`replies: the owner's !discord people in the owner's state ${ms} ms after the post; in none of ${views.map(([w, t]) => `${w} (${t.length} chars)`).join(', ')}; the member's !pos reached the member`);
  }, 60_000);

  it.runIf(want('owner'))('owner: !say in the chat for everyone; !run and !test cmd send a slash command as the bot', async () => {
    const k = seen(other!);
    const words = `hello from the owner ${Date.now() % 10_000}`;
    whisper(owner!, `!say ${words}`); // whispered: the owner's own line is not in the chat
    const heard = await heardSay(k, words);
    /** The bot's first line starting with `prefix` said at or after `t0` (the reply comes after the server answered). */
    const reply = (t0: number, prefix: string): Promise<string> =>
      until(async () => (await panel.state()).chat.find((c) => c.ts >= t0 && c.text.startsWith(prefix))?.text, 10_000, `the "${prefix}" reply`, 200);
    await coreCmd('time', 'set', 'midnight');
    const t0 = Date.now();
    await cmd('!run /time set day');
    const late = await reply(t0, 'run /time');
    const runMs = Date.now() - t0;
    expect(late).toMatch(/^run \/time: ok \(1\)/);
    const t1 = Date.now();
    await cmd('!test cmd /time query daytime');
    const q = await reply(t1, 'run /time');
    expect(q).toMatch(/^run \/time: ok \(1\)/);
    const day = Number(/\[(\d+)/.exec(q)?.[1] ?? NaN);
    expect(day).toBeGreaterThanOrEqual(1000);
    expect(day).toBeLessThan(1400);
    note(`owner: !say heard by a player who is neither as [${heard[0]}, ${heard[1]}] "${heard[2]}"; !run "${late}" in ${runMs} ms; !test cmd "${q}"`);
  }, 60_000);

  it.runIf(want('token'))('token: a Bearer POST /api/cmd runs !test cmd as the owner; the API answers the token; no device is made', async () => {
    const devices = async (): Promise<number> => (await panel.get<{ devices: Json[] }>('/api/devices')).devices.length;
    const before = await devices();
    const t0 = Date.now();
    const r = await panel.cmd('!test cmd /time query daytime'); // panel-e2e.ts: `authorization: Bearer <token>`, no cookie
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    const said = await until(async () => (await panel.state()).chat.find((c) => c.ts >= t0 && c.text.startsWith('run /time'))?.text, 10_000, 'the !test cmd answer', 200);
    const ms = Date.now() - t0;
    expect(said).toMatch(/^run \/time: ok \(1\): commands\.time\.query\.daytime/);
    for (const p of ['/api/state', '/api/jobs', '/api/devices', '/api/me', '/metrics']) expect((await fetch(`${panel.base}${p}`, { headers: panel.auth })).status, p).toBe(200);
    // the token in an API call's query, as an old script may send it
    await sleep(250);
    const q = await fetch(`${panel.base}/api/cmd?token=${panel.token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '!pos' }) });
    expect(q.status).toBe(200);
    expect(q.headers.get('set-cookie')).toBeNull();
    expect(await devices()).toBe(before);
    const log = cli!.output().split('\n').find((l) => l.includes('panel: !test cmd /time query daytime'));
    note(`token: Bearer POST /api/cmd !test cmd 200, "${said}" ${ms} ms after the post; /api/state, /api/jobs, /api/devices, /api/me, /metrics 200 with the Bearer; ?token= on POST /api/cmd 200, no cookie; devices ${before} before and after; log "${log?.replace(/^.*?panel:/, 'panel:') ?? '-'}"`);
  }, 60_000);
});
