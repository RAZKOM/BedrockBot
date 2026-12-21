// Command tiers, the help formats and the next-step hints (docs/ux.md, decision 0034).
//
//   !help              the front-door commands by group, one phrase each (at most 4 messages: 13 front-door commands)
//   !help all          every command by group, names only (at most 4 messages); `!commands` too
//   !help <command>    syntax, description, example, the "also on its own" line
//   !help settings     the settings by group with their values, the mode first
//
// Every command carries `tier` / `group` / `example` / `auto` on its CommandDef (chat.ts); a command
// registered without them is `more` in the `control` group, unless its name is in FRONT_DOOR (the
// "needs walking" stubs register only name and help).
import { formatSettingValue, SETTING_KEYS, type SettingKey } from '../config/settings.ts';
import type { CommandDef, CommandGroup, CommandTier } from './chat.ts';
import { cutWords } from '../core/style.ts';

/**
 * The front door: what `!help` shows. After the wave-9 merge `build`, `explore`
 * and `unload` join it (tag their CommandDef `tier: 'front'` and add them here).
 */
export const FRONT_DOOR: readonly string[] = ['come', 'follow', 'stop', 'home', 'get', 'bring', 'guard', 'build', 'unload', 'explore', 'status', 'do', 'help']; // merge: + build, unload, explore; + bring; fly was here and moved to `more` (come and goto fly on their own)

export const GROUP_ORDER: readonly CommandGroup[] = ['go', 'work', 'fight', 'home', 'control', 'info'];

/**
 * Behaviours: what the bot does by itself (its `auto` line says when), typeable to make it happen now or to set it up.
 * `!help all` lists them under their own heading, after what an owner asks for (docs/ux.md "What !help shows").
 */
export const BY_ITSELF: readonly string[] = ['shelter', 'sleep', 'eat', 'equip', 'hold', 'select', 'offhand', 'cook', 'compact', 'furnace', 'bed', 'elytra', 'repair', 'rockets', 'mend', 'milk', 'chests'];
/** Tools for testing and checking the bot, not jobs: the last heading of `!help all`. */
export const TOOLS: readonly string[] = ['test', 'colors', 'quit', 'pos', 'boxes', 'portal'];

/** `ask`: what an owner asks for; `self`: a behaviour (BY_ITSELF); `tool`: testing and checks (TOOLS). */
export type CommandKind = 'ask' | 'self' | 'tool';
export const kindOf = (name: string): CommandKind => (BY_ITSELF.includes(name) ? 'self' : TOOLS.includes(name) ? 'tool' : 'ask');
/** The headings of `!help all` for the two lists. */
export const KIND_HEADING: Readonly<Record<Exclude<CommandKind, 'ask'>, string>> = { self: 'I do these by myself; you can also ask', tool: 'for testing and checks' };

export interface CommandInfo {
  name: string;
  tier: CommandTier;
  group: CommandGroup;
  /** What an owner asks for, a behaviour, or a tool (BY_ITSELF, TOOLS). */
  kind?: CommandKind;
  /** The registered help, unchanged. */
  help: string;
  /** The arguments part of help (`<item> [n] | stop | status`), may be empty. */
  syntax: string;
  /** The description (help's last parenthesis), or the whole help when it has none. */
  phrase: string;
  example?: string;
  auto?: string;
}

/** `<a> [b] (does this)` -> syntax `<a> [b]`, phrase `does this` (the last top-level parenthesis ending the text). */
export function splitHelp(help: string): { syntax: string; phrase: string } {
  const t = help.trim();
  if (!t.endsWith(')')) return { syntax: t, phrase: '' };
  let depth = 0;
  for (let i = t.length - 1; i >= 0; i--) {
    const c = t[i];
    if (c === ')') depth++;
    else if (c === '(') {
      depth--;
      if (depth === 0) return { syntax: t.slice(0, i).trim(), phrase: t.slice(i + 1, -1).trim() };
    }
  }
  return { syntax: t, phrase: '' };
}

export function commandInfo(def: Pick<CommandDef, 'name' | 'help' | 'tier' | 'group' | 'example' | 'auto'>): CommandInfo {
  const name = def.name.toLowerCase();
  const { syntax, phrase } = splitHelp(def.help);
  return {
    name,
    tier: def.tier ?? (FRONT_DOOR.includes(name) ? 'front' : 'more'),
    group: def.group ?? 'control',
    kind: kindOf(name),
    help: def.help,
    syntax,
    phrase: phrase || syntax,
    ...(def.example ? { example: def.example } : {}),
    ...(def.auto ? { auto: def.auto } : {}),
  };
}

/** What `!help settings` reads (the afk task's RuntimeSettings, and the current mode line from modes.ts). */
export interface HelpSettings {
  get(key: SettingKey): boolean | number | string;
  /** `careful` / `normal` / `bold` / `custom (...)`. */
  mode?: () => string;
  /** Whether the asker may read this setting (roles.ts seesSetting); absent: every one. */
  shows?: (key: SettingKey) => boolean;
}

/**
 * Settings by group for `!help settings`, `!set` and the panel. EVERY setting belongs to a group here: a
 * unit test (test/unit/chat/style.test.ts) fails for a key in no group, so a new setting is placed when it
 * is added (an ungrouped key would land in a catch-all `other` blob, which is what this list prevents).
 */
export const SETTING_GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ['safety', ['fleeHealth', 'guardRadius', 'guardReach', 'guardWhileWalking', 'avoidMobRadius', 'avoidSpawnerRadius', 'protectRadius', 'autoSleep', 'longFalls', 'fallMargin', 'clutch', 'clutchMaxDrop']],
  ['mobs', ['mobReflex', 'fleeFly', 'sealIn', 'mobDodge', 'mobBow', 'hostileFallHp', 'nightShell', 'smeltShell', 'workGuard', 'creeperRise', 'workArchers']], // docs/pve.md, decision 0079; hostileFallHp; nightShell (decision 0098); smeltShell (decision 0100); workGuard, creeperRise (decision 0119); workArchers (decision 0120); mobBow (decision 0172)
  ['walking', ['allowBreak', 'allowPlace', 'closeDoors', 'closeTrapdoors', 'ironDoors', 'sprint', 'followDistance', 'plannerThreads', 'digPenalty', 'digWay', 'detourFallHp', 'portalRadius', 'coarseMin']], // detourFallHp (decision 0070, F23)
  ['work', ['mineMode', 'mineSeenOnly', 'mineDirect', 'mineTunnelLen', 'mineBranchY', 'exploreRadius', 'useBoneMeal', 'farmRoute', 'quarryKeepStone', 'dropStone', 'keepMobGear', 'toolWearLimit', 'mendAt', 'mendOnTheWay', 'fightOrbs', 'mendPost', 'autoMend', 'mendTrips', 'mendNether', 'netherEnderSpares', 'obsidianFromLava', 'throwawayMin', 'buildScaffold', 'buildColumnMax', 'buildBurst', 'buildResume', 'buildScaffoldKeep', 'buildWalkways', 'buildRise', 'buildInstantRate', 'buildInstantInFlight', 'craftReserve', 'deathReturn', 'jobDusk', 'jobMorning', 'morningWay', 'shellBlocks']], // deathReturn (decision 0101); jobDusk, shellBlocks (decision 0104); jobMorning (decision 0111); morningWay (decision 0117); mendPost, autoMend, fightOrbs, mendTrips (decision 0110); buildColumnMax, buildBurst, buildResume (decision 0128); keepMobGear (decision 0137); farmRoute (decision 0142); buildScaffoldKeep (decision 0160); buildWalkways (decision 0169); buildRise (decision 0171); buildInstantRate (decision 0157 addendum, Track B33); buildInstantInFlight (Track CB1); obsidianFromLava (Track NP1)
  ['food', ['autoFood', 'cookFurnace', 'smeltCookers', 'smelterKeep', 'farmFood', 'foodFish', 'foodMin', 'foodLeave', 'foodStock', 'autoBreed', 'chorePen', 'foodReserve', 'seedReserve', 'milkKeep', 'autoMilk', 'milkCraft', 'milkRange', 'autoEggs']], // smeltCookers, smelterKeep (Track SM2); the milk on hand (decision 0096); milkRange; foodStock (decision 0139); autoEggs (Track FD2)
  ['home', ['stashChest', 'stashShulker', 'stashEnder', 'autoVault', 'vaultKit', 'vaultMendingElytra', 'silkByTable', 'silkRollLevels', 'keepBoxName', 'homeChestRadius', 'homeChestWalk', 'autoUnload', 'compactOnUnload', 'getSuggestsBring']], // silkByTable, silkRollLevels (Track ST1)
  ['flight', ['autoFly', 'flyMin', 'flyClearance', 'flyCruise', 'flyGoArounds', 'fireworksMin', 'fireworksKeep', 'autoRockets', 'elytraSpare', 'autoElytra', 'autoRepair', 'repairSpares', 'flyTakeoffRun', 'flyRetryBlocks', 'flyMaxClimb', 'flyMargin', 'flyLandSearch', 'flyLandProbes', 'flyHoldS', 'flyHeadroom', 'flyOverhangDepth', 'flySneakLand', 'flyLedgeTakeoff', 'flyVerticalTakeoff', 'glideDown', 'glideDownMinDrop', 'glideDownMinDistance', 'flyHighCruise', 'flyDescent', 'flyLandStyle', 'flyRoute', 'flyCorridor', 'flyCave', 'flyCaveExit', 'flyLearned', 'flyLearnedEntry', 'flyCaveEntry', 'flyCaveHop', 'flyCaveWindows', 'flyKitBurn', 'flyLandOver', 'flyWayDown', 'flyLandMobs', 'flyRecheckBlocks', 'flyPreferRatio', 'flySiteSearch']],
  ['chat', ['nlConfirm', 'chatColor', 'chatLines', 'chatVia', 'lastWelcomed']],
  ['messages', ['replyTo', 'verboseChat', 'verboseWhisper', 'verboseDiscord', 'verbosePanel', 'verboseConsole', 'verboseLog', 'verboseTopics']], // decision 0151: levels per channel, !verbose
  ['system', ['nudgeInterval', 'eventsDays', 'eventsMaxMb', 'notify', 'notifyDiscord', 'discordBot', 'discordUsers', 'discordChannels', 'discordNotes', 'discordText', 'discordSync', 'discordOwnerRole', 'discordMemberRole', 'discordNicknames', 'askOwner', 'askWaitS', 'stallMinutes', 'brake', 'retryMax', 'resumeTyped']], // away mode (decision 0116); notifyDiscord; the discord* rows; discordText; decision 0152: stallMinutes, brake; decision 0153: retryMax, resumeTyped; decision 0158: discordSync and its three
  ['test', ['testMode', 'testKit']], // decision 0075
  ['access', ['members', 'panelTokenLogin']], // decision 0155: roles, the panel's token link
  ['deaths', ['deathNotice', 'recover', 'recoverTeleport']], // decision 0165: an owner's or member's death; recover, recoverTeleport (its addendum)
];

/**
 * The settings `!set` and `!help settings` show first: the ones an owner may want to change (docs/commands.md "Settings
 * a newcomer sees"). Every other setting is listed by `!set all` and `!help settings all`; a setting needs no row here.
 */
export const FIRST_SETTINGS: readonly SettingKey[] = [
  'fleeHealth', // when it runs from a fight
  'guardRadius', // how far from home it fights
  'protectRadius', // the base it never digs into
  'allowBreak', // walks may dig through what is in the way
  'allowPlace', // walks may build up with throwaway blocks
  'autoSleep', // to bed at night
  'autoFood', // hunts when its food runs low
  'foodMin', // how much food it keeps
  'autoUnload', // puts its things in the home chests
  'autoFly', // flies long trips with the elytra
  'flyMin', // how far a trip is before it flies
  'deathReturn', // goes back for its things after a death
  'replyTo', // replies whispered or in the chat
  'verboseChat', // how much it says in the public chat
  'chatColor', // coloured replies
];

/** [group, keys] for every setting key that exists (unknown names dropped, the rest in `other`). `only`: just these keys. */
/** settingGroups with only the settings `s` shows (an owner's settings for an owner alone). */
export const shownGroups = (s: HelpSettings, only?: readonly SettingKey[]): [string, SettingKey[]][] =>
  settingGroups(only).map(([g, ks]): [string, SettingKey[]] => [g, ks.filter((k) => s.shows?.(k) ?? true)]).filter(([, ks]) => ks.length > 0);

export function settingGroups(only?: readonly SettingKey[]): [string, SettingKey[]][] {
  if (only) return settingGroups().map(([g, ks]) => [g, ks.filter((k) => only.includes(k))] as [string, SettingKey[]]).filter(([, ks]) => ks.length > 0);
  const known = new Set<string>(SETTING_KEYS);
  const used = new Set<string>();
  const out: [string, SettingKey[]][] = [];
  for (const [g, keys] of SETTING_GROUPS) {
    const ks = keys.filter((k) => known.has(k)) as SettingKey[];
    ks.forEach((k) => used.add(k));
    if (ks.length) out.push([g, ks]);
  }
  const rest = SETTING_KEYS.filter((k) => !used.has(k));
  if (rest.length) out.push(['other', rest]);
  return out;
}

/** Pack `parts` into lines of at most `max` characters; each line starts with `first` / `next`. */
export function pack(parts: readonly string[], max: number, first = '', next = '', sep = '; '): string[] {
  const lines: string[] = [];
  let cur = first;
  let fresh = true;
  for (const p of parts) {
    const add = fresh ? p : `${sep}${p}`;
    if (!fresh && cur.length + add.length > max) {
      lines.push(cur);
      cur = `${next}${p}`;
    } else {
      cur += add;
    }
    fresh = false;
  }
  if (!fresh || lines.length === 0) lines.push(cur);
  return lines.map((l) => cutWords(l, max));
}

export function byGroup(infos: readonly CommandInfo[]): [CommandGroup, CommandInfo[]][] {
  const out: [CommandGroup, CommandInfo[]][] = [];
  for (const g of GROUP_ORDER) {
    const list = infos.filter((c) => c.group === g);
    if (list.length) out.push([g, list]);
  }
  return out;
}

export interface HelpOptions {
  prefix?: string;
  /** One chat message (Chat.maxReplyLength). Default 256. */
  maxLength?: number;
  settings?: HelpSettings | undefined;
}

/** The last line of `!help`: the way to the rest, and the panel with its sign-in (in the game or by Discord: decision 0158). */
export const FOOTER = (p: string, mode: boolean): string => `more: ${mode ? `${p}mode careful|normal|bold, ` : ''}${p}help settings, ${p}panel (on a phone: sign in from the game or Discord), ${p}help all, ${p}help <command>`;

/** `!help`: the front door by group, one phrase each; the last line names `!help all` and `!help <command>`. At most 3 messages. */
export function frontHelp(infos: readonly CommandInfo[], o: HelpOptions = {}): string[] {
  const p = o.prefix ?? '!';
  const max = o.maxLength ?? 256;
  const front = infos.filter((c) => c.tier === 'front');
  const groups = byGroup(front);
  const footer = FOOTER(p, infos.some((c) => c.name === 'mode'));
  // the full form, then without phrases when the front door outgrows three messages (more front commands after a merge)
  const forms: ((c: CommandInfo) => string)[] = [(c) => `${p}${c.name} (${c.phrase})`, (c) => `${p}${c.name}`];
  let lines: string[] = [];
  for (const form of forms) {
    const parts = groups.map(([g, list]) => `${g}: ${list.map(form).join(', ')}`);
    const body = pack(parts, max, 'front door: ', '', ' | ');
    if (body.length <= 2) return [...body, footer]; // the footer on a line of its own
    lines = pack([...parts, footer], max, 'front door: ', '', ' | ');
    if (lines.length <= 4) break;
  }
  // never more than 3: the footer (the way to the rest) is kept as the last line
  return lines.length <= 4 ? lines : [...lines.slice(0, 3), footer];
}

/** The commands of one kind: what an owner asks for by group, then the behaviours, then the tools (help.ts BY_ITSELF, TOOLS). */
export function byKind(infos: readonly CommandInfo[]): { ask: CommandInfo[]; self: CommandInfo[]; tool: CommandInfo[] } {
  const k = (c: CommandInfo): CommandKind => c.kind ?? kindOf(c.name);
  return { ask: infos.filter((c) => k(c) === 'ask'), self: infos.filter((c) => k(c) === 'self'), tool: infos.filter((c) => k(c) === 'tool') };
}

/**
 * `!help all` / `!commands`: every command, names only: what an owner asks for by group (front-door names first in each
 * group), then the behaviours under their own heading, then the tools. At most 4 messages.
 */
export function allHelp(infos: readonly CommandInfo[], o: HelpOptions = {}): string[] {
  const p = o.prefix ?? '!';
  const max = o.maxLength ?? 256;
  const kinds = byKind(infos);
  const parts = byGroup(kinds.ask).map(([g, list]) => {
    const sorted = [...list].sort((a, b) => (a.tier === b.tier ? 0 : a.tier === 'front' ? -1 : 1));
    return `${g}: ${sorted.map((c) => c.name).join(' ')}`;
  });
  for (const kind of ['self', 'tool'] as const) if (kinds[kind].length) parts.push(`${KIND_HEADING[kind]}: ${kinds[kind].map((c) => c.name).join(' ')}`);
  const lines = pack(parts, max, `all commands (${infos.length}): `);
  const tail = `; ${p}help <command> explains one`;
  if (lines.length < 4 && lines[lines.length - 1]!.length + tail.length <= max) lines[lines.length - 1] += tail;
  return lines.slice(0, 4);
}

/** Where `!help` lists a command: `front door`, `more`, `by itself` (a behaviour) or `a tool`. */
export function placeLabel(info: CommandInfo): string {
  const k = info.kind ?? kindOf(info.name);
  return info.tier === 'front' ? 'front door' : k === 'self' ? 'by itself' : k === 'tool' ? 'a tool' : 'more';
}

/** `!help <command>`: syntax and description, the example, the "also on its own" line. */
export function commandHelp(info: CommandInfo, o: HelpOptions = {}): string[] {
  const p = o.prefix ?? '!';
  const max = o.maxLength ?? 256;
  const head = `${p}${info.name}${info.syntax && info.syntax !== info.phrase ? ` ${info.syntax}` : ''}: ${info.phrase} [${info.group}, ${placeLabel(info)}]`;
  const lines = [head];
  lines.push(`example: ${info.example ?? `${p}${info.name}`}`);
  if (info.auto) lines.push(`also on its own: ${info.auto}`);
  return lines.map((l) => cutWords(l, max));
}

/**
 * `!help settings` (and a bare `!set`): the mode, then the settings an owner may want to change (FIRST_SETTINGS) with
 * their values, and the way to the rest. `all` (`!help settings all`, `!set all`): every setting by group.
 */
export function settingsHelp(s: HelpSettings | undefined, o: HelpOptions = {}, all = false): string[] {
  const p = o.prefix ?? '!';
  const max = o.maxLength ?? 256;
  if (!s) return [`settings need a task with runtime settings (the afk task); ${p}help all lists the commands`];
  const parts = [`mode ${s.mode?.() ?? 'unknown'} (${p}mode careful|normal|bold)`];
  for (const [g, keys] of shownGroups(s, all ? undefined : FIRST_SETTINGS)) parts.push(`${g}: ${keys.map((k) => `${k} ${formatSettingValue(k, s.get(k))}`).join(', ')}`);
  const lines = pack(parts, max, all ? 'settings: ' : 'settings you may want to change: ');
  const tail = all ? `; ${p}set <key> explains one` : `; ${p}set <key> explains one, ${p}set all lists all ${SETTING_KEYS.length}`;
  if (lines[lines.length - 1]!.length + tail.length <= max) lines[lines.length - 1] += tail;
  else lines.push(tail.slice(2));
  return lines;
}

/** Every `!help` form. */
export function helpReplies(infos: readonly CommandInfo[], args: readonly string[], o: HelpOptions = {}): string[] {
  const p = o.prefix ?? '!';
  const a = (args[0] ?? '').toLowerCase().replace(/^!+/, '');
  if (a === '') return frontHelp(infos, o);
  if (a === 'all' || a === 'commands') return allHelp(infos, o);
  if (a === 'settings' || a === 'setting') return settingsHelp(o.settings, o, (args[1] ?? '').toLowerCase() === 'all');
  const info = infos.find((c) => c.name === a);
  if (!info) return [`no command ${p}${a}; ${p}help all lists every command`];
  return commandHelp(info, o);
}

// ---- next-step hints (exactly three rules; docs/ux.md "Hints") ------------------------------------

/** What the hint rules look at besides the reply text (read live when a reply goes out). */
export interface HintFacts {
  /** Free slots of the 36 inventory slots. */
  freeSlots: number;
  /** Raw food items carried. */
  rawFood: number;
  /** A furnace or smoker is known within 16 blocks of home. */
  furnaceNearHome: boolean;
  /** `!unload` exists (after the merge). */
  hasUnload: boolean;
}

/** End of a !mine / !gather / !food job (the replies those jobs end with). */
const JOB_END = /^(mine \S+: (\d+\/\d+|stopped)|gather \w+: \d+\/\d+ (\w+ )?logs|food: (\d+\/\d+ items|stopped after))/;
const FOOD_END = /^food: \d+\/\d+ items/;
const GET_UNKNOWN = 'get: I do not know how to get ';

/**
 * The hint to append to `reply`, or undefined (pure):
 *   1. a mine / gather / food job ends with fewer than 4 free slots: `(!unload at home)`, or
 *      `(inventory nearly full)` while `!unload` does not exist;
 *   2. a food run ends with raw food carried and no furnace within 16 of home: `(no furnace within 16 of home: raw)`;
 *   3. `!get <unknown>`: nothing (its categories line already says what works; it stays one message).
 * Rule 1 wins over rule 2 (one hint per reply).
 */
export function hintFor(reply: string, f: HintFacts, prefix = '!'): string | undefined {
  if (reply.startsWith(GET_UNKNOWN)) return undefined; // rule 3
  if (!JOB_END.test(reply)) return undefined;
  if (f.freeSlots < 4) return f.hasUnload ? `(${prefix}unload at home)` : '(inventory nearly full)'; // rule 1
  if (FOOD_END.test(reply) && f.rawFood > 0 && !f.furnaceNearHome && !reply.includes('no furnace')) return '(no furnace within 16 of home: raw)'; // rule 2
  return undefined;
}

