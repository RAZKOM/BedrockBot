# Chat style: colours, framed multi-line blocks, and the /me, /say and /tellraw routes

**Read this before you print more than one line, want a colour, or add a command or a setting.** The
style lives in one place (`bot/src/chat/style.ts`); everything else asks it. If you find yourself typing a
section sign (`§`), counting characters for a chat limit (the limits are in BYTES), or writing `if (chatLines)`, stop: one of the
recipes below does it for you.

Decision record: [decisions/0050-chat-style.md](decisions/0050-chat-style.md). What it looks like in your
own client: type `!colors` in game.

## The three switches (settings, all off or `chat` by default)

| Setting | Does | Default |
|---|---|---|
| `chatColor` | Every reply is coloured: commands aqua, numbers gold, one verdict word (done / failed / no path), a trailing `(note)` gray | off |
| `chatLines` | Long structured answers (`!help`, `!help all`, `!help settings`, `!set`) are a few multi-line messages with headings, instead of one packed line each | off |
| `chatVia` | How replies are sent, see "Routes": `chat` (`<Bot> text`), `me` (`* Bot text`, no operator needed), `say` (`[Bot] text`, operator) or `tellraw` (no name in front, operator). A refused route falls back to chat | `chat` |

Defaults stay off in code so every test and every other task is unchanged. The owner turns them on after
`!colors` shows the client draws them: `!set chatColor on`, `!set chatLines on`, `!set chatVia me` (or `say`,
`tellraw`). Settings are live: the next reply uses them.

## Layers

```
command code            reply('text')  |  chat.layout(plain, build)  |  chat.paint(tone, text)
        |
Chat.say()  (chat/chat.ts)   the line's level, topic and channel (see "Levels and channels"): hidden, or on to
        |                      rate limit 8 / 10 s (past it: the reply queue), hint, then finish():
        |                      cut to the reply limit, colorize() if chatColor, fitWire() <= 480 BYTES
        |
Chat.send()                  /tell "<asker>" text (a reply to a player) | chat packet | /me text | /say text |
                             /tellraw @a {"rawtext":[...]}  (chat/route.ts)
```

| File | What |
|---|---|
| `bot/src/chat/style.ts` | **The only file that builds `§` codes.** `Tone`, `paint`, `colorize`, `strip`, `fitWire`, `Doc`, `wireSize` (bytes), the limits `MAX_WIRE` (480) and `DOC_MESSAGE` / `DOC_TELLRAW` (440), `RULE_WIDTH` |
| `bot/src/chat/help-rich.ts` | `!help` / `!help all` / `!help <cmd>` / `!help settings` / `!set` as Docs, built from the registered metadata |
| `bot/src/chat/commands-style.ts` | `!colors` (the demo and the route line) |
| `bot/src/chat/route.ts` | `routeCommand` (the only builder of /me, /say, /tellraw), `commandRequestPacket`, `SlashRoute` (the pause after a refusal), `ROUTE_INFO` (what each route looks like), `SLASH_MAX` (480 bytes) |
| `bot/src/chat/chat.ts` | `styleSource`, `styleMode()`, `paint()`, `layout()`, `routeStatus()`, `finish()`, `send()`; `levelSource`, `onSaid()`, `channelShows()`, `whisperStatus()` (see "Levels and channels") |
| `bot/src/chat/levels.ts` | levels, channels, topics, `at()`, `!verbose` (`verboseCommand`), the settings reader (`settingsLevels`) |
| `bot/src/chat/help.ts` | `SETTING_GROUPS`: every setting in exactly one group (a unit test fails otherwise) |
| `bot/test/unit/chat/style.test.ts` | the unit tests and the two guards |
| `bot/test/e2e/chat-style.test.ts` | what the server relays and drops (re-measure after every BDS bump), and the /me, /say and /tellraw routes against bds-dev |

## Recipes

### A one-line reply (almost always)

```ts
reply('goto: no path to 100 64 -50 (blacklisted, try !come)');
```

Nothing else. With `chatColor` on, `colorize()` makes the command aqua, the numbers gold, `no path` red and
the trailing note gray. Write replies as you did before; keep the verdict word near the start; put side notes
in a trailing `(parenthesis)`.

### You know what a word means and the guess would be wrong

```ts
reply(`${chat.paint('bad', 'refused')}: ${name} is not yours`);
```

`chat.paint(tone, text)` is the text itself when `chatColor` is off. A reply with a painted part is sent as it
is (no second automatic pass), so paint every part that matters.

### A list, a table, several parts (help, stock, chests, waypoints)

```ts
for (const m of chat.layout(oldLines, (d) => {
  d.title('stock', `${rows.length} items`);
  d.section('tools');
  d.pairs(rows.map((r) => ({ key: r.name, value: String(r.n) })));
  d.note('!bring <item> fetches one');
})) reply(m);
```

`chat.layout(plain, build)` returns `plain` untouched when `chatLines` is off (keep the lines you had: tests
and the panel compare them) and the Doc's messages when it is on. Write both once; never branch on the modes
yourself. `Doc` strips `§` from everything you pass in and lays the block out:

```
========== settings 1/5 ==========      every message opens with a rule: the title, and the page when there are several
67 · mode normal                         the title's detail (gray), first message only
safety                                   a section heading
fleeHealth 12  guardRadius 16 ...        pairs, packed to the width (tellraw: one per line)
walking (cont.)                          a section that runs on repeats its heading
...
!set <key> explains one ...              the note
==============================           the last message closes with a plain rule
```

- A Doc **with a title is framed**; one without (`!help <cmd>`, a few lines) is not. `new Doc(mode, { frame: false })` turns it off.
- Messages are packed to 440 BYTES (`DOC_MESSAGE`), a line is never split, and a small section (up to half a message) is
  never split at all; a big one starts only where its heading and first three lines fit.
- On the **tellraw route** (`mode.tellraw`) every `pairs` entry is a line of its own, and sizes are counted the way
  the JSON string counts them (a newline and a quote are 2), so the command always fits (`DOC_TELLRAW`).
- The page labels (`2/5`) are the pagination: there is no `!set 2`, the pages arrive together, one reply each
  (5 of the 8 per 10 seconds).

Doc building blocks: `title(name, detail?)`, `section(name, detail?)`, `item(cmd, text)`, `line(text)`,
`dim(text)`, `tone(tone, text)`, `tokens(list)`, `pairs([{key, value}])`, `note(text)`.

### A new command

Register it with `tier`, `group`, `help`, `example` (and `auto` when it also happens by itself). `!help`,
`!help all` and `!help <cmd>` are generated from that; nothing in help-rich.ts changes. The `ux.test.ts`
guards fail when a command is missing from `!help all`.

### A new setting

Add it to `SETTING_DEFS` **and to a group in `SETTING_GROUPS`** (`bot/src/chat/help.ts`). `!set` and
`!help settings` list from the groups; a unit test fails when a setting is in none (or in two). Give it a
`description` that works as the one-line explanation `!set <key>` prints.

## Rules

1. **No `§` literal outside style.ts.** A guard test scans `bot/src` and fails on any other file with a
   section sign, except an allow-list of files that only strip codes from names. Do not add to the list for a
   colour; use `paint` / `Doc`.
2. **No mode branching.** Do not read `chatColor`, `chatLines` or `chatVia` in a command. `chat.layout`,
   `chat.paint` and `Chat.say` read them.
3. **The text is complete without colour.** Tests compare `strip(message)`. Never put information only in a
   colour (a red word that is not also a word).
4. **Messages are at most 480 BYTES with their codes** (see Limits; `wireSize(s)` counts them, a `§` is 2). `Chat.say`
   guarantees it (`fitWire` falls back to the plain text); Doc packs to it. Never measure with `.length`, and do not send
   long text around `say`.
5. **8 messages per 10 seconds** (`maxReplies`), chat and whispers together. A Doc of 4 messages uses half. Do not
   turn a one-line reply into a Doc without need; `!help settings` is 4 messages, a table of 30 rows should not be 12.
   Past the limit a reply waits (see "The reply queue"); it is not lost, but it is late. A job's progress lines get at
   most half of the window (see "Which line goes first").
6. **Dark colours are not used** (the chat background is dark): the tones in `style.ts` are the palette.
7. **Counts agree with their noun**: `plural(n, 'section')` in style.ts says `1 section` and `3 sections`
   (`plural(n, 'entry', 'entries')` for an irregular plural); never `${n} sections` (a build's log said `1 sections`).
   **A one-line reply that lists things fits the reply limit by itself**: whole items, the rest as `and N more`
   (`!get <unknown>`: catalog.ts `unknownReply`). The chat layer's cut is the last resort and ends inside the list.
8. **Reuse the tones.** `cmd` aqua, `ok` green, `bad` red, `warn` yellow, `num` gold, `dim` gray, `head` gold
   bold, `sub` yellow bold, `name` purple. A new tone is a change to `CODE` in style.ts, not a literal elsewhere.
9. **A player reads words, not codes** (next section).

## Reason codes in a line

The skills and the processes return reason codes (`container_full`, `no_table`, `protected_area`): the queue, the
tests and the logs read them. A line a player reads says words. Write the words in the line where you can (`!put`'s
`it is full`); `Chat.say` is the backstop: every line it sends, and an end line's own short words, has each code
standalone in it (not part of a name such as `minecraft:...`, a path or a longer word) put in words by
`chat/code-words.ts codeWords` (`craft: failed (no_table)` reaches the game as `craft: failed (no table)`;
`not_a_container:<block>` as `<block> is no container`). A `!say` text (`to: 'chat'`) goes as typed; the log and the
`SkillResult`s keep the codes.

A new code gets its words in `CODE_WORDS`: a guard test (rf55.test.ts) fails on a `reason: '<code>'` in `bot/src` or a
member of an exported `...Reason` union with no words there, and on a key that is an item name. The navigator's
rules have their own words (`reach.ts RULE_WORDS`: a goto's answer names what a rule forbids, never the rule;
[dev/pathfinding.md](dev/pathfinding.md) "The owner's rules"). A failed job's head stays: `goto: no waypoint "x" (!wp
list)` (the queue reads `<job>: no waypoint` as a failure, `tasks/process/result.ts`).

## Levels and channels

Decision record: [decisions/0151-message-levels-and-channels.md](decisions/0151-message-levels-and-channels.md).
Every line `Chat.say` gets has a **level** and a **topic**, and goes to a **channel** that shows the lines at or
under its level. A busy job no longer fills the public chat: the chat gets the questions, the alerts and the one
end line of each job; the person who asked gets a little more, as a whisper.

| Level | What | Examples |
|---|---|---|
| `quiet` | questions, alerts, the one end line of a job | `get iron: done 3 of 3`, a death, "help me out", an `!yes` / `!no` question |
| `normal` | quiet + one start line and the major steps | `flying to home (300 blocks, about 25 s; ...)`, `walking to a takeoff site for home` |
| `verbose` | normal + the reasons for each step | a skipped cell and why, a chore's progress |
| `debug` | everything else | |

The topic is the command the line belongs to (`!get wood 16` -> `get`), or `other` for a line said outside a
command (a chore, a reflex).

| Channel | Gets | Default level | Setting |
|---|---|---|---|
| `chat` | the public game chat: lines of no command (chores, alerts) and of panel, Discord and queue commands | `quiet` | `verboseChat` |
| `whisper` | the lines of a command a player typed in the game, whispered to that player (`/tell "<player>" ...`) | `normal` | `verboseWhisper` |
| `discord` | the Discord bot's copy of a line (docs/discord.md) | `normal` | `verboseDiscord` |
| `panel` | the panel's bot-chat list: a reply to a command on the sender's own devices (and every owner's), a line of no command or heard in the game chat on every device (docs/panel.md "The bot chat") | `verbose` | `verbosePanel` |
| `console` | the lines of a command typed in the server console (`tell <bot> !...`), in the chat: the e2e suites type there | `debug` | `verboseConsole` |
| `log` | the bot's log (`said [level topic] channel: text`) | `debug` | `verboseLog` |

`verboseTopics` (default `discord:build=verbose whisper:build=verbose`, or `none`) sets one topic on one channel:
`whisper:fly=verbose` shows every fly line to whoever asked for a flight and leaves the rest at the channel's level.
The default keeps `!build`'s step lines (they carry no level) on Discord and in the whisper as they were.

**How a line gets its level** (first that applies):

1. a tag with the line: `reply(text, 'quiet')`, `chat.say(text, 'quiet')`, or `{ level, topic }`;
2. `at(level, fn)` (levels.ts) around code that holds a plain `(m: string) => void` callback: what `fn` says
   synchronously gets the level (the death line, the night pause, a process's end line);
3. `normal` while the command's `run` is running: the answer of an instant command (`!pos`, `!help`) and the start
   line of a job;
4. `quiet` for `sayKept` (a job's end line and a question kept past a busy window);
5. else `verbose`: an untagged line said later (a job's progress, a chore) is not in the quiet chat.

So a new command needs no tag for its answer or its start line, and **tags its end line `END_LINE`** (`quiet` with the
end-line flag, below; `END_ALERT` for a failure that needs the owner). A wrapper of
`chat.say` takes the tag and passes it on (`(m, tag) => say(m, tag)`); a guard test fails otherwise.

**An end line in the game chat is short** (Track RF52, Realm check 48: an anvil's `made one` line of 151 bytes, a
`!get` end of 130). `endLines(full, short?)` in style.ts: a line within `CHAT_END_BYTES` (80) goes as it is; a longer
one goes whole at `verbose` first (the panel and the log) and its chat form at the end line's tag after it: the job's
own short words when given (`get silk_touch_pickaxe: made one at the anvil (4 levels, slot 14)`), else the line up to
its first `; ` or ` (` (`get diamond_pickaxe: done in 7 s, 1 step`), else cut after a whole word (`chatShort`). The
farm's end line keeps its own rule (`FARM_CHAT_BYTES`, the same 80). The `!get` jobs (`sayEnd` in
chat/commands-get.ts: the take from home, the Silk Touch pickaxe, the ender chest; the obtain job in
commands-kit.ts) say their end so, a failed one at `quiet` with the `alert` priority: a failure an owner's command
ends with reaches the owner (it went at `normal` before, which a panel command's chat never showed, and the job
alerts' `reached no one` line was all that got there).

**Every owner command's end line takes that rule** (Track RF53, Realm check 49: `!craft`'s end with a table placed was
81 bytes, `crafted 1 chest (8 oak_planks used) in 0.9 s; crafting table placed and picked up`, and `!chests scan`'s 96).
`LineTag.end` marks a job's end line, and `Chat.say` and `sayKept` apply `endLines` to it: past 80 bytes the whole line
goes at `verbose` first (the panel and the log, an asker-only line kept to the asker) and the chat gets the short form
at the line's own tag. `end` may be the job's own short words (`{ ...END_LINE, end: scanShort(r) }`: `chests: read 17 of
19 within 24 blocks, 2 unreachable, in 25 s`). The tags are `END_LINE` (`{ level: 'quiet', end: true }`) and `END_ALERT`
(the `alert` priority too), in levels.ts; `asEnd(tag)` adds the flag to any tag. Before, only the `!get` jobs, the
obtain job, the farm and `!unload` had a short form (each its own); the rest sent their end at `quiet` whole. They now
carry the tag: `!craft`, `!compact`, `!chests scan` and `!chests sort`, `!unload`, `!unload junk`, `!put` (a chest and
the ender chest), `!smelt`, `!furnace`, `!enchant`, `!repair`, `!mend`, `!mending`, `!shear`, `!eggs`, `!fish`, `!farm`
(its own short words go in as `end`), `!farm new`, `!mine` (`asEnd` keeps a tag it is given), `!cook`, `!breed`,
`!food`, `!milk`, `!fly` and its trips, `!goto`, `!top`, `!face`, `!come`, `!kill`, `!eat`, `!equip`, `!drop`, `!hold`,
`!offhand`, `!trade`, `!rockets`, `!elytra`, `!quarry`, `!explore`, `!portal`, `!portal build`, `!get obsidian` by lava,
`!light`, `!learn`, `!vault fill` and the re-kit after a death, `!gather`, the stall line of a stuck job, `!recover`,
and the job alerts' `reached no one` end. Two keep their own rules. `!build`'s end is up to 3 lines of 250 bytes with
`!build more` for the rest (Track B5), and so is an instant build's (the operator job: its stop line ends with `!build
resume carries on`): cut at its first `; ` or ` (`, a `stopped at 1234/5000 (25%): out of oak_planks` would lose the
`out of`. The `!test` lines are the answer the test asked for. Status answers, questions and refusals are not end lines
and keep every word (`!vault status`, `!stock`, `!chests`).

**A failed end line keeps its why in the game chat** (Track RF54, Realm check 50: `mine emerald_ore: failed: got 0 of 1
emerald_ore: the emerald_ore I know near is left alone: inside the protected area round home` was cut at 80 bytes to
`... the emerald_ore I know near...`, its reason only in the panel). `failShort` in style.ts makes the short form of a
failure before the head rules, the reason first:

- a line with its state (`<job>: failed: ...`, `<job>: refused: ...`) drops the counts (`got 0 of 1 emerald_ore`,
  `0/3`) and the subject said again (`the emerald_ore I know near is left alone`) and keeps the reason: `mine
  emerald_ore: failed: inside the protected area round home`;
- a failure whose why is in brackets keeps the bracket, the innermost reason when the whole does not fit: `fly: the
  corridor to home failed: the walk leg to 343 58 -53... (unreachable)`, `goto: stopped short (the rest needs a built
  block broken...)`;
- a line that did nothing (`nothing mended`, `made no`, `0/2 got`) or has a `; failed: ` part keeps the head and the
  first why after it: `get obsidian: 0/1 got in 3 s; no more still lava with a safe place to pour from`.

A job's own short words still win (`end`); they are given where the rule cannot say it well: `!put` with nothing put
(`put: no 64 carrot went in: it is full`), `!vault fill` stopped by a step (`vault: <the step's words>`), the enchanting
corner's failed make (`get silk_touch_pickaxe: the enchanting table was not made (no table)`), `!bring` (Track RF57:
`brought 1 ender_chest home; <player> offline` for the 86-byte line that says why it went home, `brought 3 torch (2
short)`). A `!get` done by one craft says no end line in the chat at all: the craft's own line said it. A line with no failure
in it goes by the head rules as before. The unit test rf54.test.ts lists every routed command's failure lines with the
words of the why the chat must keep, each within 80 bytes.

**Replies to the person who asked.** `replyTo` (`whisper` | `chat`, default `whisper`): a reply to a command a
player typed in the game is whispered to them; `chat` puts it in the public chat (at the whisper level still).
A console, panel, Discord or queue command has no player to whisper to: its lines go to the chat. A whisper goes
as `/tell` through the command route; a text with an `@` (a selector) or a server that refuses `/tell` sends it to
the chat instead. On a refusal the text is sent to the chat at once, whispers pause for a minute, and the bot
says once: `replies come in the chat, not as whispers: the server refused /tell (<message id>); !set replyTo chat
keeps them there`. Lines for everyone (alerts, deaths, chores) always go to the chat. A line that names people (a
Discord user, their id or its last digits, a linked gamertag) carries `to: 'own'`: it goes back to whoever asked and
nowhere else, also when it comes late at `quiet`: a whisper to a player who typed it in the game (never the chat,
whatever `replyTo` says), the panel's own bot chat for a panel command, the Discord reply for a Discord one, and no
game copy for a console, panel, Discord or queue command. `to: 'asker'` is the same but kept out of the panel's list
too (a sign-in code). The log keeps either kind without its text (`(a line for the asker alone; its text is not
logged)`), because members read the panel's log, and a queued job's end line names only whom it went to. `!discord` and all its parts answer so (a guard test runs each from the game, the panel and
Discord and checks no such line takes the public chat). `!run` and `!test cmd` from the panel (its command bar, a
script's `POST /api/cmd`) or Discord say every line `to: 'own'` too, so a script's burst of slash commands never fills
the game chat's reply queue (Track MP2); typed in the game or the console they answer there as other commands do. An
operator on the
server also sees the server's grey feedback line of every whisper while the `sendcommandfeedback` game rule is
on (see Limits).

**`!verbose`**: no arguments lists every channel's level, the topics and where replies go;
`!verbose <channel>` shows one; `!verbose <channel> <level>` sets one (`discord shows verbose lines now (...)`);
`!verbose <channel> <level> <topic>` sets one topic (`chat shows normal lines of fly now, quiet for the rest`;
the channel's own level removes it again). The rate limit, the byte limits and the cutting rules below apply to
whatever a channel shows. With no `levelSource` (a task without the UX commands, the unit tests) nothing is
hidden.

## The reply queue

Past the limit `Chat.say` does not drop a reply (it did until Track REL2: `chat rate limit, dropping: ...` in the log,
nothing in the game, so a newcomer typing `!help` then `!status` lost an answer). The limit itself is unchanged: it is
the loop and spam guard that keeps a reply loop or a burst from flooding the chat, so the wire never carries more than
8 messages in 10 seconds, queue or not.

- A reply past the limit **waits for a slot**, and goes out when the window frees (the oldest of the 8 is 10 s old):
  alerts first, then replies, then progress, and within one priority in the order said ("Which line goes first").
  Lines kept by `sayKept` (a job's end line) wait in the same line as the replies, after the replies said before them.
- A waiting reply is held as its wire text. The next line **of the same command** (the same Track D2 scope) and the
  same priority is joined to it with ` | ` while the joined text stays within 480 bytes (`wireSize`, `MAX_WIRE`), so a
  long answer takes fewer slots. Lines of different commands, lines said outside any command (a chore, an alert) and
  multi-line blocks (a Doc) are never joined.
- **At most 16 waiting replies and alerts** (`REPLY_QUEUE_MAX`, two windows), each for at most 60 s
  (`REPLY_QUEUE_MS`). This is the loop guard: a reply past it is dropped (`say` returns false; the log says `chat rate
  limit, queue full, dropping: ...`; an alert takes the newest reply's place instead), and once the queue has drained
  the bot says how many, once: `(3 lines dropped: too fast)`. Progress lines have their own, smaller bound (below).
- A reply said while the bot is not spawned is still dropped at once (as before); one already waiting waits out a
  death or a reconnect up to its 60 s. `sayKept` lines keep their own limits (4 lines, 120 s).
- The panel and Discord see a reply when it is said (`Chat.onSaid`), not when it is sent; `say` returns true
  for a reply that waits.
- A whisper waits like a chat line and is joined only to waiting lines for the same player.

Measured on a local server: see docs/getting-started.md "The first commands" and the e2e `chat-queue`.

A command whose answer can be long keeps it within a few lines and keeps the rest for a follow-up command instead of
filling the queue: `!build` replies are at most 3 lines of 250 bytes with `+N more` and `(all: !build more)` (Track B5,
decision [0130](decisions/0130-build-replies-that-fit.md), docs/build.md "Replies that fit the chat").

## Which line goes first

Decision record: [decisions/0164-which-line-goes-first.md](decisions/0164-which-line-goes-first.md).
A busy bot used to answer late: every line waited in one queue, so a player's `!pos` or a refusal waited behind the
step lines of a job nobody was watching (6.9 to 8.4 s on a local server, below). Now each line has a **priority**, set
where the line is made, never guessed from its words:

| Priority | What | How it gets it |
|---|---|---|
| `alert` | the brake, a death, the watchdog's stop, a bot that needs help, an item set aside to keep it from breaking, the danger line and `out of danger` (tasks/danger.ts), a long job that ended short, a job that got nothing done for 30 min and its end (tasks/job-alerts.ts, through tellOwners), a player's death notice (tasks/death-notice.ts) | tagged where it is said: `{ level: 'quiet', priority: 'alert' }` (with `say`, `sayKept` or `at()`) |
| `reply` | the answer to the person who typed a command (also a refusal), a job's start line, its end line, a question, a sign-in whisper | every `quiet` line, every `to: 'asker'` line, `sayKept`, and what a typed command says while its handler runs plus its first line (also after an `await`) |
| `progress` | a job's steps, a chore's notes, the lines of a job the queue started | everything else |

"Typed" means a person sent it: the game chat, the server console, the panel's Run now, Discord. A command the queue
or another command dispatches is not typed, so its answer is progress (its end line is still `quiet`: a reply).

The rules, all in `Chat` (chat.ts `priorityOf`, `sayWire`, `flush`):

- **Order.** When the window frees, every waiting alert goes before every waiting reply, and every reply before every
  progress line. Within one priority the lines go in the order they were said, so a job's steps never swap.
- **The reserve.** A progress line goes only while the window holds fewer than `maxReplies - PROGRESS_RESERVE` (8 - 4)
  messages, so progress uses at most half of it and a reply or an alert said meanwhile goes at once. With 2 kept free
  a player asking every 3 s on a busy bot waited 2 s for the third answer; with 4, never.
- **A job's own order.** When a reply or an alert of a job is said while that job's steps wait (its end line, a
  question), the newest waiting step goes just before it, at its priority, and older steps of that job are dropped, so
  `done` never comes before the step it ends.
- **Merging.** Waiting lines of one command and one priority are joined with ` | ` (as in "The reply queue"), so a
  job saying a line a second sends a few joined messages, not one each.
- **Dropping (progress only).** At most 6 progress messages wait (`PROGRESS_QUEUE_MAX`; the oldest goes). A progress
  line still waiting 10 s after it was said (`PROGRESS_WAIT_MS`), when a slot came and it did not get one, is dropped.
  Replies and alerts are never dropped for progress.
- **The log, not the chat**, says what happened: `chat: sent 5 progress lines of quarry as one message` and, at most
  once a window, `chat: dropped 12 progress lines from the chat (busy 12): ...`. Nothing about it is said in the game.
- **Nothing is lost elsewhere.** The panel's list and Discord get a line through `onSaid` when it is said, before it
  waits, so a dropped step is still in the panel's Activity (bot chat). The events (`/api/events`) never carry chat
  lines: a job's start and end are events of their own (`job.started`, `job.finished`, ...), whatever the chat did.

**The limit itself.** 8 messages in 10 s is the bot's own loop and spam guard (chosen in Phase 1, not a server value),
and whispers (`/tell`) count in the same window as chat lines. On BDS 1.26.60.6 a player connection that sent 40 chat
lines at once, 40 `/tell` whispers at once, and 20 of each mixed, had every one relayed to another player within
0.12 s, and was not kicked (e2e `chat-queue`, "the server's own limit", 3 runs): the server counts neither. The Realm
was not measured; the guard stays at 8 for both together until it is.

Measured on a local server (e2e `chat-queue`, "a bot busy with a job", bds-reg): a job inside the bot says a progress
line every 250 ms into the public chat, and a player whispers `!pos` 6 times, 3 s apart. Before: the answer came 6 948
to 8 370 ms after the whisper (2 runs, n = 12). After: 107 to 236 ms (4 runs, n = 24; a run with 2 slots kept free
had 109 to 157 ms and one at 2 092 ms), the bot sent at most 7 messages in a 10 s window, and about half the job's
lines reached the chat (64 to 65 of 119, in 14 to 15 messages), the rest dropped from the chat and counted in the log.

The builder and `!get` tag their own lines (chat/commands-build.ts `BUILD_START`, `BUILD_ALERT`; chat/commands-kit.ts):

| Line | Priority |
|---|---|
| `building ...` (also for a build the queue or an auto-resume started) | reply (`normal`) |
| a build refused before it starts (`build: ...: need 75 more cobblestone ... (add fetch to get ...)`, a spec it cannot read, a design part it cannot start), also when a design's next part was dispatched (`BUILD_REFUSED`): its first line; the rest plain, the whole kept for the build card | reply (`quiet`) |
| a build's end line: `done`, `stopped at ...` | reply (`quiet`) |
| `stopped at ...: out of ...`, `stopped at ...: cut off from the build's stands` | alert |
| `build: nothing fetched: cannot get ...` and its totals line, `build: fetch for ... stopped after ...` (a command that changed nothing, nothing moved, brought none), a fetch round's stop, a fetch ended by a death | alert |
| `build: ... was running when I went away, but it is ... away: !build resume goes on` | alert |
| `get <item>: <what it cannot get>` at once, and the end of a `!get` job that came to what it cannot get or to a step that got nothing at all (`!kill sheep 3 got nothing`) | alert |
| the end of any other `!get` job (`done`, done short: `food 2 of 6`, stopped by a command) | reply (`quiet`) |
| `resuming build ...`, a fetch round's steps, `picked up N shulker boxes` (after the command's first line) | progress |

So an auto-resumed build's end line reaches the chat while another job fills it with steps (unit test
`build-commands` "which build line goes first": untagged, the same end line never reached it).

## Limits (measured, not assumed)

On BDS 1.26.60.6 (`bot/test/e2e/chat-style.test.ts` pins every line; re-run it after a BDS bump and when a
Realm update lands: `BDS_E2E=1 pnpm exec vitest run --project e2e chat-style`):

| Fact | Result |
|---|---|
| `§` codes in a player chat message | relayed unchanged (also a trailing sign and an unknown code) |
| Newlines in a chat message | relayed unchanged (how a client draws them is what `!colors` shows) |
| Chat message length | **counted in UTF-8 bytes** (a `§` is 2): 503 relayed, 515 DROPPED SILENTLY (no error, no kick); 480 characters with 40 signs (520 bytes) are dropped. We cap at 480 bytes |
| `command_request` length | **counted in bytes too**: 505 delivered, **511 makes the server drop the connection**, ASCII or with signs alike. We cap at 480 bytes (`SLASH_MAX`, `wireSize`) |
| `/me <text>` as a **non-operator** | works; arrives as `chat` with no source name, message `* Bot text`; colour codes and newlines relayed |
| `/say <text>` | operator only (non-operator: `commands.generic.error.permissions`, parameter `say`); arrives as `announcement`, source = the bot, message `[Bot] text` |
| `@a` and other selectors in `/me` and `/say` text | expanded by the server (an operator: replaced by the player names; a non-operator: the command is refused, `commands.generic.permission.selector`). A reply with an `@` never goes out through them |
| `/tellraw @a` as an operator | delivered to every player as `json_whisper` (the message is the rawtext JSON); success gives no `command_output` |
| `/tellraw @a` as a non-operator | refused at once: `command_output` with `success_count` 0 and `commands.generic.permission.selector` (other refusals: `commands.generic.error.permissions`, `.syntax`, `.unknown`) |
| `/tell <name>` as a non-operator | works, arrives as a `whisper` (this is how the update notice and replies to a player reach them). Measured again on BDS 1.26.65.1 with cheats on and the bot deopped (member permission): `command_output` `success_count` 1, `commands.message.display.outgoing`; a member player sees nothing, an **operator** player gets the server's grey feedback line of it (json `commands.message.display.outgoing` with the bot's name, the asker's and the text) while the `sendcommandfeedback` game rule is on. Cheats off: not measured |

**Not verified on the Realm** (only on local BDS): whether the Realm bot account is an operator, whether the
Realm relays `§` and newlines the same way, and how the owner's client draws them. `!colors` is how to check
the last one; `!set chatVia tellraw` followed by any reply is how to check the first (the bot logs
`/tellraw refused (<message id>)` once and `!colors` says so).

The owner's client masks digits in player chat as `####` (observed 2026-10-29). A tellraw message is a system
message, not player chat, so it may avoid that filter; not confirmed.

## Routes (`chatVia`)

| Value | Looks like | Operator? | Command | Notes |
|---|---|---|---|---|
| `chat` | `<Bot> text` | no | the chat packet | the default; the owner's client masks digits in it as `####` (observed 2026-10-29) |
| `me` | `* Bot text` | **no** | `/me <text>` | arrives as chat; the prefix is only in front of the first line; no `@` in the text |
| `say` | `[Bot] text` | yes | `/say <text>` | arrives as an announcement; no `@` in the text |
| `tellraw` | `text`, nothing in front | yes | `/tellraw @a {"rawtext":[{"text":"..."}]}` | arrives as a system message (`json_whisper`); the JSON carries any text, `@` too; no click or hover events on Bedrock |

The point of the routes is which prefix and which client-side filter (`####`) a reply meets. Which one is best on the
Realm is for the owner to try: `!set chatVia me`, then `!colors`.

The safety net is built in, do not duplicate it:

- A command longer than `SLASH_MAX` (480 **bytes**) is never sent; that reply goes out as chat. So is a reply the style
  cannot carry (an `@` for `me` / `say`, an empty text).
- A refused command (its `command_output` has `success_count` 0 and the uuid we sent) is resent as chat at once and the
  route pauses for a minute (`RETRY_MS`), after which the next reply tries it again by itself.
- **Switching `chatVia`, a restart with a route on, and `!colors` try at once** (`Chat.retryRoute`): the next reply is
  the test. If the server refuses it, the owner gets one chat line a moment later (after the refused replies were
  resent): `chatVia say: refused by the server (<message id>), so replies stay in chat. The bot is probably not an
  operator; make it one, then !colors tries again` (for `me` without the operator sentence: it needs none). The
  automatic retries after that refuse quietly (a log line only), so a non-operator account never gets a stream of
  warnings. Success is silent on the wire: a working route shows as replies with the new look. `!colors` shows the route.
- **The only commands this code sends are `/me`, `/say` and `/tellraw @a`** (`routeCommand`; a unit test checks that a reply
  saying `/op Bot` or `/stop` stays text). Do not add other commands to `Chat.send`.
- Making the bot an operator on a Realm is the owner's decision. Do not assume it, and do not ask the bot to op itself.
- **New route:** add it to `ROUTE_VIAS`, `ROUTE_INFO` and `routeCommand` in route.ts and to the `chatVia` setting's
  `values` / `parse`; a unit test fails when they disagree. Measure it first (probe a fresh client per case, an
  over-long command disconnects the sender) and add the result to the Limits table and the e2e.

A route's messages do not reach `Chat.handle` as commands: `/me` arrives without a source name and `/say` with the bot
as source, both ignored by `senderOf`, so there is no feedback loop.

## `colorize()`: what it guesses, and where it is blind

It runs only on replies that carry no codes yet. It colours: `!command` words (aqua), numbers and
coordinates (gold, but not versions like `1.26.60`, sizes like `5x3x5` or ids like `oak_log2`), one verdict
word in the first 60 characters, and a trailing `(note)` gray. One verdict per reply, the worst news first:

| Tone | Words (`OK_WORDS`, `BAD_WORDS`, `WARN_WORDS` in style.ts) |
|---|---|
| red | failed, cannot, refused, unreachable, no path, not available, unknown, error, stuck, died, not safe |
| green | done, ok, saved, started, arrived, resumed, success, completed, ready, finished |
| yellow | stopped, paused, cancelled, nothing to, no command, missing, low |

It is blind to meaning: a number that is a name, a player called "done". For those use `chat.paint` or accept
the plain word. Add to the word lists in style.ts when a common reply is missed, and add that reply to
`CORPUS` in style.test.ts.

## Reviewer checklist

- [ ] No `§` outside style.ts (the guard passes without a new allow-list entry).
- [ ] Multi-line output goes through `chat.layout`, with the old lines as `plain`.
- [ ] The new setting is in `SETTING_GROUPS`; the new command has tier, group, help and example.
- [ ] A test compares `strip(...)` or the plain form, not a coloured string (except style.test.ts).
- [ ] Nothing builds a `command_request` for chat output outside route.ts / `Chat.send`.
- [ ] Sizes are measured with `wireSize` (bytes), never `.length`; no message can pass 480 bytes with codes.
- [ ] A job's end line is tagged `quiet` (`reply(m, 'quiet')`, or `at('quiet', ...)` round a plain callback); an alert said outside a command too.
- [ ] An alert (the brake, a death, a stop that needs the owner) carries `priority: 'alert'` ("Which line goes first").

## Brief for an agent that touches chat output

> Read docs/chat-style.md first. One-line replies need nothing special. Several lines: `chat.layout(plain,
> build)` with a `Doc`. Never type `§`, never read chatColor / chatLines / chatVia. New setting: add it to
> `SETTING_GROUPS` in chat/help.ts. New command: set tier, group, help, example. Keep every message under 480
> BYTES with codes (`wireSize`, a `§` is 2) and remember the 8 messages / 10 s limit (past it replies wait, at most 16;
> a job's steps get half of it and are dropped first). Run `pnpm exec vitest run --project unit
> test/unit/chat` before you finish.

## Not converted yet

These still print as packed one-line lists and would gain from `chat.layout`: `!inv`, `!stock`, `!chests`,
`!wp` (waypoint list), `!status` (long form), `!build list`. Each is a few lines: keep the current lines as
`plain`, build the Doc, add a test next to the command's own.

Not tagged with a level yet: the lines of `!build` (`chat/commands-build.ts`, `skills/build/*`): its answer and start line are `normal`, its questions `quiet` (they go through the question box), its end line `quiet` and its lines that need the owner alerts ("Which line goes first"), every other later line `verbose`: the `verboseTopics` default shows `build` at `verbose` in whispers and on Discord, so the owner who asked still gets them all. A job whose own lines reached no one in the game when it ended (a build started from the panel, Discord, the queue or a restart) gets its end line from the job layer at `quiet`, where its lines go ([processes.md](processes.md) "When a long job ends short"). The stash step's lines (`chat/commands-get.ts`) are untagged too (`verbose`).
