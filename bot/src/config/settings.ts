// Runtime settings (docs/processes.md "Settings"): a typed registry of the
// knobs the processes read while the bot runs, changeable from chat with `!set` and persisted.
//
//   const s = RuntimeSettings.open(file, { log });   // defaults, then <config dir>/settings.json
//   s.applyStartup('guardRadius', 24);               // config.json / CLI values: win at start-up, not persisted
//   s.get('guardRadius');                            // live value: processes call get() every time, never copy it
//   s.set('guardRadius', '8');                       // !set: validate, apply, persist (throws SettingError)
//   s.onChange((key, value) => ...);
//
// Precedence at start-up: default < settings.json < config.json < CLI flag. Afterwards `!set` wins
// (and is written to settings.json, so it survives a restart unless a flag or config.json overrides
// it again). settings.json lives next to config.json, never inside the repository; with --no-config
// and no --settings the settings are in memory only (tests).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isInside, REPO_ROOT } from '../connection/realm.ts';
import { silentLogger, type Logger } from '../log.ts';
import { formatKit, KitError, parseKitText } from '../skills/test/kit.ts';
import { idsText, notesText, parseIdList, parseNotesTarget, parseRoleName, parseUserList } from '../health/notify/discord-access.ts';
import { isLevel, LEVELS, parseTopicsText } from '../chat/levels.ts'; // message levels per channel (decision 0151)
import { parseMembers } from '../chat/roles.ts'; // decision 0155: who may do what
import { IRON_DOORS_DEFAULT } from '../skills/nav/redstone.ts'; // Track DR1
import { parseVaultKit, VAULT_KIT_DEFAULT_TEXT, vaultKitText } from '../skills/home/vault-kit.ts'; // Track EV1

interface BoolDef {
  kind: 'boolean';
  default: boolean;
  description: string;
}

interface NumberDef {
  kind: 'number';
  default: number;
  min: number;
  max: number;
  /** Whole numbers only. */
  integer?: boolean;
  unit?: string;
  description: string;
}

/** free text checked by `parse` (returns the normalised value, throws SettingError). */
interface TextDef {
  kind: 'text';
  default: string;
  /** What the value may be, shown by `!set <key>` (`x y z|none`). */
  values: string;
  parse(raw: string): string;
  /** what every output shows of the value (`!set`, the panel), when not the value itself (ids: the last 4 digits). */
  show?(v: string): string;
  description: string;
}

export type SettingDef = BoolDef | NumberDef | TextDef; // TextDef

/** `x y z` / `x,y,z` (whole numbers) or `none` -> `x y z` / `none`. */
export function parseBlockText(raw: string, key: string): string {
  const s = raw.trim().toLowerCase();
  if (s === 'none' || s === '') return 'none';
  const n = s.split(/[\s,]+/).map((v) => Math.floor(Number(v))); // a block position: decimals floor
  if (n.length !== 3 || !n.every((v) => Number.isFinite(v))) throw new SettingError(`${key} must be x y z or none, got "${raw}"`);
  return n.join(' ');
}

/** A channel's level (chat/levels.ts): quiet, normal, verbose or debug. */
function levelSetting(raw: string, key: string): string {
  const v = raw.trim().toLowerCase();
  if (!isLevel(v)) throw new SettingError(`${key} must be ${LEVELS.join(', ')}, got "${raw}"`);
  return v;
}

/** `iron_ingot 9, diamond 4` / `none` -> the same, normalised (names without the namespace, whole counts). */
export function parseReserveText(raw: string, key: string): string {
  const s = raw.trim().toLowerCase();
  if (s === 'none' || s === '') return 'none';
  const parts = s.split(/\s*,\s*/).map((part) => {
    const m = /^(?:minecraft:)?([a-z][a-z0-9_]{0,63})\s+(\d{1,5})$/.exec(part.trim());
    if (!m) throw new SettingError(`${key} must be "item n[, item n]" or none, got "${raw}"`);
    return `${m[1]} ${Number(m[2])}`;
  });
  return parts.join(', ');
}

/** the reserve text as a map (item -> count). */
export function parseReserve(text: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!text || text === 'none') return out;
  for (const part of text.split(',')) {
    const [name, n] = part.trim().split(/\s+/);
    if (name && n !== undefined && Number.isFinite(Number(n))) out.set(name, Number(n));
  }
  return out;
}

/**
 * Every runtime setting. Placeholders (read by later tracks) are marked; adding one is one entry here
 * plus the reader calling `settings.get(key)`.
 */
export const SETTING_DEFS = {
  allowBreak: { kind: 'boolean', default: false, description: 'walks may dig through blocks in the way (planner dig-through moves)' },
  allowPlace: { kind: 'boolean', default: false, description: 'walks may pillar up with throwaway blocks (planner place moves)' },
  closeDoors: { kind: 'boolean', default: false, description: 'close doors and gates behind after walking through' },
  closeTrapdoors: { kind: 'boolean', default: true, description: 'close a trapdoor in a floor or ceiling behind after climbing or dropping through it (it was closed before)' },
  ironDoors: { kind: 'boolean', default: IRON_DOORS_DEFAULT, description: 'walks pass a closed iron door with its own button, lever or pressure plate on their side (a lever is flipped back behind), and an iron trapdoor with its own lever' }, // Track DR1
  sprint: { kind: 'boolean', default: true, description: 'sprint on long straight runs (walks, follow)' },
  guardRadius: { kind: 'number', default: 16, min: 2, max: 64, integer: true, unit: 'blocks', description: 'guard: fight hostiles within this radius of home' },
  fleeHealth: { kind: 'number', default: 8, min: 0, max: 20, unit: 'health', description: 'flee to the shelter / home below this health with a hostile near (0 = never)' },
  nudgeInterval: { kind: 'number', default: 240, min: 0, max: 86400, unit: 's', description: 'keepalive nudge interval (0 = never); applies from the next nudge' },
  eventsDays: { kind: 'number', default: 14, min: 1, max: 365, integer: true, unit: 'days', description: 'event history: days kept (docs/events.md)' }, // decision 0059
  eventsMaxMb: { kind: 'number', default: 64, min: 1, max: 4096, integer: true, unit: 'MB', description: 'event history: size cap, oldest days go first' }, // decision 0059
  notify: { kind: 'boolean', default: true, description: 'alerts (a death, a kick, the connection lost, a failed or stalled job, the brake) and questions as notifications on the open panel pages, at most 5 in 10 min (docs/away.md)' }, // decision 0116; decision 0152: on by default
  notifyDiscord: { kind: 'boolean', default: false, description: 'the same notes to a Discord channel through your own webhook (its URL in env BEDROCKBOT_DISCORD_WEBHOOK or <config dir>/discord-webhook.url, never in chat; docs/away.md "Discord")' },
  // docs/discord.md, decision 0118: the bot's own Discord bot; the ids are shown by their last 4 digits only
  discordBot: { kind: 'boolean', default: false, description: 'commands, notes and question buttons through your own Discord bot (its token in env BEDROCKBOT_DISCORD_TOKEN or <config dir>/discord-bot.token, never in chat; docs/discord.md)' },
  discordUsers: { kind: 'text', default: 'none', values: 'ids[=member|owner|gamertag]|none', parse: (raw: string) => parseUserList(raw), show: idsText, description: 'Discord user ids that may command the bot; a bare id is an owner, =member a member, =<gamertag> that player (none: nobody)' },
  discordChannels: { kind: 'text', default: 'none', values: 'ids|none', parse: (raw: string) => parseIdList(raw, 'discordChannels'), show: idsText, description: 'server channels commands are taken in (DMs from allowed users always)' },
  discordNotes: { kind: 'text', default: 'dm', values: 'dm|none|channel id', parse: parseNotesTarget, show: notesText, description: 'where the Discord bot sends notes: DMs to the allowed users, a channel or none' },
  discordText: { kind: 'boolean', default: true, description: 'Discord commands as typed messages too (off: slash commands only, and the Message Content intent is not needed)' },
  // decision 0158: Discord roles and nicknames kept in step with the bot's roles (needs Manage Roles; docs/discord.md "Roles and nicknames in Discord")
  discordSync: { kind: 'boolean', default: false, description: 'give each Discord person a server role for their bot role; needs Manage Roles' },
  discordOwnerRole: { kind: 'text', default: 'Bot owner', values: 'a role name|none', parse: (raw: string) => parseRoleName(raw, 'discordOwnerRole'), description: 'the Discord role discordSync gives owners' },
  discordMemberRole: { kind: 'text', default: 'Bot member', values: 'a role name|none', parse: (raw: string) => parseRoleName(raw, 'discordMemberRole'), description: 'the Discord role discordSync gives members' },
  discordNicknames: { kind: 'boolean', default: false, description: 'with discordSync: nickname = gamertag; needs Manage Nicknames' },
  askOwner: { kind: 'boolean', default: false, description: 'a failed queued job asks the owner: retry, go on or pause; unanswered after askWaitS the !queue onfail rule decides' },
  askWaitS: { kind: 'number', default: 120, min: 10, max: 1800, integer: true, unit: 's', description: 'how long a question waits for the answer before its default is taken' },
  followDistance: { kind: 'number', default: 3, min: 1, max: 16, unit: 'blocks', description: '!follow stops this close to the target' },
  // placeholders read by other tracks (nav, survival, farming, mining)
  avoidMobRadius: { kind: 'number', default: 4, min: 0, max: 32, unit: 'blocks', description: 'planner: keep this far from hostile mobs (placeholder, Track R/S)' },
  avoidSpawnerRadius: { kind: 'number', default: 8, min: 0, max: 64, unit: 'blocks', description: 'planner: keep this far from spawners (placeholder, Track R/S)' },
  mendAt: { kind: 'number', default: 10, min: 0, max: 90, integer: true, unit: '%', description: 'a Mending tool, weapon, armour piece or elytra at or under this share of its durability is set aside, not used until it breaks (!mend repairs it with XP; 0 = off)' },
  mendOnTheWay: { kind: 'boolean', default: true, description: 'a carried damaged Mending piece is held in the hand while experience comes (furnace takes; orbs near, no hostile)' },
  fightOrbs: { kind: 'boolean', default: true, description: 'after a fight, a damaged Mending piece is held for its orbs while the drops are picked up, and the orbs are taken before the walk home' },
  mendPost: { kind: 'boolean', default: false, description: '!mend by night with no other source: stand at home (or where the bot is with no home) while guard and the reflex kill what comes, the piece held for the orbs' },
  autoMend: { kind: 'boolean', default: true, description: 'by day, idle at home with a Mending piece at or under 75 % of its uses: mend it from the fastest source near home (furnace outputs, raw metal from the home chests at most 32 items an hour, fishing with a rod); before a trip the elytra does not cover, mend it first at a source near when that beats flying part of the way and walking' },
  mendTrips: { kind: 'boolean', default: false, description: 'the mending by itself may also dig the ores near and fish at water farther from home (it walks and digs away from home)' }, // Track XP1 (decision 0110)
  mendNether: { kind: 'boolean', default: false, description: 'mending may go through the known portal to mine quartz in the Nether when that is the fastest source (a golden armour piece worn there; !mend nether goes now)' }, // Track NQ1 (decision 0041)
  netherEnderSpares: { kind: 'boolean', default: false, description: 'the Nether trip leaves the spare elytras (no Mending, not the one flown) in the bot\'s ender chest instead of a chest at home; they stay there (!bring elytra from ender); the Mending elytra still goes to a chest at home' }, // Track EC1 (decision 0175)
  toolWearLimit: { kind: 'number', default: 10, min: 0, max: 2000, integer: true, unit: 'uses', description: 'do not use a tool with fewer uses left (placeholder, Track S)' },
  throwawayMin: { kind: 'number', default: 16, min: 0, max: 2304, integer: true, unit: 'blocks', description: 'keep at least this many throwaway blocks (placeholder, Track S)' },
  useBoneMeal: { kind: 'boolean', default: true, description: 'farming: use bone meal on crops (placeholder, Track U)' },
  farmRoute: { kind: 'boolean', default: true, description: 'farming: !farm finds the whole field first and works it along one planned route; off: the best stand each round (Track E14, ADR 0142)' },
  farmFood: { kind: 'boolean', default: false, description: 'food: work the !farm new farm when crops are ripe or food runs short and bake bread; the hunt only when it has none (it digs and plants)' },
  mineTunnelLen: { kind: 'number', default: 32, min: 1, max: 256, integer: true, unit: 'blocks', description: 'mining: tunnel length per branch (placeholder)' },
  nlConfirm: { kind: 'boolean', default: true, description: '!do and chat to the bot: show the plan and wait for !yes before running it' },
  chatColor: { kind: 'boolean', default: false, description: 'colour the bot\'s chat replies (commands, numbers, done / failed, notes); try !colors first (docs/chat-style.md)' },
  chatLines: { kind: 'boolean', default: false, description: 'long answers (!help, !set) as a few multi-line messages with headings instead of packed lines; try !colors first' },
  chatVia: { kind: 'text', default: 'chat', values: 'chat|me|say|tellraw', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'chat' && v !== 'me' && v !== 'say' && v !== 'tellraw') throw new SettingError(`chatVia must be chat, me, say or tellraw, got "${raw}"`); return v; }, description: 'how replies are sent: chat (<Bot> text), me (/me: * Bot text, no operator needed), say (/say: [Bot] text, operator) or tellraw (/tellraw: no name in front, operator); a refused one falls back to chat; see !colors' },
  // message levels per channel (docs/chat-style.md "Levels and channels", decision 0151); !verbose shows and sets them
  verboseChat: { kind: 'text', default: 'quiet', values: 'quiet|normal|verbose|debug', parse: (raw: string) => levelSetting(raw, 'verboseChat'), description: 'the public game chat: quiet = questions, alerts, the end of each job; normal + start lines; verbose + reasons; debug all' },
  verboseWhisper: { kind: 'text', default: 'normal', values: 'quiet|normal|verbose|debug', parse: (raw: string) => levelSetting(raw, 'verboseWhisper'), description: 'replies to the player who typed the command' },
  verboseDiscord: { kind: 'text', default: 'normal', values: 'quiet|normal|verbose|debug', parse: (raw: string) => levelSetting(raw, 'verboseDiscord'), description: 'replies to a Discord command' },
  verbosePanel: { kind: 'text', default: 'verbose', values: 'quiet|normal|verbose|debug', parse: (raw: string) => levelSetting(raw, 'verbosePanel'), description: 'the panel bot-chat list' },
  verboseConsole: { kind: 'text', default: 'debug', values: 'quiet|normal|verbose|debug', parse: (raw: string) => levelSetting(raw, 'verboseConsole'), description: 'replies to a server console command (in the chat)' },
  verboseLog: { kind: 'text', default: 'debug', values: 'quiet|normal|verbose|debug', parse: (raw: string) => levelSetting(raw, 'verboseLog'), description: 'lines written to the log' },
  verboseTopics: { kind: 'text', default: 'discord:build=verbose whisper:build=verbose', values: 'channel:topic=level ...|none', parse: (raw: string) => { try { return parseTopicsText(raw); } catch (e) { throw new SettingError(e instanceof Error ? e.message : String(e)); } }, description: 'one topic on one channel, e.g. whisper:fly=verbose' },
  replyTo: { kind: 'text', default: 'whisper', values: 'whisper|chat', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'whisper' && v !== 'chat') throw new SettingError(`replyTo must be whisper or chat, got "${raw}"`); return v; }, description: 'replies to a player: whispered to them, or in the chat' },
  autoSleep: { kind: 'boolean', default: true, description: 'go to bed by itself at night (a bed near the shelter or home, or the bed waypoint); !sleep on / off sets it' }, // 2026-10-31: !sleep off was lost at every restart
  autoFood: { kind: 'boolean', default: true, description: 'hunt food mobs as a chore by day when the inventory food is below foodMin' },
  cookFurnace: { kind: 'boolean', default: true, description: 'with raw food and no cooker of my own near: set one down (carried, from the home chests or crafted from 8 cobblestone; a hunt keeps 16), near home outside every build and picked up after the cook' }, // docs/early-game.md, decision 0099; Track RF62
  deathReturn: { kind: 'boolean', default: false, description: 'after a death in a !get job: walk back by day for the drops, take the furnace output, go on' }, // docs/early-game.md, decision 0101
  jobDusk: { kind: 'boolean', default: true, description: 'a !get job at dusk ends its step, waits out the night where the bot shelters and goes on at dawn; with nowhere to shelter it works on' }, // docs/dev/early-game.md "Dusk", decision 0104
  jobMorning: { kind: 'boolean', default: false, description: 'a !get job that waited out a night goes on once the sun has burned the undead on open ground (time of day 60) and no hostile is within 16, by 2000 at the latest; the night rule keeps the bot in its shelter until then' }, // docs/dev/early-game.md "The morning after", decision 0111
  morningWay: { kind: 'boolean', default: false, description: 'after a night a !get job walks out wide of the hostiles still near: for 120 s its walks keep 16 blocks from them where a way does' }, // docs/dev/early-game.md "The walk out, a paused gather and the cook retried", decision 0117
  shellBlocks: { kind: 'boolean', default: false, description: 'keep the 10 blocks of the night shell: short of them, dig dirt or stone near (never the base): a job before dusk and at its end, a chore by day' }, // docs/dev/early-game.md "The shell's blocks", decision 0104
  foodMin: { kind: 'number', default: 10, min: 0, max: 200, integer: true, unit: 'hunger points', description: 'auto food: hunt when the food carried totals fewer hunger points' },
  foodFish: { kind: 'boolean', default: true, description: 'auto food: fish when nothing is near to hunt (a rod carried, water within 24)' },
  foodLeave: { kind: 'number', default: 0, min: 0, max: 16, integer: true, unit: 'mobs', description: '!food leaves this many wild adults of a kind within the radius (penned animals are never hunted unless asked: !food n pen, chorePen)' },
  foodStock: { kind: 'number', default: 40, min: 0, max: 400, integer: true, unit: 'hunger points', description: 'a job of a minute or more keeps this much food carried: below it the job waits while the bot refills (home chests, a cook, a hunt by day); 0: off' }, // docs/food.md, decision 0139
  mineSeenOnly: { kind: 'boolean', default: false, description: 'mining: only ore the bot has seen an open face of (off: any known ore, tunnelling to it)' },
  mineDirect: { kind: 'boolean', default: true, description: 'mining: no walk to an ore (or a long detour): dig a 1-wide 2-high tunnel or a shaft straight to it, under the dig rules (off: walk with dig-through only)' },
  dropStone: { kind: 'number', default: 64, min: 0, max: 2304, integer: true, unit: 'blocks', description: 'idle away from the home chests with under 4 slots free: keep this many of each stone-like block (cobblestone, dirt, gravel, ...), drop the rest; 0 = never' }, // docs/inventory.md: never what a !get of the last hour got
  keepMobGear: { kind: 'boolean', default: false, description: 'keep the bows, swords and armour mobs drop (off: a plain one no better than mine is junk)' }, // decision 0137
  quarryKeepStone: { kind: 'boolean', default: true, description: '!quarry / !tunnel: stone, cobblestone, deepslate, dirt and the like are the produce of the job (kept, stashed first); off: the stash step drops them as junk when the inventory is full' },
  mineMode: { kind: 'text', default: 'baritone', values: 'v3|baritone', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'v3' && v !== 'baritone') throw new SettingError(`mineMode must be v3 or baritone, got "${raw}"`); return v; }, description: 'mining planner: baritone (one search) or v3' }, // default baritone after the mine-baritone gate
  protectRadius: { kind: 'number', default: 48, min: 0, max: 256, integer: true, unit: 'blocks', description: 'the base: nothing is dug or broken by a walk, a mine approach or a sight line within this distance of home (0 = off; built blocks are never dug anywhere)' }, // 2026-10-30: !mine dug through the owner's house
  digWay: { kind: 'boolean', default: true, description: 'a walk with no way digs one through natural blocks (at most 12) before a fall that hurts; with allowBreak and a digPenalty over 60, it plans again at 60 a block' },
  digPenalty: { kind: 'number', default: 60, min: 0, max: 1000, integer: true, unit: 'ticks', description: 'cost added per block a route digs through, on top of the break time: 60 means a walk of about 13 extra blocks beats one dug block' }, // 2026-10-30
  plannerThreads: { kind: 'number', default: 1, min: 0, max: 1, integer: true, unit: 'threads', description: 'plan paths in a worker thread (bigger budgets, no tick waits for the planner); 0 = on the main thread' },
  autoBreed: { kind: 'boolean', default: false, description: 'breed the animals of chorePen as a chore (every 10 min while it holds fewer than 8 adults of a kind)' },
  milkKeep: { kind: 'number', default: 2, min: 0, max: 9, integer: true, unit: 'buckets', description: 'milk buckets kept against poison: a long trip fetches them from the boxes and home chests, !unload keeps them; 0 = off' },
  autoMilk: { kind: 'boolean', default: false, description: 'by day, idle at home under milkKeep: refill the empty buckets at a cow within 24 of home' },
  autoEggs: { kind: 'boolean', default: false, description: 'by day, idle at home: pick up the eggs on the ground within 24 of home (a chicken pen: in through the gate, closed behind); eggs are kept, never thrown' }, // Track FD2
  milkCraft: { kind: 'boolean', default: true, description: 'with no bucket anywhere, craft one from 3 iron ingots' },
  milkRange: { kind: 'number', default: 24, min: 24, max: 96, integer: true, unit: 'blocks', description: 'how far !milk far (and autoMilk, from home) walk by day to a cow, mooshroom or goat seen' },
  chorePen: { kind: 'text', default: 'none', values: 'x y z|none', parse: (raw: string) => parseBlockText(raw, 'chorePen'), description: 'the pen (fence-enclosed) whose animals the breeding chore and the food chore may use: a block inside it (where the animals stand, or the ground under them; !breed pen here sets it), or none' }, // merge: AD's parseBlockText
  stashChest: { kind: 'text', default: 'none', values: 'x y z|none', parse: (raw: string) => parseBlockText(raw, 'stashChest'), description: 'stash step: chest a full inventory is emptied into (none: the job chest, a carried shulker box, then dropping junk)' },
  stashShulker: { kind: 'boolean', default: true, description: 'stash step: place a carried shulker box, fill it, break it and pick it up when the inventory is full' },
  stashEnder: { kind: 'boolean', default: true, description: 'stash step: with a carried ender chest and a Silk Touch pickaxe, set the ender chest down and put the job\'s finds and other items of value into it (never filler or junk) before a shulker box or a walk home' }, // Track EC1 (decision 0175)
  autoVault: { kind: 'boolean', default: false, description: 'fill the ender vault (vaultKit) from the home chests when idle at home (!vault)' }, // Track EV1 (decision 0176)
  vaultKit: { kind: 'text', default: VAULT_KIT_DEFAULT_TEXT, values: 'rockets N, elytras N, emergency on|off, food N, blocks N, torches N, bulk N', parse: (raw: string) => { try { return vaultKitText(parseVaultKit(raw)); } catch (e) { throw new SettingError(e instanceof Error ? e.message : String(e)); } }, description: 'the ender vault\'s boxes: rockets, spare elytras, the emergency kit, empty boxes for jobs' }, // Track EV1 (decision 0176)
  vaultMendingElytra: { kind: 'boolean', default: false, description: 'a spare elytra with Mending may go into the ender vault' }, // Track EV1 (decision 0176)
  silkByTable: { kind: 'boolean', default: false, description: 'the vault chore makes the Silk Touch pickaxe at an enchanting table by itself when no Silk Touch book is at home (!get silk_touch_pickaxe does it anyway)' }, // Track ST1
  silkRollLevels: { kind: 'number', default: 30, min: 0, max: 100, integer: true, unit: 'levels', description: 'the most levels one Silk Touch run spends rolling books at the enchanting table (1 a roll)' }, // Track ST1
  lastWelcomed: { kind: 'text', default: 'none', values: 'version|none', parse: (raw: string) => { const v = raw.trim(); if (!/^[\w.+-]{1,64}$/.test(v)) throw new SettingError(`lastWelcomed must be a version string or none, got "${raw}"`); return v; }, description: 'the bot version whose welcome whisper the owners got (none: whisper at the next sighting; docs/ux.md)' },
  buildScaffold: { kind: 'boolean', default: true, description: '!build: place temporary scaffold blocks (support, pillar columns) for cells it cannot reach or click otherwise, removed afterwards' },
  buildColumnMax: { kind: 'number', default: 6, min: 1, max: 32, integer: true, unit: 'blocks', description: '!build: highest scaffold column it pillars up (tall builds need more: docs/build.md "Height")' },
  buildBurst: { kind: 'number', default: 4, min: 0, max: 16, integer: true, unit: 'clicks a tick', description: '!build: plain blocks clicked from one stand before their answers come (0 = one at a time)' },
  buildScaffoldKeep: { kind: 'text', default: 'map', values: 'map|on|off', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'map' && v !== 'on' && v !== 'off') throw new SettingError(`buildScaffoldKeep must be map, on or off, got "${raw}"`); return v; }, description: '!build: scaffold the build hides stays (map: map art only)' },
  buildWalkways: { kind: 'boolean', default: false, description: '!build: walks along its own blocks at height where quicker than a column (sneaking at the edge; needs a water bucket)' }, // Track B28 (decision 0169)
  buildRise: { kind: 'number', default: 0, min: 0, max: 128, integer: true, unit: 'blocks', description: '!build: the column it stands on rises with a tall build up to this height (0 = off; needs a water bucket)' }, // Track B35 (decision 0171)
  buildResume: { kind: 'boolean', default: true, description: '!build: a build running when the bot went away goes on once it is back' },
  buildInstantRate: { kind: 'number', default: 60, min: 10, max: 240, integer: true, unit: 'commands a minute', description: '!build ... instant: game commands a minute (60 as every command; more only where measured)' }, // Track B33 (docs/build.md "Instant builds")
  buildInstantInFlight: { kind: 'number', default: 1, min: 1, max: 32, integer: true, unit: 'commands', description: '!build ... instant: commands sent before the first is answered (1 = one at a time at buildInstantRate; more sets the pace itself)' }, // Track CB1 (decision 0157 addendum "commands in flight")
  homeChestRadius: { kind: 'number', default: 16, min: 2, max: 48, integer: true, unit: 'blocks', description: 'home logistics: chests, barrels and shulker boxes within this radius of home are found, read and unloaded into' },
  homeChestWalk: { kind: 'number', default: 64, min: 0, max: 256, integer: true, unit: 'path blocks', description: 'home logistics: containers whose walk from home is longer than this (the planner\'s path) are skipped and remembered as unreachable; 0 = no path check (homeChestRadius only)' },
  getSuggestsBring: { kind: 'boolean', default: true, description: '!get: when the chests at home already hold enough of the item, the reply says so and names !bring (!get still makes new ones)' },
  keepBoxName: { kind: 'text', default: 'bot_loot', values: 'name', parse: (raw: string) => { const v = raw.trim(); if (v.length < 1 || v.length > 32) throw new SettingError(`keepBoxName must be 1 to 32 characters, got "${raw}"`); return v; }, description: 'shulker boxes with this name (case and colour ignored) belong to the bot: never unloaded, stored, used for boxing or dropped by !drop all; the stash step fills them first; !unload empties them' },
  foodReserve: { kind: 'number', default: 64, min: 0, max: 2304, integer: true, unit: 'items', description: '!unload: food kept in all; crops that are food (carrots, potatoes, beetroots, melon slices, berries) fill what the other food leaves, their surplus is unloaded (other food is never unloaded)' },
  seedReserve: { kind: 'number', default: 32, min: 0, max: 2304, integer: true, unit: 'items', description: '!unload: of each seed !farm replants (wheat seeds, beetroot seeds, carrots, potatoes) this many stay with the bot' },
  autoUnload: { kind: 'boolean', default: true, description: 'unload into the chests at home as a chore when idle there with more than 8 stacks of unloadable items, a full shulker box, or under 4 free slots' }, // the free slots
  mineBranchY: { kind: 'text', default: 'auto', values: 'auto|-64..320', parse: (raw: string) => { const s = raw.trim().toLowerCase(); if (s === 'auto' || s === '') return 'auto'; const n = Number(s); if (!Number.isInteger(n) || n < -64 || n > 320) throw new SettingError(`mineBranchY must be auto or a whole number -64..320, got "${raw}"`); return String(n); }, description: 'branch mining: the Y of the tunnels when !mine knows no ore (auto: the best Y of the ore, e.g. iron 16, diamond -58)' },
  exploreRadius: { kind: 'number', default: 128, min: 16, max: 1024, integer: true, unit: 'blocks', description: '!explore: radius of the area walked (around home, else the bot)' },
  obsidianFromLava: { kind: 'boolean', default: false, description: '!get obsidian may pour the water bucket on still lava and dig the obsidian it makes' }, // Track NP1 (off until a Realm check)
  portalRadius: { kind: 'number', default: 64, min: 8, max: 256, integer: true, unit: 'blocks', description: '!nether / !overworld: search radius for a nether portal block when no `portal` waypoint of this dimension is known' },
  coarseMin: { kind: 'number', default: 96, min: 0, max: 4096, integer: true, unit: 'blocks', description: 'long walks: a goal farther than this (straight line) first gets a corridor from the coarse layer (open space over every chunk ever seen, docs/coarse.md) that the walk follows: far cave entrances and detours are found; 0 = off' },
  guardReach: { kind: 'number', default: 24, min: 0, max: 64, integer: true, unit: 'path blocks', description: 'guard: a hostile not within reach is fought only when the planner finds a walk to it of at most this length (else ignored for 30 s); 0 = no path check' },
  guardWhileWalking: { kind: 'text', default: 'near', values: 'reach|near|all', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'reach' && v !== 'near' && v !== 'all') throw new SettingError(`guardWhileWalking must be reach, near or all, got "${raw}"`); return v; }, description: 'guard during a walk (come, follow, goto, get, unload, build, ...): reach = only mobs within reach; near = also melee mobs, creepers and archers aiming at me within 6 path blocks; all = as when idle' },
  // never die to common mobs (docs/pve.md, decision 0079)
  mobReflex: { kind: 'boolean', default: true, description: 'strike hostiles in reach under every activity, without stopping the work (never players, pets, villagers, golems)' },
  fleeFly: { kind: 'boolean', default: false, description: 'the elytra flee: in danger from mobs under open sky, take off (jump, wings, a rocket) and land on safe ground far from them, home when that is near; needs the elytra and 3 rockets at hand' },
  sealIn: { kind: 'boolean', default: false, description: 'wall itself in to heal when that is its best way to stay alive; out once the mobs are gone' },
  mobDodge: { kind: 'boolean', default: false, description: 'with no sword or axe, run across an archer or witch line of fire instead of away from it (hand-steered, safe cells only)' },
  mobBow: { kind: 'boolean', default: false, description: 'shoot with a carried bow: a witch, an archer or any mob the sword cannot get at, a flying mob, a creeper before it closes in; never with a player, pet, villager or calm mob near the line' }, // docs/pve.md "The bow", decision 0172
  smeltCookers: { kind: 'number', default: 4, min: 1, max: 4, integer: true, unit: 'cookers', description: 'a !smelt of more than 8 items: up to this many furnaces of my own, set down near home and picked up after; 1: one furnace' }, // docs/build.md "A split smelt (Track SM2)", Track SM2
  smelterKeep: { kind: 'boolean', default: false, description: 'the furnaces a split !smelt set down stay standing as my smelter' }, // docs/build.md "A split smelt (Track SM2)", Track SM2
  smeltShell: { kind: 'boolean', default: false, description: 'a smelt past dusk with no shelter or home within 16: wait walled in by the furnace, out at the end (by night at dawn)' }, // docs/dev/early-game.md "The furnace wait", decision 0100
  nightShell: { kind: 'boolean', default: false, description: 'at night in a shelter under the open sky: wall itself in with throwaway blocks (10 on open ground), dig one side open at dawn' }, // docs/early-game.md, decision 0098
  workGuard: { kind: 'boolean', default: true, description: 'guard off, a job at work (mine, gather, smelt, ...): fight a lone archer that shoots at the bot and a witch near it with the blade, then go on' }, // docs/dev/early-game.md "The mine's dangers", decision 0119; on by default since its addendum
  creeperRise: { kind: 'boolean', default: false, description: 'a creeper whose fuse burns 2 or more blocks under the bot (a pillar, a ledge): go 2 blocks up on throwaway blocks and let it blow below' }, // decision 0119
  workArchers: { kind: 'boolean', default: false, description: 'guard off, two archers or more shooting at a job at work: wall in with throwaway blocks, eat, open once fewer than two are within 16 at full health; stop the job after 60 s walled in' }, // docs/dev/early-game.md "Two archers at the work", decision 0120
  // crafting (docs/crafting.md)
  craftReserve: { kind: 'text', default: 'none', values: 'item n[, item n]|none', parse: (raw: string) => parseReserveText(raw, 'craftReserve'), description: 'crafting / compaction: never consume below this many of an item (`iron_ingot 9, diamond 4`); none = no reserve (tools, armour, food and the flight kit are never consumed anyway)' },
  compactOnUnload: { kind: 'boolean', default: true, description: '!unload: when a chest cannot take a load of raw iron, ingots, gems, coal, redstone or lapis, craft them into blocks (9 -> 1) first' },
  // Elytra flight (docs/flight.md)
  autoFly: { kind: 'boolean', default: true, description: 'come / goto fly with the elytra instead of walking when the target is more than flyMin blocks away and the flight kit is ready (elytra, rockets or the fireworks box)' },
  flyMin: { kind: 'number', default: 200, min: 20, max: 5000, integer: true, unit: 'blocks', description: 'autoFly: fly instead of walking from this distance on' },
  flyClearance: { kind: 'number', default: 12, min: 2, max: 64, integer: true, unit: 'blocks', description: 'flight: cruise at least this far above every known column under the straight line (unknown columns count as the highest known)' },
  flyCruise: { kind: 'number', default: 25, min: 5, max: 120, integer: true, unit: 'blocks', description: 'flight: no longer used since Track AU2 (the cruise height is what the glide down needs, capped by flyMaxClimb); kept so older settings files load' },
  flyGoArounds: { kind: 'number', default: 4, min: 0, max: 10, integer: true, unit: 'tries', description: 'flight: approaches that miss are flown again at most this often (one rocket each), then it lands on the nearest safe ground and says so' },
  fireworksMin: { kind: 'number', default: 16, min: 0, max: 64, integer: true, unit: 'rockets', description: 'flight: fewer rockets in the hotbar than this -> refill from the fireworks box before a flight and after a landing; ask the owner once when the box is empty too' },
  fireworksKeep: { kind: 'number', default: 64, min: 0, max: 640, integer: true, unit: 'rockets', description: 'rockets kept in all carried places (loose, the fireworks box, other boxes): !rockets crafts to it from paper and gunpowder, a long flight crafts from what is carried, !unload keeps the materials for one round; 0 = off' },
  autoRockets: { kind: 'boolean', default: false, description: 'by day, idle at home under fireworksKeep: craft rockets from the home chests into the fireworks box' },
  elytraSpare: { kind: 'boolean', default: true, description: 'a trip the elytra does not cover first puts on a better one: carried, out of a carried box, or out of the home chests in reach (the worn one is carried back)' },
  autoElytra: { kind: 'boolean', default: false, description: 'by day, idle at home with the elytra under 100 uses over its worn limit: a better one out of the carried boxes or the home chests' },
  autoRepair: { kind: 'boolean', default: false, description: 'renew at an anvil within 24 blocks when it saves time, never the last renewal: a low elytra idle at home (one with Mending only when nothing mends it and it is worn), in a build the elytra and set-aside pickaxes' },
  repairSpares: { kind: 'boolean', default: false, description: 'idle at home by day, renew a worn spare elytra without Mending (carried or in the chests at home) with phantom membranes at an anvil within 24 blocks, else join two plain worn spares in the crafting grid; never places an anvil' }, // decision 0121 addendum 6
  // takeoff and roofs, the rocket economy, fly-then-walk (docs/flight.md)
  flyTakeoffRun: { kind: 'number', default: 12, min: 2, max: 64, integer: true, unit: 'blocks', description: 'flight: the sky over the start and over this many blocks along the takeoff heading must be free up to the cruise height (an unknown cell counts as a roof), else !fly refuses and goto / come walk to open sky first' },
  flyRetryBlocks: { kind: 'number', default: 32, min: 8, max: 256, integer: true, unit: 'blocks', description: 'flight: goto / come that walk because the sky is closed try the takeoff again every this many blocks of walking' },
  flyMaxClimb: { kind: 'number', default: 120, min: 20, max: 250, integer: true, unit: 'blocks', description: 'flight: the climb never goes higher than this above the start; a longer glide is topped up with a rocket on the way (about 31 blocks of height, 310 of glide, each)' },
  flyMargin: { kind: 'number', default: 15, min: 0, max: 60, integer: true, unit: 'blocks', description: 'flight: the cruise fires a rocket only when the glide ahead would reach the approach entry with less than this much height to spare (less for short glides: distance / 30 - 5, none under 150 blocks)' },
  flyLandSearch: { kind: 'number', default: 48, min: 4, max: 128, integer: true, unit: 'blocks', description: 'flight: goto / come land on the nearest landable cell (open sky, a plain top with level neighbours) within this many blocks of the goal and walk the rest' },
  // long falls and the water bucket clutch (docs/movement.md "Falls", docs/dev/pathfinding.md "Long falls")
  longFalls: { kind: 'boolean', default: true, description: 'walks may drop more than 3 blocks if the fall leaves fallMargin health (not burning, no hostile near)' },
  fallMargin: { kind: 'number', default: 8, min: 1, max: 20, integer: true, unit: 'HP', description: 'longFalls: health a planned fall must leave' },
  clutch: { kind: 'boolean', default: true, description: 'a fall that would kill or eat most HP above fallMargin: water from a hotbar bucket, picked up again' },
  clutchMaxDrop: { kind: 'number', default: 40, min: 4, max: 200, integer: true, unit: 'blocks', description: 'clutch: deepest drop a walk plans with a clutch' },
  hostileFallHp: { kind: 'number', default: 0, min: 0, max: 6, unit: 'HP', description: 'longFalls: HP a planned fall may cost with a hostile within 16 (0 = none); the fall must also leave fallMargin + 7, never a clutch then' },
  detourFallHp: { kind: 'number', default: 2, min: 0, max: 6, unit: 'HP', description: 'longFalls: HP a fall may cost to save a walk round it (0 = off)' }, // F23, F24 (default 2): decision 0070
  flyLandProbes: { kind: 'number', default: 16, min: 1, max: 64, integer: true, description: 'flight: walking plans tried from landing cells near the goal before landing on unconfirmed dry ground' },
  flyHoldS: { kind: 'number', default: 30, min: 5, max: 300, integer: true, unit: 's', description: 'flight: hold high near a goal not loaded yet this long, then land on the nearest dry ground' },
  flyHeadroom: { kind: 'number', default: 4, min: 3, max: 20, integer: true, unit: 'blocks', description: 'flight: least roof height over the feet for a landing under a roof' },
  flyOverhangDepth: { kind: 'number', default: 10, min: 0, max: 24, integer: true, unit: 'blocks', description: 'flight: deepest landing under a roof (0 = never)' },
  flySneakLand: { kind: 'boolean', default: true, description: 'flight: sneak through the touchdown (the slide stops at edges)' },
  flyLedgeTakeoff: { kind: 'boolean', default: true, description: 'flight: step off an edge when the jump takeoff is blocked or the start is a small platform' },
  flyVerticalTakeoff: { kind: 'boolean', default: true, description: 'flight: go straight up the open column over the bot when the jump takeoff is blocked on every heading (trees, walls, a shaft)' },
  glideDown: { kind: 'boolean', default: true, description: 'an unreachable goto / come with the goal far below glides down when a simulated glide lands' },
  glideDownMinDrop: { kind: 'number', default: 10, min: 4, max: 200, integer: true, unit: 'blocks', description: 'glide down: the goal at least this far below the feet' },
  glideDownMinDistance: { kind: 'number', default: 16, min: 4, max: 400, integer: true, unit: 'blocks', description: 'glide down: the goal at least this far away horizontally' },
  flyHighCruise: { kind: 'text', default: 'auto', values: 'auto|always|off', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'auto' && v !== 'always' && v !== 'off') throw new SettingError(`flyHighCruise must be auto, always or off, got "${raw}"`); return v; }, description: 'flight: cruise over the build limit (y 328, nothing to hit) until the descent; auto only for long trips over unknown terrain that need nearly that height anyway (it costs rockets)' },
  flyDescent: { kind: 'text', default: 'auto', values: 'auto|dive|spiral', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'auto' && v !== 'dive' && v !== 'spiral') throw new SettingError(`flyDescent must be auto, dive or spiral, got "${raw}"`); return v; }, description: 'flight: from high up, dive steeply and pull out (simulated first; auto from 24 over the approach, dive from 16) or circle down (spiral)' },
  flyLandStyle: { kind: 'text', default: 'auto', values: 'auto|flare|brake', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'auto' && v !== 'flare' && v !== 'brake') throw new SettingError(`flyLandStyle must be auto, flare or brake, got "${raw}"`); return v; }, description: 'flight: land by flare (zoom up, settle), brake (stop over the cell, sink down) or auto (brake where the flare cannot)' },
  flyRoute: { kind: 'text', default: 'auto', values: 'auto|off', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'auto' && v !== 'off') throw new SettingError(`flyRoute must be auto or off, got "${raw}"`); return v; }, description: 'flight: the route planner lands where the flare and the brake cannot (a slot 2 high, a hole, a 1x1 shaft) and takes off where no other takeoff can (auto); off keeps the flare / brake landings only' },
  flyCorridor: { kind: 'text', default: 'auto', values: 'auto|off', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'auto' && v !== 'off') throw new SettingError(`flyCorridor must be auto or off, got "${raw}"`); return v; }, description: 'flight: a long !fly to a covered goal (a cave, a chamber) follows the coarse layer\'s corridor: the cruise to a cave mouth or a shaft, the bores flown where they are 3 high, the rest walked (auto, when the layer is there); off flies the cruise only' },
  flyCave: { kind: 'text', default: 'off', values: 'off|on', parse: (raw: string) => { const v = raw.trim().toLowerCase(); if (v !== 'off' && v !== 'on') throw new SettingError(`flyCave must be off or on, got "${raw}"`); return v; }, description: 'flight: powered flight underground (a corridor\'s cave stretches, !fly via / route) in the cave style: short windows from floor to floor, no rocket past the cleared plan, a stop and a sink when the plan runs out; off (the default) walks underground. It killed the bot once: on only after it has passed the cave benchmark' },
  flyCaveExit: { kind: 'boolean', default: false, description: 'flight: with flyCave on, a takeoff under a roof with no recorded path flies out along a line drawn through the cave to open sky, when its simulation at every burn clears, instead of walking out' },
  flyLearned: { kind: 'boolean', default: false, description: 'flight: with flyCave on, a takeoff under a roof flies out along a path recorded with !learn that left the ground where the bot stands, when its simulation at every burn clears' },
  flyLearnedEntry: { kind: 'boolean', default: false, description: 'flight: with flyCave on, a flight to a goal under a roof ends along a path recorded with !learn that came in from open sky and stood again by the goal, when its simulation from every state the hand-over allows clears' },
  flyCaveEntry: { kind: 'boolean', default: false, description: 'flight: with flyCave on, a flight to a goal under a roof with no recorded path ends along a line drawn through the cave from open sky down to the goal, when its simulation from every state the hand-over allows clears' },
  flyCaveHop: { kind: 'boolean', default: false, description: 'flight: with flyCave on, a trip between two places under one roof is flown along a line drawn through the cave without leaving it, when its simulation at every burn stands by the goal' },
  flyCaveWindows: { kind: 'boolean', default: false, description: "flight: with flyCave on, the walk from a landing along the landing probe's way flies the stretches under a roof where a window proven beside the walk is faster than walking them" },
  flyKitBurn: { kind: 'boolean', default: true, description: 'flight: the climb, the cruise, the planned landings and takeoffs and their proofs think in the burn of the rockets in the hotbar (a crafted rocket: 19 to 31 ticks); off: the plain 9 to 21' }, // Track FR5: on by default
  flyLandOver: { kind: 'boolean', default: true, description: 'flight: a descent circle stays 3 over what stands under it, and a landing with roofs or trees round it is flown in over them and straight down; the nearest safe ground is never a fence top or a roof (off: the circle down to 6 over the landing whatever stands there)' },
  flyLandMobs: { kind: 'boolean', default: false, description: 'flight: the landing looks at hostile mobs: no cell within 12 blocks of a creeper, cells near other hostiles cost seconds, a creeper coming into its blast range of the touchdown moves the landing (a go-around), and the reflex strikes what is in reach while the body sinks' },
  flyWayDown: { kind: 'boolean', default: false, description: 'flight: a landing lies under the open sky (a roof is a roof however high) and has a simulated way down; a goal under a roof is searched out to its cave\'s mouth; a landing with something standing round it is flown in over that and straight down' },
  flyRecheckBlocks: { kind: 'number', default: 24, min: 4, max: 256, integer: true, unit: 'blocks', description: 'flight: a long walk looks for a takeoff again every this many blocks walked (0 checks while the goal is under flyMin)' },
  flyPreferRatio: { kind: 'number', default: 1.5, min: 1, max: 10, description: 'flight: walk to a takeoff site and fly when the whole walk would take this many times longer' },
  flySiteSearch: { kind: 'number', default: 48, min: 0, max: 96, integer: true, unit: 'blocks', description: 'flight: look this far around for a takeoff site to walk to when the takeoff here is refused (0 = never)' },
  // the server as a test bench (docs/runbook.md "The Realm as a test server", decision 0075)
  // Two rows only: the panel state budgets (panel-inventory.test.ts) leave no room for more; the run limits are
  // constants (skills/test/series.ts TEST_LIMITS).
  testMode: { kind: 'boolean', default: false, description: '!test runs and the recovery after a death; needs cheats on and the bot op\'d (off: no command is sent)' },
  testKit: { kind: 'text', default: 'start', values: 'start|file|item [n] [@slot], ...', parse: (raw: string) => parseTestKitSetting(raw), description: 'what each test run restores: start (carried at the series start), file (tests/kit.json) or a list' },
  // decision 0152 (docs/processes.md "The watchdog", docs/queue.md "The brake")
  stallMinutes: { kind: 'number', default: 10, min: 0, max: 240, integer: true, unit: 'min', description: 'a job that gets nowhere this long is stopped as failed (0 = never); waiting on purpose does not count' },
  brake: { kind: 'boolean', default: true, description: 'after 3 deaths in 30 min, 3 failed queued jobs in a row or 6 reconnects in 10 min, stop working until !brake release' },
  // decision 0153 (docs/queue.md "Retries")
  retryMax: { kind: 'number', default: 2, min: 0, max: 5, integer: true, description: 'a queued job a restart, a lost connection, a death or a passing fault cut short goes on again this many times (0 = never)' },
  resumeTyped: { kind: 'boolean', default: false, description: 'a typed command a restart or a death cut short goes into the queue and on (off: the bot says how to go on)' },
  // decision 0155 (docs/commands.md "Who may do what", docs/panel.md "Sign-in"): the members, and the panel's old token link
  members: { kind: 'text', default: 'none', values: 'names|none', parse: (raw: string) => { try { return parseMembers(raw); } catch (e) { throw new SettingError(e instanceof Error ? e.message : String(e)); } }, description: 'players who may use every command except settings, roles, the brake, !run, !test, !quit, !design and the world commands !fill, !empty, !clone, !structure, !undo (gamertags or xuid:<xuid>)' },
  panelTokenLogin: { kind: 'boolean', default: true, description: 'the panel also takes its config token (?token= links, Bearer) as an owner sign-in; off: only signed-in devices' },
  deathNotice: { kind: 'boolean', default: true, description: 'when an owner or member dies: tell them where and how (a whisper) and keep the spot as the waypoint <name>_death' }, // decision 0165 (docs/death.md)
  // decision 0165 addendum (docs/death.md "Fetching your things"): off until it has fetched on the Realm
  recover: { kind: 'boolean', default: false, description: "!recover: fetch an owner's or member's things from where they died and hand them back (to them, else into a chest at home)" },
  recoverTeleport: { kind: 'boolean', default: false, description: "!recover with the bot op'd: bring the things here with a ticking area and /tp instead of going there (cheats on)" },

} as const satisfies Record<string, SettingDef>;

/** `start`, `file` or a kit list (skills/test/kit.ts parseKitText), normalised. */
export function parseTestKitSetting(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === '' || s === 'start' || s === 'default') return 'start';
  if (s === 'file') return 'file';
  try {
    const kit = parseKitText(s);
    if (!kit.length) throw new KitError('empty');
    return formatKit(kit);
  } catch (e) {
    throw new SettingError(`testKit must be start, file or "item [n] [@slot], ..." (${e instanceof Error ? e.message : String(e)}), got "${raw}"`);
  }
}

export type SettingKey = keyof typeof SETTING_DEFS;
export type SettingValue<K extends SettingKey> = (typeof SETTING_DEFS)[K] extends { kind: 'boolean' } ? boolean : (typeof SETTING_DEFS)[K] extends { kind: 'text' } ? string : number; // text
export type SettingValues = { [K in SettingKey]: SettingValue<K> };

export const SETTING_KEYS = Object.keys(SETTING_DEFS) as SettingKey[];

export class SettingError extends Error {
  override name = 'SettingError';
}

/** Case-insensitive key lookup (`guardradius` -> `guardRadius`). */
export function settingKey(name: string): SettingKey | undefined {
  const n = name.trim().toLowerCase();
  return SETTING_KEYS.find((k) => k.toLowerCase() === n);
}

const TRUE = new Set(['true', 'on', 'yes', '1']);
const FALSE = new Set(['false', 'off', 'no', '0']);

/** Parse and validate a value (string from chat / CLI, or a JSON value from a file). Throws SettingError. */
export function parseSettingValue<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> {
  const def: SettingDef = SETTING_DEFS[key];
  if (def.kind === 'boolean') {
    if (typeof raw === 'boolean') return raw as SettingValue<K>;
    const s = String(raw).trim().toLowerCase();
    if (TRUE.has(s)) return true as SettingValue<K>;
    if (FALSE.has(s)) return false as SettingValue<K>;
    throw new SettingError(`${key} must be on or off, got ${show(raw)}`);
  }
  if (def.kind === 'text') return def.parse(typeof raw === 'string' ? raw : String(raw)) as SettingValue<K>;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n) || n < def.min || n > def.max || (def.integer === true && !Number.isInteger(n))) {
    throw new SettingError(`${key} must be ${def.integer ? 'a whole number ' : ''}${def.min}..${def.max}, got ${show(raw)}`);
  }
  return n as SettingValue<K>;
}

export function formatSettingValue(key: SettingKey, v: boolean | number | string): string {
  const def: SettingDef = SETTING_DEFS[key];
  if (def.kind === 'boolean') return v ? 'on' : 'off';
  if (def.kind === 'text' && def.show) return def.show(String(v));
  return String(v);
}

/** `guardRadius 16 (2..64 blocks, default 16): guard: fight hostiles ...` */
export function describeSetting(key: SettingKey, value: boolean | number | string): string {
  const def: SettingDef = SETTING_DEFS[key];
  const range = def.kind === 'boolean' ? 'on|off' : def.kind === 'text' ? def.values : `${def.min}..${def.max}${def.unit ? ` ${def.unit}` : ''}`;
  return `${key} ${formatSettingValue(key, value)} (${range}, default ${formatSettingValue(key, def.default)}): ${def.description}`;
}

export type SettingSource = 'default' | 'file' | 'startup' | 'chat';

export interface RuntimeSettingsOptions {
  /** settings.json; undefined = in memory only. */
  file?: string;
  log?: Logger;
}

export class RuntimeSettings {
  readonly file: string | undefined;
  private readonly values: SettingValues;
  private readonly sources = new Map<SettingKey, SettingSource>();
  /** What settings.json holds (only values set with !set); unknown keys from the file are kept as they were. */
  private persisted: Record<string, unknown> = {};
  private readonly listeners = new Set<(key: SettingKey, value: boolean | number | string, old: boolean | number | string) => void>();
  private readonly log: Logger;

  constructor(opts: RuntimeSettingsOptions = {}) {
    this.file = opts.file;
    this.log = opts.log ?? silentLogger;
    this.values = Object.fromEntries(SETTING_KEYS.map((k) => [k, SETTING_DEFS[k].default])) as SettingValues;
  }

  /**
   * Defaults, then the file (if it exists). Invalid JSON is an error (exit 2 in the CLI, like a bad
   * config file); an unknown key or a value out of bounds is logged and ignored (kept in the file).
   */
  static open(file: string | undefined, opts: { log?: Logger } = {}): RuntimeSettings {
    const s = new RuntimeSettings({ file, log: opts.log });
    if (file && existsSync(file)) s.loadFile(file);
    return s;
  }

  private loadFile(file: string): void {
    let raw: unknown;
    try {
      const text = readFileSync(file, 'utf8');
      raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch (e) {
      throw new SettingError(`settings file ${file}: not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SettingError(`settings file ${file}: expected a JSON object`);
    this.persisted = { ...(raw as Record<string, unknown>) };
    for (const [name, v] of Object.entries(this.persisted)) {
      if (name.startsWith('$')) continue; // $comment, $schemaVersion
      const key = settingKey(name);
      if (!key) {
        this.log.warn(`settings file ${file}: unknown setting "${name}" ignored`);
        continue;
      }
      try {
        this.assign(key, parseSettingValue(key, v), 'file');
      } catch (e) {
        this.log.warn(`settings file ${file}: ${e instanceof Error ? e.message : String(e)}; using ${formatSettingValue(key, this.values[key])}`);
      }
    }
  }

  get<K extends SettingKey>(key: K): SettingValue<K> {
    return this.values[key];
  }

  source(key: SettingKey): SettingSource {
    return this.sources.get(key) ?? 'default';
  }

  /** All values (a copy, for status and tests). */
  snapshot(): SettingValues {
    return { ...this.values };
  }

  /** A value from config.json or the command line: wins at start-up, is not written to the file. Throws SettingError. */
  applyStartup(key: SettingKey, raw: unknown): void {
    this.assign(key, parseSettingValue(key, raw), 'startup');
  }

  /** `!set key value`: validate, apply live, persist. Returns the new value. Throws SettingError. */
  set<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> {
    const v = parseSettingValue(key, raw);
    this.assign(key, v, 'chat');
    this.persisted[key] = v;
    this.save();
    return v;
  }

  /** `!set key default`: back to the built-in default and removed from the file. */
  reset(key: SettingKey): boolean | number | string {
    const def = SETTING_DEFS[key].default;
    this.assign(key, def, 'default');
    delete this.persisted[key];
    this.save();
    return def;
  }

  onChange(fn: (key: SettingKey, value: boolean | number | string, old: boolean | number | string) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private assign(key: SettingKey, v: boolean | number | string, source: SettingSource): void {
    const old = this.values[key];
    (this.values as Record<SettingKey, boolean | number | string>)[key] = v;
    this.sources.set(key, source);
    if (old !== v) {
      for (const fn of [...this.listeners]) {
        try {
          fn(key, v, old);
        } catch (e) {
          this.log.warn(`setting ${key} listener failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }

  /** Write settings.json atomically (temp file + rename). A failure is logged; the live value stays. */
  private save(): void {
    const file = this.file;
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.persisted, null, 2)}\n`, 'utf8');
      renameSync(tmp, file);
    } catch (e) {
      this.log.warn(`could not write ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export interface SettingsFileInput {
  /** --settings <file> */
  flag?: string | undefined;
  /** env BEDROCKBOT_SETTINGS */
  env?: string | undefined;
  /** The config file path in use (read or not), from locateConfig; undefined with --no-config. */
  configPath?: string | undefined;
  cwd: string;
  /** Repository root (settings never go inside it). */
  repoRoot?: string;
}

/**
 * Where settings.json lives: --settings > BEDROCKBOT_SETTINGS > next to the config file
 * (`<config dir>/settings.json`). With --no-config and neither of the first two: undefined (in memory).
 * An explicit path inside the repository is an error; a derived one is dropped with `warning`.
 */
export function resolveSettingsFile(i: SettingsFileInput): { file: string | undefined; warning?: string } {
  const repo = i.repoRoot ?? REPO_ROOT;
  const explicit = i.flag ?? i.env;
  if (explicit) {
    const file = isAbsolute(explicit) ? explicit : resolve(i.cwd, explicit);
    if (isInside(file, repo)) throw new SettingError(`settings file ${file} is inside the repository; keep it next to your config file (outside the repo)`);
    return { file };
  }
  if (!i.configPath) return { file: undefined };
  const file = join(dirname(i.configPath), 'settings.json');
  if (isInside(file, repo)) return { file: undefined, warning: `config file is inside the repository; runtime settings are not persisted (use --settings <file> outside it)` };
  return { file };
}

/**
 * Start-up overrides from config.json (`settings` block, `nudgeInterval`) and the command line
 * (`--set key=value` repeatable, `--nudge-interval`), applied in that order (the CLI wins).
 * Throws SettingError on an unknown key or a bad value.
 */
export function applyStartupSettings(s: RuntimeSettings, src: { config?: Record<string, unknown> | undefined; configNudge?: number | undefined; cliSet?: readonly string[] | undefined; cliNudge?: string | undefined }): void {
  for (const [name, v] of Object.entries(src.config ?? {})) {
    const key = settingKey(name);
    if (!key) throw new SettingError(`config settings.${name}: unknown setting (${SETTING_KEYS.join(', ')})`);
    s.applyStartup(key, v);
  }
  if (src.configNudge !== undefined) s.applyStartup('nudgeInterval', src.configNudge);
  for (const kv of src.cliSet ?? []) {
    const m = /^([^=\s]+)\s*=\s*(.*)$/.exec(kv);
    if (!m) throw new SettingError(`--set expects key=value, got "${kv}"`);
    const key = settingKey(m[1]!);
    if (!key) throw new SettingError(`--set ${m[1]}: unknown setting (${SETTING_KEYS.join(', ')})`);
    s.applyStartup(key, m[2]);
  }
  if (src.cliNudge !== undefined) s.applyStartup('nudgeInterval', src.cliNudge);
}

/** Key under which index.ts hands the RuntimeSettings to a task (TaskContext.values; base.ts has no field for it yet). */
export const SETTINGS_VALUE_KEY = '$settings';

/** The task's settings: the CLI's instance, or a fresh in-memory one (tests, tasks created directly). */
export function settingsFromValues(values: Readonly<Record<string, unknown>>): { settings: RuntimeSettings; own: boolean } {
  const s = values[SETTINGS_VALUE_KEY];
  return s instanceof RuntimeSettings ? { settings: s, own: false } : { settings: new RuntimeSettings(), own: true };
}

function show(v: unknown): string {
  return typeof v === 'string' ? `"${v}"` : (JSON.stringify(v) ?? 'undefined');
}
