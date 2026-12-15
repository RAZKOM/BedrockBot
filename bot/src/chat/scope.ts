// Which command a line belongs to (decision 0118 addendum "Replies kept to their own command", docs/discord.md
// "Which lines are a command's"). Every command line Chat.handle runs gets a scope: the handler runs inside it, so what
// it says during the call, what its promises and timers say later, and what the user processes it added say (the
// process manager runs them in the scope they were added in) all carry it. A line said outside any scope (a chore, a
// reflex, the night, a reconnect) belongs to no command.
//
//   const s = newScope('discord', '!goto home');
//   chat.handle(line, true, s);           // the handler, its replies, its processes' lines: all in s
//   currentScope() === s                  // in the say() wrappers: is this line that command's?
//
// The scope rides on Node's AsyncLocalStorage, so it follows promise continuations and timers made inside it without
// any caller passing it on. The one way it goes wrong is a long-lived thing made inside a command (a task rebuilt by
// `!mode`, a socket opened by a reconnect): what that says later carries the command's scope. The users bound that by
// time (the Discord follow ends after FOLLOW_MS; a queued job's watch ends with the job) and the places known to do it
// open their resources outside any scope (outsideScope).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Role } from './roles.ts';
import { cutWords } from './style.ts';
import { outsideTrip } from './trip-stop.ts';

/** Where a command line came from: the game chat, the server console, the panel, Discord, the job queue. */
export type ScopeVia = 'chat' | 'console' | 'panel' | 'discord' | 'queue';

export interface CommandScope {
  /** This run's sequence (never reused while the bot runs). */
  readonly id: number;
  readonly via: ScopeVia;
  /** The command line (cut to 120 characters; for the log and tests). */
  readonly command: string;
  readonly at: number;
  /**
   * Who typed the line in the game, when it came from the game (not the panel, Discord or the queue): a player's
   * replies are whispered to them (chat.ts, docs/chat-style.md "Levels and channels"), the console's go to the chat.
   */
  readonly asker?: { readonly kind: 'player'; readonly name: string } | { readonly kind: 'console' };
  /**
   * The role of whoever sent the line (chat/roles.ts): the dispatch checks every command of the scope against it, so a
   * step the command dispatches later (an obtain job's, a plan's) is checked as that command. Undefined: the sender's.
   */
  readonly role?: Role;
  /**
   * Who sent it, as the panel knows people (decision 0155 "Addendum: whose replies"): `player:<name>` (lower case),
   * `discord:<id>`, `token`. The panel shows the command's replies that were not said in the public chat to that
   * person's devices (and to owners) only. Undefined: the game asker's (`player:<name>`), else nobody's but the owners'.
   */
  readonly person?: string;
}

const store = new AsyncLocalStorage<CommandScope>();
let nextId = 1;

export function newScope(via: ScopeVia, command: string, at = Date.now(), asker?: CommandScope['asker'], role?: Role, person?: string): CommandScope {
  return { id: nextId++, via, command: cutWords(command, 120), at, ...(asker ? { asker } : {}), ...(role ? { role } : {}), ...(person ? { person } : {}) };
}

/**
 * The id the next scope gets (none is made). Track B30: two marks around a call bound the scopes that call made (a build's
 * dispatched step, when the build runs in no command's scope): a process in a later scope is another command's.
 */
export function scopeMark(): number {
  return nextId;
}

/** `player:steve`: the person key of a player (chat/scope.ts CommandScope.person). */
export const playerPerson = (name: string): string => `player:${name.toLowerCase()}`;

/** The person a command's lines belong to: its own, else the player who typed it in the game. */
export function personOf(s: CommandScope | undefined): string | undefined {
  if (!s) return undefined;
  if (s.person) return s.person;
  return s.asker?.kind === 'player' ? playerPerson(s.asker.name) : undefined;
}

/** The command the running code belongs to, or undefined (a line from nobody's command). */
export function currentScope(): CommandScope | undefined {
  return store.getStore();
}

/**
 * Run `fn` in scope `s`; with no scope, outside every scope (so a line is never given to the caller's command). Outside
 * every trip too (chat/trip-stop.ts, Track FR6): the process manager runs each process here, and a chore a trip's walk
 * resumed is no step of that trip.
 */
export function inScope<T>(s: CommandScope | undefined, fn: () => T): T {
  return outsideTrip(() => (s ? store.run(s, fn) : store.exit(fn)));
}

/** Run `fn` outside every scope (and every trip): what it starts (a socket, a timer) belongs to no command. */
export function outsideScope<T>(fn: () => T): T {
  return outsideTrip(() => store.exit(fn));
}

/** Track MP2: the answers a command said would come after its call (answerLater), by scope. */
const later = new WeakMap<CommandScope, Promise<unknown>>();

/**
 * Track MP2: the running command's answer comes when `p` settles (a slash command's result after the runner's pace and
 * the server's answer: `!run`, `!test cmd`). The panel's POST /api/cmd waits for it (health/panel/index.ts
 * ANSWER_LATER_MS) in place of the first line's short wait, so the result comes back to the caller however long the
 * command waited for its turn. Outside a command's scope it does nothing.
 */
export function answerLater(p: Promise<unknown>, s: CommandScope | undefined = currentScope()): void {
  if (s) later.set(s, p);
}

/** Track MP2: what the command of scope `s` said it answers after (answerLater), or undefined. */
export function laterAnswer(s: CommandScope): Promise<unknown> | undefined {
  return later.get(s);
}
