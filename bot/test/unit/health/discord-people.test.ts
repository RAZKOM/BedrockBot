// Decision 0158: who the Discord bot knows (the discordUsers edits), the link codes, the players in the game and the
// Discord role sync (health/notify/discord-people.ts). No Discord: the sync's REST calls go to a table.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SettingError } from '../../../src/config/settings.ts';
import { asWord, emptySync, LINK_LOCK_MS, LINK_MAX, LinkBook, OnlinePlayers, SyncStore, syncRoles, userEntries, withoutUser, withUser, type SyncInput } from '../../../src/health/notify/discord-people.ts';
import { CODE_MS } from '../../../src/health/panel/devices.ts';
import type { RestResult } from '../../../src/health/notify/discord-rest.ts';

const A = '111111111111111111';
const B = '222222222222222222';
const C = '333333333333333333';

describe('the discordUsers edits', () => {
  it('adds as member, owner or a gamertag; changes an entry in place of adding it; removes; full at 10', () => {
    expect(withUser('none', A, 'member')).toBe(`${A}=member`);
    expect(withUser(`${A}=member`, A, 'owner')).toBe(`${A}=owner`);
    expect(withUser(`${A}`, B, 'Steve')).toBe(`${A},${B}=Steve`);
    expect(userEntries(`${A}, ${B}=Steve`)).toEqual([{ id: A, as: '' }, { id: B, as: 'Steve' }]);
    expect(withoutUser(`${A},${B}=Steve`, A)).toBe(`${B}=Steve`);
    expect(withoutUser(`${A}`, A)).toBe('none');
    const ten = Array.from({ length: 10 }, (_, i) => `1${String(i).padStart(17, '0')}`).join(',');
    expect(() => withUser(ten, C, 'member')).toThrow(SettingError);
    expect(withUser(ten, '100000000000000003', 'owner')).toContain('100000000000000003=owner'); // a change on a full list
  });

  it('the role word: member by default, owner(s), member(s), a gamertag; anything else none', () => {
    expect(asWord(undefined)).toBe('member');
    expect(asWord('')).toBe('member');
    expect(asWord('Owners')).toBe('owner');
    expect(asWord('member')).toBe('member');
    expect(asWord('Steve_2')).toBe('Steve_2');
    expect(asWord('<@1>')).toBeUndefined();
    expect(asWord('9lives')).toBeUndefined();
  });
});

describe('the link codes', () => {
  let t = 1_000_000;
  const book = (): LinkBook => new LinkBook(() => t);

  it('a code per user; single use; works 5 minutes; a wrong code is refused and says whose', () => {
    const b = book();
    const s = b.start(A, 'Steve');
    if (!s.ok) throw new Error(s.why);
    expect(s.code).toMatch(/^\d{6}$/);
    const wrong = s.code === '000000' ? '000001' : '000000';
    expect(b.finish(A, wrong)).toEqual({ ok: false, why: 'wrong code: type the 6 digits the bot whispered to Steve in the game' });
    expect(b.finish(B, s.code)).toMatchObject({ ok: false, why: expect.stringContaining('no link waits for you') as string }); // another user: not theirs
    expect(b.finish(A, s.code)).toEqual({ ok: true, gamertag: 'Steve' });
    expect(b.finish(A, s.code)).toMatchObject({ ok: false, why: expect.stringContaining('no link waits for you') as string }); // used up
    const late = b.start(A, 'Steve');
    if (!late.ok) throw new Error(late.why);
    t += CODE_MS;
    expect(b.finish(A, late.code)).toMatchObject({ ok: false, why: expect.stringContaining('no link waits for you') as string }); // expired
  });

  it('one code per gamertag at a time; a new /link from the same user replaces theirs', () => {
    const b = book();
    const one = b.start(A, 'Steve');
    expect(b.start(B, 'steve')).toEqual({ ok: false, why: 'a link to steve waits already: try again in 5 min' });
    const two = b.start(A, 'Steve');
    if (!one.ok || !two.ok) throw new Error('refused');
    if (one.code !== two.code) expect(b.finish(A, one.code).ok).toBe(false);
  });

  it('5 wrong codes lock that user 5 minutes (the right one too); at most 5 codes whispered in 10 minutes', () => {
    const b = book();
    const s = b.start(A, 'Steve');
    if (!s.ok) throw new Error(s.why);
    const wrong = s.code === '000000' ? '000001' : '000000';
    for (let k = 0; k < 5; k++) b.finish(A, wrong);
    expect(b.finish(A, s.code)).toEqual({ ok: false, why: 'too many wrong codes: try again in 5 min' });
    expect(b.start(A, 'Steve').ok).toBe(false);
    t += LINK_LOCK_MS;
    const b2 = book();
    for (let k = 0; k < LINK_MAX; k++) expect(b2.start(`4${String(k).padStart(17, '0')}`, `P${k}`).ok).toBe(true);
    expect(b2.start(C, 'Alex')).toMatchObject({ ok: false, why: expect.stringContaining('too many link codes') as string });
  });
});

describe('the players in the game', () => {
  it('player_list add and remove, the type on each record or on the packet; a new session clears; case-insensitive find', () => {
    const fns = new Map<string, (p: Record<string, unknown>) => void>();
    const on = new OnlinePlayers({ on: (n, f) => (fns.set(n, f), () => fns.delete(n)) });
    fns.get('player_list')!({ records: { type: 'add', records: [{ uuid: 'u1', username: 'Steve§r' }, { uuid: 'u2', username: 'Alex' }] } });
    expect(on.find('steve')).toBe('Steve');
    fns.get('player_list')!({ records: { records: [{ type: 'remove', uuid: 'u1' }] } });
    expect(on.names()).toEqual(['Alex']);
    fns.get('start_game')!({});
    expect(on.find('Alex')).toBeUndefined();
    on.dispose();
    expect(fns.size).toBe(0);
  });
});

// ---- the role sync, against a table of answers --------------------------------------------------------------------

const G = '444444444444444444';
const SELF = '555555555555555555';
const BOTROLE = '666666666666666666';
const OWNERROLE = '777777777777777777';
const SERVEROWNER = '888888888888888888';
const FOREIGN = '999999999999999999';
const MANAGE_ROLES = String(1n << 28n);
const BOTH = String((1n << 28n) | (1n << 27n));

interface Call { method: string; path: string; body?: unknown }

function server(o: { perms?: string; roles?: { id: string; name: string; position: number; permissions?: string; managed?: boolean; tags?: { bot_id?: string } }[]; members?: Record<string, { roles: string[]; nick?: string | null }> } = {}) {
  const calls: Call[] = [];
  const roles = [{ id: G, name: '@everyone', position: 0, permissions: '0' }, { id: BOTROLE, name: 'BedrockBot', position: 5, permissions: o.perms ?? BOTH, managed: true, tags: { bot_id: SELF } }, ...(o.roles ?? [])];
  const members: Record<string, { roles: string[]; nick?: string | null }> = { [SELF]: { roles: [BOTROLE] }, ...(o.members ?? {}) };
  let next = 100;
  const call = (method: string, path: string, body?: unknown): Promise<RestResult> => {
    calls.push({ method, path, ...(body !== undefined ? { body } : {}) });
    const ok = (b: unknown = {}): Promise<RestResult> => Promise.resolve({ ok: true, status: 200, body: b });
    if (method === 'GET' && path === `/guilds/${G}`) return ok({ id: G, owner_id: SERVEROWNER, roles });
    let m = /^\/guilds\/\d+\/members\/(\d+)$/.exec(path);
    if (m && method === 'GET') return members[m[1]!] ? ok(members[m[1]!]) : Promise.resolve({ ok: false, status: 404, why: 'Unknown Member' });
    if (m && method === 'PATCH') {
      members[m[1]!]!.nick = (body as { nick: string | null }).nick;
      return ok();
    }
    if (method === 'POST' && path === `/guilds/${G}/roles`) {
      const id = `10000000000000${next++}`;
      roles.push({ id, name: (body as { name: string }).name, position: 1, permissions: '0' });
      return ok({ id });
    }
    m = /^\/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/.exec(path);
    if (m) {
      const mm = members[m[1]!]!;
      const rid = m[2]!;
      mm.roles = method === 'PUT' ? [...new Set([...mm.roles, rid])] : mm.roles.filter((r) => r !== rid);
      return ok();
    }
    return Promise.resolve({ ok: false, status: 404, why: 'not in the table' });
  };
  return { calls, call, roles, members };
}

const input = (s: ReturnType<typeof server>, o: Partial<SyncInput> = {}): SyncInput => ({ call: s.call, self: SELF, guilds: [G], people: [], names: { owner: 'Bot owner', member: 'Bot member' }, nicknames: false, state: emptySync(), app: SELF, ...o });

describe('the Discord role sync', () => {
  it('makes its two roles, gives each person theirs and takes the other away; a second run changes nothing', async () => {
    const s = server({ members: { [A]: { roles: [] }, [B]: { roles: [] } } });
    const state = emptySync();
    const r = await syncRoles(input(s, { state, people: [{ id: A, role: 'owner' }, { id: B, role: 'member' }] }));
    expect(r.lines).toEqual([`discord sync: server ...${G.slice(-4)}: roles Bot owner, Bot member (made 2); gave 2, took 0 away`]);
    const own = state.guilds[G]!.roles.owner!;
    const mem = state.guilds[G]!.roles.member!;
    expect(s.members[A]!.roles).toEqual([own]);
    expect(s.members[B]!.roles).toEqual([mem]);
    expect(s.calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'Bot owner', permissions: '0', hoist: false, mentionable: false }); // no permission comes with the role
    const again = await syncRoles(input(s, { state, people: [{ id: A, role: 'member' }] })); // A now a member, B no longer known
    expect(again.lines[0]).toContain('gave 1, took 2 away');
    expect(s.members[A]!.roles).toEqual([mem]);
    expect(s.members[B]!.roles).toEqual([]);
    expect(state.guilds[G]!.given).toEqual([A]);
  });

  it('missing Manage Roles: says where to switch it on, with the invite link; changes nothing', async () => {
    const s = server({ perms: '0', members: { [A]: { roles: [] } } });
    const r = await syncRoles(input(s, { people: [{ id: A, role: 'owner' }] }));
    expect(r.missing).toBe(1);
    expect(r.lines[0]).toContain('no roles given (the bot needs Manage Roles)');
    expect(r.lines[1]).toMatch(/^missing Manage Roles in server \.\.\.4444: Server Settings > Roles > "BedrockBot" > Permissions: switch on Manage Roles \(or invite the bot again with https:\/\/discord\.com\/oauth2\/authorize\?client_id=555555555555555555&.*permissions=268520448/);
    expect(s.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('a role of the same name the bot did not make is never used or changed; a made role above the bot: drag the bot higher', async () => {
    const s = server({ perms: MANAGE_ROLES, roles: [{ id: FOREIGN, name: 'bot owner', position: 2 }, { id: OWNERROLE, name: 'Bot member', position: 9 }], members: { [A]: { roles: [FOREIGN] } } });
    const state = emptySync();
    state.guilds[G] = { roles: { member: OWNERROLE }, given: [], nicks: {} };
    const r = await syncRoles(input(s, { state, people: [{ id: A, role: 'member' }, { id: B, role: 'owner' }] }));
    expect(r.lines).toContain('skipped: server ...4444 has a role "bot owner" the bot did not make, and the bot never touches it: rename that role, or !set discordOwnerRole <another name>');
    expect(r.lines).toContain('missing: in server ...4444 "BedrockBot" sits below "Bot member", so the bot cannot give it: Server Settings > Roles: drag "BedrockBot" above "Bot member"');
    expect(s.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    expect(s.members[A]!.roles).toEqual([FOREIGN]);
  });

  it('nicknames: the gamertag, never the server owner (a note), not someone above the bot; taken back when the link goes', async () => {
    const s = server({ members: { [A]: { roles: [], nick: null }, [SERVEROWNER]: { roles: [] }, [C]: { roles: [FOREIGN] } }, roles: [{ id: FOREIGN, name: 'Admins', position: 8 }] });
    const state = emptySync();
    const people = [{ id: A, role: 'member' as const, gamertag: 'Steve' }, { id: SERVEROWNER, role: 'owner' as const, gamertag: 'Boss' }, { id: C, role: 'member' as const, gamertag: 'Alex' }];
    const r = await syncRoles(input(s, { state, people, nicknames: true }));
    expect(s.members[A]!.nick).toBe('Steve');
    expect(s.members[SERVEROWNER]!.nick).toBeUndefined();
    expect(s.members[C]!.nick).toBeUndefined();
    expect(r.lines).toContain(`skipped: the nickname of the server owner (...${SERVEROWNER.slice(-4)}): Discord lets no bot change it; set it yourself`);
    expect(r.lines.some((l) => l.startsWith(`skipped: the nickname of ...${C.slice(-4)}: their top role sits above "BedrockBot"`))).toBe(true);
    expect(s.calls.some((c) => c.method === 'PATCH' && c.path.endsWith(SERVEROWNER))).toBe(false);
    await syncRoles(input(s, { state, people: [{ id: A, role: 'member' }], nicknames: true })); // the link is gone
    expect(s.members[A]!.nick).toBeNull();
    expect(state.guilds[G]!.nicks).toEqual({});
  });

  it('missing Manage Nicknames with nicknames on: a note, the roles still given; not connected, no server, two same names: one line', async () => {
    const s = server({ perms: MANAGE_ROLES, members: { [A]: { roles: [] } } });
    const r = await syncRoles(input(s, { people: [{ id: A, role: 'member', gamertag: 'Steve' }], nicknames: true }));
    expect(r.lines.some((l) => l.startsWith('missing Manage Nicknames in server ...4444: Server Settings > Roles > "BedrockBot" > Permissions: switch on Manage Nicknames'))).toBe(true);
    expect(s.members[A]!.roles.length).toBe(1);
    expect(s.members[A]!.nick).toBeUndefined();
    expect((await syncRoles(input(s, { self: null }))).lines).toEqual(['discord sync: the bot is not connected to Discord yet (!discord says when it is)']);
    expect((await syncRoles(input(s, { guilds: [] }))).lines[0]).toContain('in no server');
    expect((await syncRoles(input(s, { names: { owner: 'Crew', member: 'crew' } }))).lines[0]).toContain('give them two names');
  });
});

describe('the sync state file', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  it('kept next to the config; a broken file reads as empty; junk ids dropped', () => {
    dir = mkdtempSync(join(tmpdir(), 'bb-sync-'));
    const f = join(dir, 'discord-roles.json');
    const a = new SyncStore(f);
    a.state.guilds[G] = { roles: { owner: OWNERROLE, member: 'x' }, given: [A, 'nope'], nicks: { [A]: 'Steve' } };
    a.save();
    expect(JSON.parse(readFileSync(f, 'utf8'))).toMatchObject({ v: 1 });
    expect(new SyncStore(f).state.guilds[G]).toEqual({ roles: { owner: OWNERROLE }, given: [A], nicks: { [A]: 'Steve' } });
    expect(new SyncStore(join(dir, 'missing.json')).state).toEqual(emptySync());
  });
});
