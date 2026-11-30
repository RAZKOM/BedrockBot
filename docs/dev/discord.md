# Discord: how it works

The bot as its own Discord bot: the door a message, a slash command or a button press goes through, the connection
and its limits, how a reply is tied to its command and laid out for a phone, the slash commands' registration, the
set-up check, and the fake Discord the tests use. The set-up, commands, replies and failures are in the user guide,
[../discord.md](../discord.md). Decisions: [0118](../decisions/0118-discord-bot.md) (the bot, its security model, the
phone layout and the scopes, the slash commands), [0116](../decisions/0116-away-mode.md) (notes, the webhook),
[0151](../decisions/0151-message-levels-and-channels.md) (levels and channels).

## Files

| File | What |
|---|---|
| `bot/src/health/notify/discord-access.ts` | the rules, pure: who and where (`gate`, `interactionGate`), the refused commands (`refusal`, `DISCORD_REFUSE`), the per-user limit (`UserLimiter`), the token (`loadToken`, `parseToken`, `tokenText`, `scrubToken`), the id lists, the button ids, `DISCORD_KEYS`, `COMMAND_MAX` |
| `bot/src/health/notify/discord-reply.ts` | a reply laid out for a phone (`replyMessages`: plain lines, lists, code only for columns) |
| `bot/src/health/notify/discord.ts` | the messages: notes, questions and their outcome (`payloadFor`, `outcomePayload`), `escapeMarkdown`; the webhook sink |
| `bot/src/chat/scope.ts` | which command a line belongs to |
| `bot/src/health/notify/discord-gateway.ts` | `DiscordGateway`: the websocket (identify, heartbeat, resume, reconnect, backoff, the fatal closes) |
| `bot/src/health/notify/discord-rest.ts` | `DiscordRest`: the HTTP calls (rate-limit buckets, 429, 401, timeouts) |
| `bot/src/health/notify/discord-bot.ts` | `DiscordBot`: the wiring (messages and slash commands to commands, replies, notes, buttons (`askButtons`), `!discord`) |
| `bot/src/health/notify/discord-slash.ts` | the slash commands, pure (`SLASH_DEFS`, `slashPayload`, `slashLine`, `autocomplete`) and their registration (`SlashRegistry`, the hash file) |
| `bot/src/health/notify/discord-setup.ts` | `!discord setup` (`setupCheck`, `setupLines`, `channelPermissions`) |
| `bot/src/health/notify/discord-people.ts` | decision 0158, pure: the `discordUsers` edits (`withUser`, `withoutUser`, `asWord`), the link codes (`LinkBook`), the players in the game (`OnlinePlayers`), the role sync (`syncRoles`, `SyncStore`, `discord-roles.json`) |
| `bot/src/health/panel/away.ts` | `NoteSink`: away mode's notes to each sink that is on |
| `bot/src/events/actor.ts` | `viaDiscord`, `sourceOf`: a command's source `discord` |
| `bot/test/unit/health/discord-access.test.ts`, `discord-bot.test.ts`, `discord-messages.test.ts`, `discord-slash.test.ts`, `discord-setup.test.ts`, `discord-people.test.ts`, `fake-discord.ts` | the rules; the gateway and REST against fakes; the whole bot against a local fake Discord; every message as JSON; the slash commands' bodies, lines, suggestions and hash; the set-up check's verdicts; the people, the link codes and the role sync against a table of answers |
| `bot/test/e2e/discord-bot.test.ts`, `discord-link.test.ts` | on a test server: a real bot process against the local fake Discord; `/link` with two players connected |

## The door

Every message, slash command and button press passes the same rules (decision 0118 "Security model", each with its
reason):

- **Closed by default**: `discordBot` off, no token, `discordUsers` `none`.
- **Who**: `discordUsers`, up to 10 snowflake ids, never names. **Where**: `discordChannels` (up to 10), or a direct
  message from a listed user (`gate`; for an interaction `interactionGate`: a missing `guildId` is a direct message).
- **Ignored without a reply**: strangers, other channels, other bots, webhooks, the bot itself, system messages.
  `IgnoreCounts` counts them by reason (`!discord`'s `ignored`) and logs `discord bot: 3 ignored (2 stranger, 1
  channel) in the last 10 min (docs/discord.md "Security model")` at most every 10 minutes.
- **The same handler**: the line runs through `Chat.handle` as the first owner (or the player `discordUsers` maps
  the user to), in its own scope, with the source `discord` (`viaDiscord`) and the user's role (`whoIs`, decision
  0155), which the command dispatch checks as for every other door; the command event, an answer's `how` and a queued
  job's `via` carry the source. The log says `discord: !goto home (as <owner>, an owner, from <id>)`. A command line
  from Discord is at most `COMMAND_MAX` (400) characters. A command from Discord holds the queue until it has ended,
  as a typed one does ([queue.md](../queue.md) "A command typed meanwhile").
- **Refused** (`DISCORD_REFUSE`, `refusal`): `quit`, `test`, `run`, `learn`, and `!set` with a value for any key of
  `DISCORD_KEYS` (`discordBot`, `discordUsers`, `discordChannels`, `discordNotes`, `discordText`, `members`,
  `panelTokenLogin`). `!queue add` checks
  the line it queues by the same rule (a queued job later runs as the queue's own line, not marked `discord`). A `!do`
  plan cannot set those keys from anywhere (`nl/plan.ts` `NL_SETTING_KEYS`: its steps run past this check as copies of
  the `!do` line).
- **Per user** (`UserLimiter`): 5 commands in 20 s, button presses and slash commands included; the first one over is
  told, the rest of the window ignored. A slash command over it is told each time, privately.
- **No pings**: every message carries `allowed_mentions: { parse: [] }`.
- **The token**: never a setting, a command or chat. `tokenText` gives `set (<where>)`, `not set` or `refused
  (<where>: <reason>)`; every line the Discord code logs or returns passes `scrubToken`; the panel's log ring hides
  token-shaped strings; it goes only to `https://discord.com/api/v10` and to a gateway URL that is `wss://` on a
  `discord.gg` host.
- **Nothing listens**: an outbound websocket and outbound https only.
- **`/link` before the door** (decision 0158): `/link` (any user, anywhere it shows) and `!link` in a direct message
  are taken before `gate` and `interactionGate`, so a stranger can link; they run nothing but the link and pass the
  per-user limit. `!link` typed in a listed channel only answers with a pointer to the private ways.
- **`discordUsers` from Discord** only through `!discord add|remove` (an owner's in `COMMAND_ROLES`, which the
  dispatch checks) and a finished `/link`; `!set discordUsers` from Discord stays refused.

## People and links

`!discord add <who> [member|owner|<gamertag>]`, `!discord remove <who>` and `!discord people` are the owner's
(`chat/roles.ts`); they write `discordUsers` through `RuntimeSettings.set`, as `!set` does, so the settings file, the
change events and the panel see the same value. `<who>` is `mentionId` (an @mention or an id) or a name: the names the
bot has seen (messages, interactions, `GET /users/<id>`) first, then `GET /guilds/<g>/members/search?query=` in up to 5
of its servers (needs the Server Members intent: a 403 is named in the reply), an exact match on username, display
name or nickname, ignoring case; two matches are refused.

`/link <gamertag>` (`onLink`): the gamertag must be in the game now (`OnlinePlayers`, from `player_list`) and is not
the bot; `LinkBook.start` gives a 6-digit code (`code6` of `panel/devices.ts`), one per Discord user and one per
gamertag, at most `LINK_MAX` (5) in 10 minutes in all; `Chat.whisperSecret` sends it with `/tell` to that player alone:
not a said line (no listener, so not the panel's chat, Discord or the events), not tracked (a refused `/tell` pauses
no whisper and is never resent to the chat), its text never logged. `/link <code>` (`LinkBook.finish`): the code is
the asker's, single use, 5 minutes; a wrong code counts in the panel's `Tries` rules (5 from one account lock it 5
minutes, 15 from all lock every link). Success writes `<id>=<gamertag>` and whispers the player that it is linked.
`hideSignInCode` hides `link <6 digits>` in the events and logs too.

## The role sync

`syncRoles` (`!discord sync` once; with `discordSync` on, 3 s after a change of `discordUsers`, `members` or the four
sync settings, after each READY and every hour). Per server: `GET /guilds/<g>` (the roles and the owner) and the bot's
member; its permissions from its roles (`channelPermissions` with no overwrites). Without Manage Roles it changes
nothing and says where to switch it on, with the invite link carrying `MANAGE_ROLES` (and `MANAGE_NICKNAMES` when
`discordNicknames` is on). The two roles are made with `POST /guilds/<g>/roles` (no permissions, not hoisted, not
mentionable; Discord puts a new role at the bottom) and their ids kept in `discord-roles.json`; a role of the wanted
name the bot did not make is never used (a note says so), and a made role that sits at or above the bot's top role is
not given (a note says to drag the bot's role higher). Each known person, each person the bot gave a role and each it
renamed: `GET` the member (404: not in that server), `PUT` or `DELETE` `/guilds/<g>/members/<u>/roles/<r>` for the
bot's own roles only; nicknames by `PATCH` the member, never the server owner (Discord refuses every bot), never one
whose top role is at or above the bot's, and a nickname the bot set is taken back when the link goes, only while it is
still the one it set. Scheduled runs log their summary only when something changed and their notes only when they
differ from the last run's.

## The connection

`DiscordGateway` speaks Discord's gateway v10, JSON.

- The first heartbeat after `interval x random`, then every interval; a beat not acknowledged closes the link and
  resumes the session. RECONNECT and INVALID_SESSION are handled.
- Reconnects back off 2 s doubling to 5 min (2, 4, 8 ... 300 s), with jitter.
- The closes that cannot get better by trying again (4004 a refused token, 4010 to 4013, 4014 an intent not switched
  on) stop it with the reason and no loop. A gateway stopped for good stays stopped until the token or `discordBot`
  changes; one stopped with 4014 starts again by itself when `discordText` is set off.
- At most 20 new sessions in 24 h (Discord allows 1 000). At most 100 frames a minute (Discord allows 120; heartbeats
  always go).
- The intents: with `discordText` on the bot asks for the message intents including Message Content; off, it asks
  for none (0). Changing `discordText` starts a new session.
- `!discord` reads the token again (the env, else the file) and connects, reconnects or closes to match: connected
  exactly while on with a token.

## Limits

- **REST** (`DiscordRest`): one queue per route with Discord's bucket headers honoured, a 429 waited out (3 tries; a
  wait over 60 s fails it), a global 429 holding every route, at most 10 requests a second in all (Discord allows 50),
  10 s a call, a 5xx or no answer tried once more. A 401 stops every call and the gateway until the token changes
  (`the token was refused (401): make a new one in the developer portal`).
- **A press, a slash command and a suggestion are answered within 2.5 s** (Discord allows 3 s), never retried. A
  slash command's follow-ups use the interaction's token, which Discord keeps for 15 minutes; the 2-minute follow
  window ends well inside it.
- **Registration**: one bulk call per scope, only when a scope's set changed; Discord allows 200 new commands a day
  per scope.
- **Messages**: a reply is split between lines into at most 3 messages of 2 000 characters; the follow window sends
  at most 8 messages; at most 10 notes wait.
- **Nothing is thrown into the bot**: every handler is caught; a failure is counted and logged at most once a minute.
  A Discord outage costs the bot nothing but the messages.

**Not checked against Discord.** No test contacts Discord. The opcodes, close codes, intent bits, permission bits,
rate limits, the 3 s, the message and button limits, the User-Agent form and the direct-message rule are from Discord's
developer documentation as known when this was written (the list: decision 0118 "Not checked against Discord"). If
something stops working, these are the numbers to recheck.

## Replies, notes and buttons

**Replies.** What the command says while it runs becomes one reply to the user's message, laid out by "What the
messages look like", the colour codes removed. A long answer is split between lines into at most 3 messages of 2 000
characters; the rest is counted (`... 12 more lines (the game chat and the panel have them)`). A command that has said
nothing after 1.5 s gets `!x: no reply yet (what it says in the next 2 min follows here)`. For 2 min after a command
(`FOLLOW_MS`), what that command says follows into the same channel, batched every 2 s, at most 8 messages. Only the
command's own lines follow ("Which lines are a command's own"); up to 4 commands are followed at once.

**Levels.** The bot listens to every line said (`chat.onSaid`) and keeps those `chat.channelShows('discord', level,
topic)` passes: at or under `verboseDiscord` (default `normal`), or a topic's own level from `verboseTopics` (default
`discord:build=verbose whisper:build=verbose`). The game chat of a command typed in Discord shows only what
`verboseChat` (default `quiet`) passes. Decision 0151.

**Notes.** Every note away mode's limiter lets through goes to the notes target (`NoteSink`), built as the webhook's
message (the push line in the text, one embed). With `dm` each listed user gets it as a direct message; Discord lets a
bot open a direct message only with a user who shares a server with it and accepts direct messages from that server's
members. At most 10 notes wait.

**Buttons.** A question's note carries its choices as buttons (5 a row, short labels, the default the one primary
button; `askButtons`). A press by a listed user runs `!answer <id> <choice>` (logged `discord: !answer 3 next (a
button, as <owner>, from <id>)`) and the message is updated at once (interaction callback "update") to the outcome
(`Skipped by @owner · 14 s`), the buttons gone. A press by anyone else gets a private refusal and changes nothing. A
button from before a restart is answered `(closed: the bot started again since this question)`. When a question ends
any other way (answered in the game or the panel, its default taken), the bot sees the `ask.answered` event on the
bus and edits its messages the same way (`No answer: skipped`).

### Which lines are a command's own

A Discord command's reply, and what follows it for 2 minutes, is only what that command and the processes it started
say. A command typed in the panel or the game, a chore, the queue's own lines and another Discord command never show
in it. Why: with "whatever the bot says for 2 minutes", a `!status` from the panel during a Discord `!goto` went to the
Discord channel, and a reply could carry text the Discord user never asked for.

How a line is tied to its command (`bot/src/chat/scope.ts`, decision 0118, its second addendum):

- Every command line `Chat.handle` runs as a command (typed in the game, sent from the panel or Discord, a console
  line) gets a **scope** of its own: an id, where it came from and the line. It is carried by Node's
  `AsyncLocalStorage`, so the command's timers and promises keep it without any command knowing.
- A reply closure (`reply(...)` kept by a command for later, such as `!goto`'s `arrived`) says its line in the scope of
  its command, wherever it is called from.
- A user process (`!goto`, `!get`, `!mine`) runs every call the process manager makes on it (`start`, `tick`, `pause`,
  `resume`, `stop`) in the scope it was added in; an automatic process (flee, eat) runs in none, so its lines belong
  to no command.
- A line kept past the game chat's rate limit (`sayKept`) is sent later in the scope it was said in.
- A step a command dispatches (an obtain job's next step, a `!do` plan's steps) stays in that command's scope; the
  queue opens a scope of its own for each job it runs.
- The Discord bot gives each command its own scope and keeps only lines said in it: the reply during the call, then
  the follow window. Up to 4 commands are followed at once, each in its own window (the fifth ends the oldest). Its
  gateway, REST and timers run outside every scope.
- A line said in no scope (a chore, a reconnect, an automatic process) goes to the game chat and the panel only.

What it cannot see: something long-lived that a command builds keeps that command's scope (a task rebuilt by `!mode`,
a socket opened inside a command). The follow window (2 minutes) and the queue's watch (the job's end) bound how long
that can matter.

## What the messages look like

Everything the bot sends to Discord is written to be read on a phone: in a push notification, which shows one line,
and in the app, where a line of about 35 to 60 characters fits. The game chat's wording is not changed; only the
layout is Discord's. The builders: `health/notify/discord.ts` (`payloadFor`, `outcomePayload`, `escapeMarkdown`),
`health/notify/discord-reply.ts` (`replyMessages`), `health/notify/discord-bot.ts` (`askButtons`). The unit tests in
`bot/test/unit/health/discord-messages.test.ts` hold every message as JSON. The examples are in the user guide.

**A question** is one message:

- The push line (`content`) asks the question in words, because it is all a locked phone shows. The embed's title is
  the matter (amber), the line under it the cause, so the reason to answer is read before the buttons. The cause is at
  most 100 characters (`causeLine`); a longer one keeps what comes before its first bracket or `;`
  (`Craft: no oak_log for diamond_sword`, not the four lines of what is missing), because the game chat and the panel
  keep the whole line.
- The default is said once: `Unanswered: Skip <t:...:R>`, a Discord timestamp that each reader sees in their own
  clock and that counts down by itself ("in 5 minutes", "in 30 seconds"). There is no list of choices, no fields and
  no "how to answer" with buttons present: the buttons are the choices.
- The question carries what to show (`AskSpec.title`, `detail`, `push`, and per choice `short` and `done`); the game
  chat's text is unchanged. Buttons have the short labels (`short`; without one the choice's id, capitalised). The
  default is the one primary (blue) button and the rest are secondary (grey). No success or danger style: none of the
  queue's choices is good or bad, none loses work, and colour that says "safe" or "danger" would be a guess about the
  owner's game.
- The question's id is not in the text (it is in each button's id and in the panel); `!answer` with no id answers
  the one open question.

**After the answer**, or when the wait runs out, the bot edits the message (`outcomePayload`): the buttons go, the
push line goes (an edit pushes nothing anyway), the colour turns grey and the last line says what happened in the
question's own words (`done`: `Retried`, `Skipped`, `Queue paused`), so each outcome reads as the thing that happened,
not as a choice's id: `Retried by <@id> · 48 s` (a press: the presser as a mention, which pings nobody since mentions
are not parsed), `Queue paused by <name> in the game · 2 min 5 s` (a typed answer, where it came from: `in the game`,
`in the panel`, `at the console`, `on Discord`), `No answer: skipped`, `Closed by a newer question: skipped`.

**Through the webhook** ([../away.md](../away.md) "Discord") the same message has no buttons, so it carries one line
of how to answer: ``Answer: `!answer 7 retry`, `next` or `stop` in the game or the panel``.

**An alert** (died, kicked, the connection lost for good): the push line with the matter and the cause, the title
with the matter, one line of cause, the time as the embed's timestamp and the bot's name as the footer. A death names
the killer the server reported, else the cause in words (`fell`, `drowned`, `killed` for `/kill`; an id not listed
shows as the server sent it). A kick says whether the owner has to do anything (`Server closed: it reconnects by
itself`); several deaths folded into one note say `The bot died (3 times in 1 min 12 s)` and `The last: ...`. No event
kind (`life.died`) is shown: it means nothing to the reader. Colours: red for alerts, amber for questions, blurple for
`!discord test` and `!notify test`, grey for a question that has ended.

**A reply** (`replyMessages`) is plain text by default, laid out by a few rules on the shape of a line, never per
command, so a new command needs nothing:

1. **Code** only where alignment is the content: a run of 2 or more lines in columns (two spaces between words), or
   3 or more lines that each hold a coordinate triple (a waypoint list). Why: elsewhere a code block costs a phone
   its line wrapping and makes every line look like an error.
2. **A list** where a line would not fit a phone: a line over 60 characters made of `;` parts (`processes: [active]
   walking ...; [paused] gather ...`) becomes the head in bold and a bullet per part; a `head: key value, key value,
   ...` line of 5 or more one-word keys (`!status`) becomes the head and the pairs a few to a row, each key in bold.
   Two such lines under the same head (`!discord`) are one list.
3. **Anything else** is the line as the game chat has it, its markdown escaped (`escapeMarkdown`), so `diamond_sword`
   and `*` read as typed and nothing turns into a heading, a quote or a list by accident. A URL is left as it is.

The colour codes are always taken out.

## Slash commands

Ten commands (`SLASH_DEFS`): `/status`, `/stop`, `/come`, `/goto place:`, `/queue do:`, `/run line:`, and (decision
0158) `/add user: as:`, `/remove user:`, `/people` and `/link gamertag_or_code:` (the table is in the user guide). The
last four are their own because `/add` and `/remove` use Discord's user picker (option type 6: its value is the id)
and `/link` must reach a stranger. Why not one per command: Discord shows every command in its `/` list, a long list is hard
to read on a phone, and a command added to the bot would need a new registration. The five that stand alone are the
ones used most from away; `/run` reaches every command the bot has, and its suggestions (`autocomplete`) come from the
bot's own command list and help, so it never goes stale. Every option is a string with suggestions: waypoints for
`/goto`, the queue's words for `/queue`, the command names with their phrase and then their words for `/run`. A
refused command (`!quit`, `!test`, `!run`, `!learn`) is never offered.

**The door.** A slash command arrives as an interaction on the gateway (no interactions URL, nothing listens). It is
taken from a listed user in a listed channel or in a direct message with the bot (`interactionGate`), exactly as a
typed command, and turned into the same line (`slashLine`: `/goto place:home` is `!goto home`): the same length check,
refusals (`/run line:quit`, `/run line:set discordUsers ...`, `/queue do:add !quit`), the same 5 in 20 s,
`Chat.handle` as the first owner with the source `discord` in its own scope, logged
`discord: !goto home (a slash command, as <owner>, an owner, from <id>)`.

**Answers.** Discord wants an answer within 3 s. When the command says something at once (`/status`), that is the
answer (callback type 4), seen by the channel; what the command says later follows as follow-up messages of the same
interaction for 2 minutes, as a typed command's lines follow. When it says nothing at once, the bot answers "thinking"
(deferred, type 5) and edits the first line in when it comes. Sends to one interaction are kept in order behind its
first answer. Follow-ups go to the interaction's own address with its own short-lived token; the bot token is not
sent with them.

**Refusals and strangers** get an ephemeral answer (flags 64) only that user sees (`INTERACTION_REFUSAL`: `Only the
users this bot was told to take commands from may use it.`, `Not taken in this channel: ...`; `!quit is not taken from
Discord: it ends the bot ...`, `Slow down: ...`). Why not silence, as for typed messages: Discord shows the user "The
application did not respond", which reads as a broken bot; the command list already shows anyone in the server that
the bot exists, and the answer says nothing about who is listed. Suggestions are an empty list for a stranger or a
channel not listed, so they learn no waypoint or command name; for a listed user they spend no command of the 5 in
20 s.

**Registration** (`SlashRegistry`). After each READY the bot registers its commands with one bulk overwrite per scope:

- **global**, for direct messages with the bot only (Discord's context "bot DM"), so a direct message works whatever
  server the user shares with the bot;
- **each server of a listed channel** (the bot reads each channel to learn its server), where they show at once.

Why both: server commands are Discord's documented way to show at once, while global ones were documented for years
as taking up to an hour to reach every client (newer documentation says they update at once, but a client keeps its
own cached list until it refreshes). With no channel listed only the global ones exist, for direct messages. A
server's list shows only in that server; no command shows twice.

A scope is registered again only when its set changed: the bot keeps a sha256 of the application id, the scope and its
body in `discord-commands.json` in the config directory (memory only with `--no-config`), so a restart sends nothing.
A server no longer listed has its commands emptied. A refused registration (403: the bot was invited without
`applications.commands`) is not remembered and is tried at the next READY; `!discord setup` says how to fix it.

**When `discordBot` goes off the commands stay registered.** Why: without the gateway they do nothing (Discord shows
the user that the application did not respond), off is often a pause of minutes, and taking them out and putting them
back costs two calls per scope and a wait before Discord shows them again. `!discord commands remove` takes them out
for good (in every scope the bot registered); `!discord commands sync` registers them again in every scope.

**`discordText`** (on): commands typed as messages are taken too. Off, the bot takes slash commands only and connects
with no intent at all: Discord sends it no messages, so the privileged Message Content intent is not needed.

## The set-up check

`!discord setup` (`setupCheck`, `setupLines`) gives each step `ok`, `missing`, `unknown` or `off` with a one-line fix,
from the bot's own state and GET requests only: it never sends a message, and stops at a refused token without
calling.

| Step | How |
|---|---|
| switch | the setting |
| token | the token's state (shape), the gateway's last close (4004), the REST stop (401) |
| gateway | the gateway's state; 4014 named with the intent switch |
| application | READY |
| servers | READY's server list |
| users | GET the member in up to 5 of the bot's servers |
| channel ...NNNN | GET the channel, its server's roles and the bot's member; the permissions worked out with the overwrites (`channelPermissions`) |
| notes | as for a channel (Embed Links needed), or each user as above |
| text | the gateway's intents and close |
| slash | the registration's state; GET each scope's commands |

With text commands on a channel needs View Channel, Send Messages, Embed Links and Read Message History; with slash
commands only it needs none of its own (an interaction's answer is not a channel message). It ends with the invite
link (`scope=bot+applications.commands`, `permissions=84992`, the application id filled in). `pnpm bot:check`
(`doctor/setup.ts`) adds what the settings alone tell, without contacting Discord or reading the token file.

## Testing without Discord

`bot/test/unit/health/fake-discord.ts` is a small Discord in the test: an HTTP server for the REST routes the bot
uses and a websocket (HELLO, IDENTIFY, RESUME, heartbeats, dispatches) on the same loopback port. The bot reaches it
through `BEDROCKBOT_DISCORD_TEST_ORIGIN=http://127.0.0.1:<port>`, which takes only `http://127.0.0.1` or `localhost`
with a port (anything else: the bot logs it and connects nowhere), and the gateway URL the fake hands out must be on
the same host and port. The unit tests take a free port from the system (`ports: [0, 0]`, so two runs on one host
never collide); the e2e `discord-bot` has the panel on 10140 to 10144 and the fake on 10145 to 10149, `discord-link`
the panel on 10650 to 10654 and the fake on 10655 to 10659. The fake also keeps
application commands (`registered`, `puts`), sends slash commands and suggestions (`slash()`, `autocomplete()`),
takes follow-ups without the bot token (`followups`) and answers the set-up check's reads from tables (`channels`,
`guildData`, `members`; a status 403 or 404 for a channel the bot cannot see):

```
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e discord-bot --silent=false
```

The unit tests drive the heartbeat, the missed acknowledgement, resume, RECONNECT, INVALID_SESSION, the fatal closes,
the backoff and the daily session cap and the REST limits with fake timers. What the e2e measured is in decision 0118
"Measured" and "Measured: messages, scopes and slash commands".
