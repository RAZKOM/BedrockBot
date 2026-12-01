// Who the Discord bot knows (decision 0158, docs/discord.md "People", "Linking a gamertag" and "Roles and nicknames in
// Discord"): pure rules and small classes, so each has its unit test; discord-bot.ts wires them to the commands.
//
//   withUser(discordUsers, id, 'member')          // the setting with that person added or changed (throws when full)
//   withoutUser(discordUsers, id)                 // ... taken out
//   const links = new LinkBook();                 // `/link <gamertag>`: a code whispered to that player in the game
//   links.start(user, 'Steve')                    // { ok, code } or { ok: false, why }
//   links.finish(user, '123456')                  // { ok, gamertag } or why not (single use, 5 min, wrong codes counted)
//   const online = new OnlinePlayers(conn);       // the players in the game now (player_list)
//   await syncRoles({ call, self, guilds, people, names, nicknames, state })  // the Discord roles and nicknames in step
//
// The sync touches only what the bot made: the roles it created (their ids kept in SYNC_FILE), given to and taken from
// the people it knows, and the nicknames it set. A role of the same name the bot did not make is never used; the server
// owner's nickname is never changed (Discord refuses it to every bot).
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Role } from '../../chat/roles.ts';
import { stripFormatting } from '../../chat/text.ts';
import { SettingError } from '../../config/settings.ts';
import type { Logger } from '../../log.ts';
import { code6, CODE_MS, LOCK_MS, Tries, WRONG_WINDOW_MS } from '../panel/devices.ts';
import { IDS_MAX, inviteUrl, MANAGE_NICKNAMES, MANAGE_ROLES, parseUserList, SNOWFLAKE_RE } from './discord-access.ts';
import type { RestResult } from './discord-rest.ts';
import { channelPermissions } from './discord-setup.ts';

/** `...1234`: all any output shows of an id. */
export const last4 = (id: string): string => `...${id.slice(-4)}`;
/** A gamertag as the log shows it (`S***`): members read the panel's log, which must not tie a Discord person to a player. */
export const maskTag = (name: string): string => `${name.slice(0, 1)}***`;

// ---- the discordUsers setting --------------------------------------------------------------------------------------

/** The entries of a `discordUsers` value: each id with its `=<as>` ('' for a bare id: an owner). */
export function userEntries(text: string): { id: string; as: string }[] {
  if (!text || text.trim().toLowerCase() === 'none') return [];
  const out: { id: string; as: string }[] = [];
  for (const part of text.split(',')) {
    const eq = part.indexOf('=');
    const id = (eq < 0 ? part : part.slice(0, eq)).trim();
    if (SNOWFLAKE_RE.test(id)) out.push({ id, as: eq < 0 ? '' : part.slice(eq + 1).trim() });
  }
  return out;
}

/** `discordUsers` with `id` added as `as` (`owner`, `member` or a gamertag), or its entry changed. Throws SettingError (a full list, a bad gamertag). */
export function withUser(text: string, id: string, as: string): string {
  const list = userEntries(text).filter((e) => e.id !== id);
  if (list.length >= IDS_MAX) throw new SettingError(`the bot knows ${IDS_MAX} Discord people already, the most it keeps: take one out first (!discord remove <who>)`);
  return parseUserList([...list.map((e) => (e.as ? `${e.id}=${e.as}` : e.id)), `${id}=${as}`].join(','));
}

/** `discordUsers` without `id` (`none` when it was the last). */
export function withoutUser(text: string, id: string): string {
  const list = userEntries(text).filter((e) => e.id !== id);
  return list.length ? parseUserList(list.map((e) => (e.as ? `${e.id}=${e.as}` : e.id)).join(',')) : 'none';
}

/** `owner`, `member` or a gamertag as typed after `!discord add <who>` (default member); undefined: not one. */
export function asWord(word: string | undefined): string | undefined {
  const w = (word ?? '').trim();
  if (w === '') return 'member';
  if (/^(owner|member)s?$/i.test(w)) return w.toLowerCase().replace(/s$/, '');
  return /^[A-Za-z][A-Za-z0-9_ .-]{0,31}$/.test(w) ? w : undefined;
}

/** `an owner`, `a member`, `not an owner or a member`. */
export const roleText = (r: Role): string => (r === 'owner' ? 'an owner' : r === 'member' ? 'a member' : 'not an owner or a member');

// ---- linking a Discord account to a gamertag ---------------------------------------------------------------------------

/** Link codes whispered in all per WRONG_WINDOW_MS (a stranger may not flood the game with whispers). */
export const LINK_MAX = 5;

export interface LinkPending {
  user: string;
  gamertag: string;
  code: string;
  expiresAt: number;
}

/**
 * The link codes (the panel's sign-in rules: 6 digits, single use, 5 minutes, wrong codes counted per Discord user and
 * in all, panel/devices.ts Tries). One code waits per Discord user (a new `/link` replaces it) and one per gamertag.
 */
export class LinkBook {
  private readonly pending = new Map<string, LinkPending>();
  readonly tries: Tries;
  private sent: number[] = [];
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.tries = new Tries(() => this.now());
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, p] of this.pending) if (t >= p.expiresAt) this.pending.delete(k);
  }

  /** The link that waits for `user`, if any. */
  waiting(user: string): LinkPending | undefined {
    this.sweep();
    return this.pending.get(user);
  }

  /** A new code for `user` to prove they are `gamertag` (the in-game spelling), or why not. */
  start(user: string, gamertag: string): { ok: true; code: string } | { ok: false; why: string } {
    this.sweep();
    const locked = this.tries.locked(`discord:${user}`);
    if (locked) return { ok: false, why: locked };
    const t = this.now();
    const other = [...this.pending.values()].find((p) => p.user !== user && p.gamertag.toLowerCase() === gamertag.toLowerCase());
    if (other) return { ok: false, why: `a link to ${gamertag} waits already: try again in ${Math.max(1, Math.ceil((other.expiresAt - t) / 60_000))} min` };
    this.sent = this.sent.filter((x) => t - x < WRONG_WINDOW_MS);
    if (this.sent.length >= LINK_MAX) return { ok: false, why: `too many link codes were sent lately (${LINK_MAX} in ${WRONG_WINDOW_MS / 60_000} min): try again in a few minutes` };
    this.sent.push(t);
    const code = code6();
    this.pending.set(user, { user, gamertag, code, expiresAt: t + CODE_MS });
    return { ok: true, code };
  }

  /** `user` typed `code`: the gamertag it links (the code is used up), or why not. A wrong code counts against them and everyone. */
  finish(user: string, code: string): { ok: true; gamertag: string } | { ok: false; why: string } {
    const source = `discord:${user}`;
    const locked = this.tries.locked(source);
    if (locked) return { ok: false, why: locked };
    const p = this.waiting(user);
    if (!p) return { ok: false, why: 'no link waits for you (a code works 5 minutes, once): /link <your gamertag> first' };
    if (code.trim() !== p.code) {
      this.tries.fail(source);
      return { ok: false, why: `wrong code: type the 6 digits the bot whispered to ${p.gamertag} in the game` };
    }
    this.pending.delete(user);
    return { ok: true, gamertag: p.gamertag };
  }
}

/** The lock a wrong-code burst gives (for the docs and the tests). */
export const LINK_LOCK_MS = LOCK_MS;

// ---- who is in the game ------------------------------------------------------------------------------------------------

interface PacketSource {
  on(name: string, fn: (p: Record<string, unknown>) => void): () => void;
}

/** The players in the game now, from the server's player_list (add and remove records); cleared on a new session. */
export class OnlinePlayers {
  private readonly byUuid = new Map<string, string>();
  private readonly offs: (() => void)[] = [];

  constructor(source: PacketSource) {
    this.offs.push(
      source.on('player_list', (p) => {
        const recs = (p.records as { records?: unknown[] } | unknown[] | undefined) ?? [];
        const list = Array.isArray(recs) ? recs : (recs.records ?? []);
        const outer = Array.isArray(recs) ? undefined : (recs as { type?: unknown }).type; // the packet's own add|remove
        for (const r of list as Record<string, unknown>[]) {
          const uuid = typeof r.uuid === 'string' ? r.uuid : undefined;
          if (!uuid) continue;
          const type = r.type ?? outer;
          if (type === 'add' && typeof r.username === 'string') this.byUuid.set(uuid, stripFormatting(r.username));
          else if (type === 'remove') this.byUuid.delete(uuid);
        }
      }),
      source.on('start_game', () => this.byUuid.clear()),
    );
  }

  names(): string[] {
    return [...this.byUuid.values()];
  }

  /** The in-game spelling of a player named `name` (case-insensitive), if they are in the game. */
  find(name: string): string | undefined {
    const n = name.trim().toLowerCase();
    return this.names().find((x) => x.toLowerCase() === n);
  }

  dispose(): void {
    for (const o of this.offs.splice(0)) o();
  }
}

// ---- the Discord roles and nicknames ---------------------------------------------------------------------------------

/** What the sync made and did, per server, next to config.json (not a secret: server, role and user ids). */
export const SYNC_FILE = 'discord-roles.json';

export interface GuildSync {
  /** The roles the bot made: their ids. */
  roles: { owner?: string; member?: string };
  /** The people the bot gave one of its roles to. */
  given: string[];
  /** The nicknames the bot set: user id -> nickname. */
  nicks: Record<string, string>;
}

export interface SyncState {
  v: 1;
  guilds: Record<string, GuildSync>;
}

export const emptySync = (): SyncState => ({ v: 1, guilds: {} });

/** The sync's state file (memory only without one). */
export class SyncStore {
  readonly file: string | undefined;
  state: SyncState;
  private readonly log: Logger | undefined;

  constructor(file: string | undefined, log?: Logger) {
    this.file = file;
    this.log = log;
    this.state = this.load();
  }

  private load(): SyncState {
    if (!this.file || !existsSync(this.file)) return emptySync();
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<SyncState>;
      const out = emptySync();
      for (const [g, v] of Object.entries(j.guilds ?? {})) {
        if (!SNOWFLAKE_RE.test(g) || !v || typeof v !== 'object') continue;
        const roles: GuildSync['roles'] = {};
        for (const k of ['owner', 'member'] as const) if (typeof v.roles?.[k] === 'string' && SNOWFLAKE_RE.test(v.roles[k])) roles[k] = v.roles[k];
        out.guilds[g] = { roles, given: Array.isArray(v.given) ? v.given.filter((u) => typeof u === 'string' && SNOWFLAKE_RE.test(u)) : [], nicks: typeof v.nicks === 'object' && v.nicks ? Object.fromEntries(Object.entries(v.nicks).filter(([u, n]) => SNOWFLAKE_RE.test(u) && typeof n === 'string')) : {} };
      }
      return out;
    } catch {
      return emptySync(); // a broken file: the bot knows of no role it made (it makes them again, never touching others)
    }
  }

  save(): void {
    if (!this.file) return;
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.state, null, 1)}\n`);
      renameSync(tmp, this.file);
    } catch (e) {
      this.log?.warn(`discord bot: ${SYNC_FILE} not written (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}

export interface SyncPerson {
  id: string;
  role: Role;
  /** The gamertag the person is linked to (`<id>=<gamertag>`): the nickname. */
  gamertag?: string | undefined;
}

export interface SyncInput {
  call(method: string, path: string, body?: unknown): Promise<RestResult>;
  /** The bot's user id (READY). */
  self: string | null;
  /** The servers the bot is in (READY), null before it. */
  guilds: readonly string[] | null;
  people: readonly SyncPerson[];
  /** The role names (`none`: that role is not given). */
  names: { owner: string; member: string };
  nicknames: boolean;
  state: SyncState;
  /** The application id, for the invite link with the two permissions. */
  app?: string | undefined;
}

export interface SyncResult {
  /** The summary per server first, then what is missing (`missing ...`) and what was left alone (`skipped ...`). */
  lines: string[];
  /** Lines that need the owner (a permission, the role order). */
  missing: number;
  /** Changes made (roles made or renamed, given, taken away, nicknames). */
  changed: number;
}

interface GuildRole {
  id: string;
  name: string;
  position: number;
  permissions: string;
  managed?: boolean;
  tags?: { bot_id?: string };
}

const KINDS = ['owner', 'member'] as const;

/** Run the sync once over every server the bot is in (decision 0158). Never throws; the state is changed in place. */
export async function syncRoles(i: SyncInput): Promise<SyncResult> {
  const lines: string[] = [];
  const notes: string[] = [];
  let missing = 0;
  let changed = 0;
  if (!i.self || i.guilds === null) return { lines: ['discord sync: the bot is not connected to Discord yet (!discord says when it is)'], missing: 1, changed: 0 };
  if (!i.guilds.length) return { lines: ['discord sync: the bot is in no server: invite it to yours (!discord setup prints the link)'], missing: 1, changed: 0 };
  if (i.names.owner !== 'none' && i.names.owner.toLowerCase() === i.names.member.toLowerCase()) return { lines: [`discord sync: discordOwnerRole and discordMemberRole are both "${i.names.owner}": give them two names`], missing: 1, changed: 0 };
  const invite = inviteUrl(i.app, MANAGE_ROLES | (i.nicknames ? MANAGE_NICKNAMES : 0n));
  for (const g of i.guilds) {
    const where = `server ${last4(g)}`;
    const gr = await i.call('GET', `/guilds/${g}`);
    const me = gr.ok ? await i.call('GET', `/guilds/${g}/members/${i.self}`) : gr;
    if (!gr.ok || !me.ok) {
      lines.push(`discord sync: ${where}: the bot could not read that server: !discord setup says what is missing`);
      missing++;
      continue;
    }
    const gb = (gr.body ?? {}) as { owner_id?: unknown; roles?: unknown };
    const ownerId = typeof gb.owner_id === 'string' ? gb.owner_id : undefined;
    const roles = (Array.isArray(gb.roles) ? gb.roles : []).filter((r): r is GuildRole => typeof (r as GuildRole)?.id === 'string').map((r) => ({ ...r, name: typeof r.name === 'string' ? r.name : '', position: typeof r.position === 'number' ? r.position : 0, permissions: typeof r.permissions === 'string' ? r.permissions : '0' }));
    const byId = new Map(roles.map((r) => [r.id, r]));
    const myRoles = ((me.body as { roles?: unknown } | undefined)?.roles ?? []) as string[];
    const perms = channelPermissions({ guildId: g, ownerId, roles, memberId: i.self, memberRoles: myRoles, overwrites: [] });
    const top = (ids: readonly string[]): number => Math.max(0, ...ids.map((r) => byId.get(r)?.position ?? 0));
    const botTop = top(myRoles);
    const botRole = roles.find((r) => r.managed && r.tags?.bot_id === i.self) ?? roles.filter((r) => myRoles.includes(r.id)).sort((a, b) => b.position - a.position)[0];
    const botName = botRole?.name ? `"${botRole.name}"` : "the bot's role";
    const st = (i.state.guilds[g] ??= { roles: {}, given: [], nicks: {} });
    const canRoles = (perms & MANAGE_ROLES) !== 0n;
    const canNicks = (perms & MANAGE_NICKNAMES) !== 0n;
    const done = { made: 0, renamed: 0, gave: 0, took: 0, nicks: 0, away: 0 };
    // the roles the bot made, made when missing; a role of the same name it did not make is never touched
    const usable: { owner?: string; member?: string } = {};
    if (!canRoles) {
      notes.push(`missing Manage Roles in ${where}: Server Settings > Roles > ${botName} > Permissions: switch on Manage Roles (or invite the bot again with ${invite})`);
      missing++;
    } else {
      for (const kind of KINDS) {
        const want = i.names[kind];
        const key = kind === 'owner' ? 'discordOwnerRole' : 'discordMemberRole';
        let mine = st.roles[kind] ? byId.get(st.roles[kind]) : undefined;
        if (want === 'none') continue;
        if (!mine) {
          delete st.roles[kind];
          const foreign = roles.find((r) => r.name.toLowerCase() === want.toLowerCase());
          if (foreign) {
            notes.push(`skipped: ${where} has a role "${foreign.name}" the bot did not make, and the bot never touches it: rename that role, or !set ${key} <another name>`);
            missing++;
            continue;
          }
          const r = await i.call('POST', `/guilds/${g}/roles`, { name: want, permissions: '0', hoist: false, mentionable: false });
          const id = r.ok ? (r.body as { id?: unknown } | undefined)?.id : undefined;
          if (typeof id !== 'string') {
            notes.push(`missing: the role "${want}" could not be made in ${where}: check that the bot has Manage Roles there, then !discord sync`);
            missing++;
            continue;
          }
          st.roles[kind] = id;
          done.made++;
          usable[kind] = id; // a new role is put at the bottom, below the bot's own
          continue;
        }
        if (mine.name !== want) {
          const r = await i.call('PATCH', `/guilds/${g}/roles/${mine.id}`, { name: want });
          if (r.ok) {
            done.renamed++;
            mine = { ...mine, name: want };
          }
        }
        if (mine.position >= botTop) {
          notes.push(`missing: in ${where} ${botName} sits below "${mine.name}", so the bot cannot give it: Server Settings > Roles: drag ${botName} above "${mine.name}"`);
          missing++;
          continue;
        }
        usable[kind] = mine.id;
      }
    }
    if (i.nicknames && !canNicks) {
      notes.push(`missing Manage Nicknames in ${where}: Server Settings > Roles > ${botName} > Permissions: switch on Manage Nicknames (or invite the bot again with ${invite})`);
      missing++;
    }
    // each person: the role of their bot role, the other taken away; their nickname
    const people = new Map(i.people.map((p) => [p.id, p]));
    const touch = [...new Set([...people.keys(), ...st.given, ...Object.keys(st.nicks)])];
    const given = new Set(st.given);
    for (const id of touch) {
      const p = people.get(id);
      const m = await i.call('GET', `/guilds/${g}/members/${id}`);
      if (!m.ok) {
        if (m.status === 404) {
          given.delete(id);
          delete st.nicks[id];
          if (p) done.away++;
        }
        continue;
      }
      const mb = (m.body ?? {}) as { roles?: unknown; nick?: unknown };
      const has = Array.isArray(mb.roles) ? (mb.roles as string[]) : [];
      const holds = new Set(has);
      const want = p && p.role !== 'guest' ? p.role : undefined;
      for (const kind of KINDS) {
        const rid = usable[kind];
        if (!rid) continue;
        const on = holds.has(rid);
        if (want === kind && !on) {
          const r = await i.call('PUT', `/guilds/${g}/members/${id}/roles/${rid}`);
          if (r.ok) {
            done.gave++;
            holds.add(rid);
          }
        } else if (want !== kind && on) {
          const r = await i.call('DELETE', `/guilds/${g}/members/${id}/roles/${rid}`);
          if (r.ok) {
            done.took++;
            holds.delete(rid);
          }
        }
      }
      // remembered while they hold a role the bot made (so it is taken away once they are no longer known)
      if (KINDS.some((k) => st.roles[k] && holds.has(st.roles[k]))) given.add(id);
      else given.delete(id);
      if (!i.nicknames || !canNicks) continue;
      const nick = typeof mb.nick === 'string' ? mb.nick : null;
      const tag = p?.gamertag;
      if (tag && nick !== tag) {
        if (id === ownerId) {
          notes.push(`skipped: the nickname of the server owner (${last4(id)}): Discord lets no bot change it; set it yourself`);
          continue;
        }
        if (top(has) >= botTop) {
          notes.push(`skipped: the nickname of ${last4(id)}: their top role sits above ${botName}: Server Settings > Roles: drag ${botName} higher`);
          missing++;
          continue;
        }
        const r = await i.call('PATCH', `/guilds/${g}/members/${id}`, { nick: tag });
        if (r.ok) {
          st.nicks[id] = tag;
          done.nicks++;
        }
      } else if (!tag && st.nicks[id] !== undefined) {
        // a nickname the bot set for a link that is gone: taken back, only while it is still the one the bot set
        if (nick === st.nicks[id] && id !== ownerId && top(has) < botTop) {
          const r = await i.call('PATCH', `/guilds/${g}/members/${id}`, { nick: null });
          if (r.ok) done.nicks++;
        }
        delete st.nicks[id];
      }
    }
    st.given = [...given];
    changed += done.made + done.renamed + done.gave + done.took + done.nicks;
    const roleNames = KINDS.filter((k) => usable[k]).map((k) => i.names[k]);
    const parts = [
      canRoles ? `roles ${roleNames.length ? roleNames.join(', ') : 'none'}${done.made ? ` (made ${done.made})` : ''}${done.renamed ? ` (renamed ${done.renamed})` : ''}` : 'no roles given (the bot needs Manage Roles)',
      `gave ${done.gave}, took ${done.took} away`,
      ...(i.nicknames ? [`${done.nicks} nickname${done.nicks === 1 ? '' : 's'} set`] : []),
      ...(done.away ? [`${done.away} not in that server`] : []),
    ];
    lines.push(`discord sync: ${where}: ${parts.join('; ')}`);
  }
  return { lines: [...lines, ...notes], missing, changed };
}
