// Who may do what (decision 0155, docs/commands.md "Who may do what"). Three roles:
//
//   owner    the `owners` of the config file (and the server console while consoleOwner is on): every command
//   member   the `members` setting: every command except settings, roles, the brake, !run, !test, !quit, !design (a paid
//            call: decision 0170) and the world commands (!fill, !empty, !clone, !structure, !undo: decision 0157)
//   guest    everyone else: the read-only commands only (GUEST_COMMANDS)
//
// The role of every command line is decided in one place, Chat.handleLine (the dispatch), whatever door the line came
// through: the game chat, a whisper, the console, the panel (the device's role), Discord (the user's role) or the
// queue (the role of whoever queued it). The role rides on the command's scope (chat/scope.ts), so a step a command
// dispatches (the obtain job's, a plan's) is checked as that command. Each command's required role is in
// COMMAND_ROLES; a guard test fails when a registered command has none.
import type { OwnerConfig, Sender } from './chat.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { currentScope } from './scope.ts';

export type Role = 'owner' | 'member' | 'guest';

const RANK: Readonly<Record<Role, number>> = { guest: 0, member: 1, owner: 2 };

/** Does `have` reach `need`? */
export function roleAllows(have: Role, need: Role): boolean {
  return RANK[have] >= RANK[need];
}

/** The lower of two roles (a device approved by a member is at most a member). */
export function lowerRole(a: Role, b: Role): Role {
  return RANK[a] <= RANK[b] ? a : b;
}

export function isRole(v: unknown): v is Role {
  return v === 'owner' || v === 'member' || v === 'guest';
}

// ---- the members list (the `members` setting) ----------------------------------------------------------------------

/** Names in `members` at most. */
export const MEMBERS_MAX = 20;
const NAME_RE = /^[A-Za-z0-9_ .-]{1,32}$/;
const XUID_RE = /^xuid:\d{1,20}$/i;

/** `Steve, Alex` / `xuid:2535...` / `none` -> `Steve, Alex` / `none` (the setting's parse; throws an Error that says what is wrong). */
export function parseMembers(raw: string): string {
  const s = raw.trim();
  if (s === '' || s.toLowerCase() === 'none') return 'none';
  const out: string[] = [];
  for (const part of s.split(',').map((p) => p.trim()).filter(Boolean)) {
    if (!NAME_RE.test(part) && !XUID_RE.test(part)) throw new Error(`members must be gamertags or xuid:<xuid> separated by commas, or none; "${part.slice(0, 40)}" is not one`);
    const v = XUID_RE.test(part) ? part.toLowerCase() : part;
    if (!out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  if (out.length > MEMBERS_MAX) throw new Error(`members holds at most ${MEMBERS_MAX} names, got ${out.length}`);
  return out.join(', ');
}

/** The entries of a `members` value. */
export function memberList(text: string): string[] {
  if (!text || text.trim().toLowerCase() === 'none') return [];
  return text.split(',').map((p) => p.trim()).filter(Boolean);
}

/** The role of whoever sent a chat line: an owner, a member (by name, case-insensitive, or `xuid:`), else a guest. */
export function roleOf(sender: Sender, owners: OwnerConfig, members: readonly string[]): Role {
  if (sender.kind === 'console') return owners.allowConsole ? 'owner' : 'guest';
  if (sender.xuid && owners.xuids.includes(sender.xuid)) return 'owner';
  const name = sender.name.toLowerCase();
  if (owners.names.some((n) => n.toLowerCase() === name)) return 'owner';
  for (const m of members) {
    if (XUID_RE.test(m) ? sender.xuid !== '' && m.slice(5) === sender.xuid : m.toLowerCase() === name) return 'member';
  }
  return 'guest';
}

// ---- what each command needs ---------------------------------------------------------------------------------------

/** A command's required role, or a rule over its arguments (`!set` shows for a member, sets for an owner). */
export type RoleRule = Role | ((args: readonly string[]) => Role);

const first = (args: readonly string[]): string => (args[0] ?? '').toLowerCase();
/** Reading is a member's, anything else an owner's (`!brake`, `!mode`). */
const readOr = (read: readonly string[]) => (args: readonly string[]): Role => (read.includes(first(args)) ? 'member' : 'owner');
/** Track B33: `!build ... instant [yes]` and `!build yes|no` (an instant build: the game's commands, decision 0157). */
export function isInstantBuild(args: readonly string[]): boolean {
  const w = args.map((a) => a.toLowerCase());
  return (w.length === 1 && (w[0] === 'yes' || w[0] === 'no')) || (w.length >= 2 && w.at(-1) === 'instant') || (w.length >= 3 && w.at(-1) === 'yes' && w.at(-2) === 'instant');
}

/** Track BD2: `!build design <name> at <place> ...` (a copy of the design saved there first: the owner's, as `!design` is). */
export function isDesignAt(args: readonly string[]): boolean {
  return (args[0] ?? '').toLowerCase() === 'design' && (args[2] ?? '').toLowerCase() === 'at';
}

/** Operator mode's world commands (decision 0157): the owner's alone. */
export const WORLD_COMMANDS: readonly string[] = ['fill', 'empty', 'clone', 'structure', 'undo'];

/**
 * Every command's required role. A member may do everything but change settings (`!set` with a value, `!mode`, the
 * `!verbose` levels, the settings a command sets on the side: `!sleep on|off` autoSleep, `!guard <radius>`
 * guardRadius, `!breed pen` chorePen), roles (the `members` setting, through `!set`), the brake, `!run`, `!test`,
 * `!quit` and the world commands (WORLD_COMMANDS). A guest only the read-only commands. A command missing here needs an owner (closed by default).
 */
export const COMMAND_ROLES: Readonly<Record<string, RoleRule>> = {
  // read-only: everyone
  help: 'guest',
  commands: 'guest',
  status: 'guest',
  pos: 'guest',
  health: 'guest',
  inv: 'guest',
  role: 'guest',
  queue: (a) => (['', 'list', 'status'].includes(first(a)) ? 'guest' : 'member'),
  trades: (a) => (first(a) === 'near' ? 'member' : 'guest'), // decision 0162: the memory is read-only; `near` walks to the villagers
  // the owner's alone
  run: 'owner',
  test: 'owner',
  quit: 'owner',
  // the world commands of operator mode (decision 0157): the game's /fill, /clone and /structure
  fill: 'owner',
  scan: 'owner', // Track SC1: !scan teleports the bot (op'd) or takes it far
  empty: 'owner',
  clone: 'owner',
  structure: 'owner',
  undo: 'owner',
  design: (a) => ((a.length === 1 && ['list', 'cost', 'presets', 'status'].includes(first(a))) || (a.length === 2 && ['versions', 'bill'].includes(first(a))) ? 'member' : 'owner'), // decision 0170: each design is a paid Claude call; its list, cost, presets and a design's versions and bill (Track DG6) and the call running (`status`, Track DG7) are read only (`!build design` and `!build preset` build: a member's)
  set: (a) => (a.length === 0 || (a.length === 1 && !isOwnerSetting(first(a))) ? 'member' : 'owner'), // an owner's setting is theirs to read too
  mode: readOr(['', 'status']),
  verbose: (a) => (a.length <= 1 ? 'member' : 'owner'),
  brake: readOr(['', 'status']),
  sleep: (a) => (first(a) === 'on' || first(a) === 'off' ? 'owner' : 'member'),
  guard: (a) => (/^\d/.test(first(a)) ? 'owner' : 'member'),
  breed: (a) => (first(a) === 'pen' ? 'owner' : 'member'),
  // decision 0158: adding, removing and listing Discord people is changing roles; the role sync changes the server's roles
  discord: (a) => (['add', 'remove', 'people', 'sync'].includes(first(a)) || (first(a) === 'commands' && ['sync', 'remove'].includes((a[1] ?? '').toLowerCase())) ? 'owner' : 'member'),
  panel: (a) => (first(a) === 'devices' || first(a) === 'revoke' ? 'owner' : 'member'), // the devices: the owner's
  mending: (a) => (first(a) === 'slot' ? 'owner' : 'member'), // the bot's gear by name a member's; any slot the owner's
  recover: 'member', // decision 0165 addendum: a member's own things only (checked by the command), an owner's anyone's
  // the rest: a member's
  build: (a) => (isInstantBuild(a) || isDesignAt(a) ? 'owner' : 'member'), // Track B33: an instant build changes the world with the game's commands; Track BD2: a design built elsewhere saves a copy (as `!design turn` saves a version)
  light: (a) => (a.some((w) => w.toLowerCase() === 'instant') ? 'owner' : 'member'), // decision 0174: torches a member's; `instant` sets them with /setblock (a world command); its `!light yes` waits only for the owner who asked
  answer: 'member', bed: 'member', boxes: 'member', brew: 'member', bring: 'member', chests: 'member', colors: 'member',
  come: 'member', compact: 'member', cook: 'member', craft: 'member', do: 'member', drop: 'member', eat: 'member',
  eggs: 'member', elytra: 'member', enchant: 'member', equip: 'member', explore: 'member', face: 'member', farm: 'member', fish: 'member', fly: 'member', follow: 'member',
  food: 'member', furnace: 'member', gather: 'member', get: 'member', goals: 'member', goto: 'member', hold: 'member', home: 'member',
  kill: 'member', land: 'member', learn: 'member', mend: 'member', milk: 'member', mine: 'member', nether: 'member',
  no: 'member', notify: 'member', offhand: 'member', overworld: 'member', pause: 'member',
  portal: 'member', put: 'member', quarry: 'member', repair: 'member', resume: 'member', rockets: 'member', say: 'member',
  select: 'member', shear: 'member', shelter: 'member', smelt: 'member', stock: 'member', stop: 'member', top: 'member', trade: 'member', tunnel: 'member',
  unload: 'member', vault: 'member', wp: 'member', yes: 'member',
};

/** The role `!name args` needs (a name not in COMMAND_ROLES: an owner). */
export function requiredRole(name: string, args: readonly string[] = []): Role {
  const r = COMMAND_ROLES[name.toLowerCase()];
  if (r === undefined) return 'owner';
  return typeof r === 'function' ? r(args) : r;
}

/** The commands a guest may use (as typed with no arguments). */
export const GUEST_COMMANDS: readonly string[] = Object.keys(COMMAND_ROLES).filter((n) => requiredRole(n) === 'guest');

/** What `have` may do, in words (`!role`). */
export function roleWords(r: Role, prefix = '!'): string {
  if (r === 'owner') return 'every command';
  if (r === 'member') return `every command except settings, roles, the brake, ${prefix}run, ${prefix}test, ${prefix}quit, ${prefix}design and the world commands (${WORLD_COMMANDS.map((c) => `${prefix}${c}`).join(', ')})`;
  return `only ${GUEST_COMMANDS.map((c) => `${prefix}${c}`).join(', ')}`;
}

/** A command line with any sign-in or link code hidden (`!panel login 123456` -> `!panel login ******`, `!link 123456`): for the events and the logs. */
export function hideSignInCode(text: string): string {
  return text.replace(/(panel\s+login\s+)\d+/gi, '$1******').replace(/((?:^|[\s!/])link\s+)\d{6}\b/gi, '$1******');
}

// ---- what names or identifies people (decision 0155 "Addendum: whose replies") ---------------------------------------

/**
 * The settings whose values name or identify people: Discord ids with their gamertags, the channels and where notes go
 * (ids), the members' gamertags. Only an owner reads them: a member's or a guest's `!set`, `!set all`, `!help settings
 * all`, the panel's state, page, stream and Help never carry them, and a change to one is answered to its sender alone.
 */
export const OWNER_SETTINGS: readonly string[] = ['discordUsers', 'discordChannels', 'discordNotes', 'members'];
const OWNER_SET = new Set(OWNER_SETTINGS.map((k) => k.toLowerCase()));
export const isOwnerSetting = (key: string): boolean => OWNER_SET.has(key.toLowerCase());
/** May `role` read the setting `key`? */
export const seesSetting = (role: Role | undefined, key: string): boolean => role === 'owner' || !isOwnerSetting(key);

/**
 * A command line as the events, the logs and the panel show it to everyone: no sign-in or link code (hideSignInCode),
 * and no value of an owner's setting or Discord person (`!set discordUsers 1234...=Steve` -> `!set discordUsers ***`,
 * `!discord add @Steve member` -> `!discord add ***`).
 */
export function hideCommandText(text: string): string {
  return hideSignInCode(text)
    .replace(/((?:^|\s)[!/]?set\s+)(\S+)\s+\S.*$/i, (m: string, head: string, key: string) => (isOwnerSetting(key) ? `${head}${key} ***` : m))
    .replace(/((?:^|\s)[!/]?discord\s+(?:add|remove)\s+)\S.*$/i, '$1***');
}

/** The role with its article, for logs: `an owner`, `a member`, `a guest`. */
export function aRole(r: Role): string {
  return r === 'owner' ? 'an owner' : `a ${r}`;
}

/** The reply to a command the sender's role does not reach: what it needs and what they can do. */
export function refusalText(prefix: string, name: string, need: Role): string {
  if (WORLD_COMMANDS.includes(name) || (name === 'build' && need === 'owner')) return `${prefix}${name}: only the bot's owner may change the world with the game's commands (${WORLD_COMMANDS.map((c) => `${prefix}${c}`).join(', ')}); ask the owner`;
  if (need === 'owner') return `${prefix}${name}: only the bot's owner may do that (settings, roles, the brake, ${prefix}run, ${prefix}test and ${prefix}quit are theirs); ask the owner`;
  return `${prefix}${name}: only the bot's owners and members may use it; you may use ${GUEST_COMMANDS.map((c) => `${prefix}${c}`).join(', ')} (an owner adds members with ${prefix}set members)`;
}

/** Why `role` may not queue `line` (`!queue add <line>`, `!queue retry`), or undefined. */
export function queuedLineRefusal(line: string, role: Role, prefix = '!'): string | undefined {
  const t = line.trim();
  const words = (t.startsWith(prefix) ? t.slice(prefix.length) : t).trim().split(/\s+/).filter(Boolean);
  const [name, ...args] = words;
  if (!name) return undefined;
  const need = requiredRole(name.replace(/^[^a-z0-9]+/i, ''), args);
  return roleAllows(role, need) ? undefined : refusalText(prefix, name.toLowerCase(), need);
}

// ---- `!role`, `!say` and the members list's wiring -------------------------------------------------------------------

/** `an owner`, `a member`, `not an owner or a member`. */
const roleName = (r: Role): string => (r === 'owner' ? 'an owner' : r === 'member' ? 'a member' : 'not an owner or a member');

/**
 * The afk task's row (tasks/registry.ts): the chat reads `members` live, and `!role` and `!say` are registered.
 *   !role [name]     what you (or that player) may do
 *   !say <text>      the bot says the text in the public chat (an owner's or a member's)
 */
export function registerRoleCommands(d: CommandDeps): void {
  const { chat } = d;
  chat.memberSource ??= () => memberList(String(d.settings.get('members')));
  chat.register({
    name: 'role',
    help: '[name] (what you, or that player, may ask of the bot: owner, member or everyone else)',
    tier: 'more',
    group: 'info',
    example: '!role',
    run: ({ args, sender, reply }) => {
      const name = args.join(' ').trim();
      if (name) {
        const r = chat.roleOf({ kind: 'player', name, xuid: '' });
        reply(`${name} is ${roleName(r)}: ${roleWords(r, chat.prefix)}`);
        return;
      }
      const r = currentScope()?.role ?? chat.roleOf(sender);
      reply(`you are ${roleName(r)}: ${roleWords(r, chat.prefix)}`);
    },
  });
  chat.register({
    name: 'say',
    help: '<text> (the bot says the text in the chat, for everyone)',
    tier: 'more',
    group: 'control',
    example: '!say dinner at the base',
    run: ({ args, reply }) => {
      const text = args.join(' ').trim();
      if (!text) {
        reply(`usage: ${chat.prefix}say <text>`);
        return;
      }
      reply(text, { level: 'quiet', to: 'chat' });
    },
  });
}
