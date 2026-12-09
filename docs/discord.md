# Discord

Command the bot from Discord, from a phone on any network: send `!pos` or `/goto place:home` in a channel or a direct
message and the reply comes back there. Alerts arrive as messages, and a question's choices are buttons you press.

Every user makes their own Discord application and bot; nothing in the project names a server, a channel or a person.
The bot connects out to Discord, as a browser would: nothing listens on its machine. For notes only, with no bot to set
up, the webhook of [away.md](away.md) "Discord" is enough (one way: it cannot take answers). Both may be on.

## Set-up from nothing

You need a Discord account and a Discord server where you may add bots (your own: Discord's "+" button, Create My
Own, makes one in a minute). The steps name the Discord pages as they were known when this was written; Discord moves
things from time to time.

1. **Make the application.** Open the Discord Developer Portal (`https://discord.com/developers/applications`),
   sign in, New Application, give it a name (the bot shows with that name), accept the terms.
2. **Set up its bot user.** In the application, open **Bot**.
   - **Reset Token**, confirm, **Copy**. This is the bot's password: whoever has it can act as the bot. Do not paste
     it into Discord, the game or a chat; step 5 says where it goes. Discord shows it once; if it is lost or seen by
     anyone, Reset Token again (the old one stops working).
   - Under **Privileged Gateway Intents**, switch on **Message Content Intent** and Save. Without it Discord sends
     the bot messages with empty text and refuses the connection (close code 4014); `!discord` then says so. It is
     needed only for commands typed as messages (`!pos`). With `discordText` off the bot takes slash commands only,
     asks for no intent at all, and this switch can stay off.
   - Switch off **Public Bot** (Save), so only you can add the bot to a server.
3. **Invite it to your server.** In **OAuth2**, copy the **Client ID** (the application id; it is not a secret).
   Open this link with your id in place of `<application id>`:

   ```
   https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot+applications.commands&permissions=84992
   ```

   Choose your server and Authorise. The scope `bot` adds the bot user; `applications.commands` lets it put its slash
   commands in that server (without it Discord refuses them with 403, and `!discord setup` says so). `84992` is the sum
   of the four permissions it uses: View Channels (1 024), Send Messages (2 048), Embed Links (16 384: the notes are
   embeds) and Read Message History (65 536: a reply points at your message). The same link can be made in **OAuth2**,
   **URL Generator**: select `bot` and `applications.commands`, then those four permissions. Once the bot runs,
   `!discord setup` prints this link with the id filled in. A bot invited with `scope=bot` only (before the slash
   commands existed) is invited again with the new link (nothing else changes; Discord keeps its role).
4. **Find the ids.** In Discord, User Settings, Advanced, switch on **Developer Mode**. Then right-click (on a phone:
   long-press) your own name and **Copy User ID**, and the channel the bot should answer in and **Copy Channel ID**.
   Ids are 17 to 20 digits. They are not secrets, but the bot shows only their last 4 digits in chat.
   A private channel only you (and the people you list) can read is best: everyone who reads the channel sees the
   bot's replies.
5. **Give the bot the token**, in one of two places (the environment wins):
   - the environment where the bot starts: `BEDROCKBOT_DISCORD_TOKEN=<the token>`;
   - a file named `discord-bot.token` in the config directory (next to `config.json`; by default
     `%LOCALAPPDATA%\bedrockbot\` on Windows), the token on its first line (blank lines and `#` comments are skipped;
     a leading `Bot ` is accepted). `--no-config` leaves the file unread.

   The file name is in `.gitignore`, and the bot warns when the file sits inside a repository.
6. **The settings**, in the game, the panel or `settings.json` (ids separated by commas or spaces):

   ```
   !set discordUsers 111111111111111111
   !set discordChannels 333333333333333333
   !set discordNotes dm
   !set discordBot on
   ```

7. **Test it.** `!discord` says whether it is connected (`discord: connected; knows 1 person (1 owner; !discord
   people lists them)`). `!discord test` sends one test note to where notes go. Then, in the listed channel, send
   `!pos`: the reply comes back as a reply to your message. In a direct message to the bot the `!` may be left out.
   Type `/` in the channel: the bot's ten slash commands are listed (they can take a minute to show the first time).
   `!discord setup` checks every step above and says what is missing ("The set-up check" below).

8. **Add the other people** who may command the bot: `!discord add @name member` (or `owner`), or let each player
   link their own account with `/link <gamertag>` ("People" and "Linking a gamertag" below).

**What to keep safe.** Anyone who can log in as a listed Discord user can command the bot as its owner. Use
two-factor login on that account. If the token leaks, Reset Token in the portal and put the new one in place
(`!discord` reads it again).

## Settings

| Setting | Default | What it does |
|---|---|---|
| `discordBot` | off | connect to Discord with the token and take commands, send notes and buttons |
| `discordUsers` | none | up to 10 Discord user ids that may command the bot, comma separated; `none`: nobody. A bare id is an owner; `<id>=member` a member; `<id>=<gamertag>` has that player's role and its commands run as that player ([commands.md](commands.md) "Who may do what"). The same users may get a panel sign-in code by direct message ([panel.md](panel.md) "Sign-in") |
| `discordChannels` | none | up to 10 server channel ids where commands are taken; direct messages from listed users always are |
| `discordNotes` | dm | where notes go: `dm` (a direct message to each listed user), a channel id, or `none` |
| `discordText` | on | commands typed as messages too; off: slash commands only, and the Message Content intent is not needed |
| `verboseDiscord` | normal | how much of a command's talk follows into Discord ("How much follows" below) |
| `discordSync` | off | give each person the bot knows a Discord role for their bot role ("Roles and nicknames in Discord") |
| `discordOwnerRole` | Bot owner | the name of the role the owners get (`none`: no role for owners) |
| `discordMemberRole` | Bot member | the name of the role the members get (`none`: no role for members) |
| `discordNicknames` | off | with `discordSync`: each person linked to a gamertag gets that gamertag as their nickname in the server |

`!set` shows the lists as `2 ids (...1111 member, ...2222)`. The panel's settings editor holds the whole value it
edits (the panel needs a signed-in device of its own). The first five `discord*` settings, `members` and
`panelTokenLogin` can be changed in the game, the panel or `settings.json`, never with `!set` from Discord itself;
an owner changes `discordUsers` from Discord only through `!discord add` and `!discord remove` (and `/add`,
`/remove`), and a player only through `/link` with the code the game whispers them.

## Commands

| Command | What it does |
|---|---|
| `!discord` (or `!discord status`) | one line: connected or not, how many people it knows by role, and what to do when something is wrong |
| `!discord people` | who may command the bot from Discord: their Discord name, role and gamertag (the owner's) |
| `!discord add <who> [member\|owner\|<gamertag>]` | lets that Discord user command the bot (member when left out); `<who>` is an @mention, an id, or a name ("People") |
| `!discord remove <who>` | takes that person off (an id, an @mention, the last 4 digits, their name or gamertag); their panel devices are signed out |
| `!discord sync` | puts the Discord roles and nicknames in step once and says what is missing ("Roles and nicknames in Discord") |
| `!link <gamertag>` / `!link <code>` | in a direct message to the bot (or `/link`): links your Discord account to your player ("Linking a gamertag") |
| `!discord test` | sends one test note to where notes go and says what happened |
| `!discord setup` (or `check`) | checks each set-up step and says what is missing ("The set-up check") |
| `!discord commands` | the slash commands' registration |
| `!discord commands sync` | registers the slash commands again everywhere |
| `!discord commands remove` | takes the slash commands out everywhere the bot put them (before deleting the application) |
| `!notify` / `!notify test` | the notes' status on every path, with one line for the Discord bot; test sends through each ([away.md](away.md)) |

`!discord`, when all is well:

```
discord: connected; knows 2 people (1 owner, 1 member; !discord people lists them)
```

When something is wrong the same line says what to do: `discord: not connected (the token was refused (401): make a
new one in the developer portal)`, `knows nobody yet (an owner adds people: !discord add <id or @name>; ...)`, or
`; its last message could not be sent: !discord setup says why`. `!discord setup` checks each step with its fix.

The counts behind it go to the log, not the reply: a reply says what a player can do, not the bot's insides, and the
same three lines are in the panel's Advanced, Diagnostics (the owner reads the log there too):

```
discord bot: on, token set (BEDROCKBOT_DISCORD_TOKEN); gateway ready for 3 min 2 s (1 session, 1 resumed, 1 reconnects, heartbeat 48 ms)
discord bot: 1 user, 1 channel, notes dm; in: 4 run, 1 presses, 1 refused, 0 rate-limited, 3 ignored; out: 9 sent, 0 failed, 0 waiting
discord bot: text commands on; slash commands 10 for DMs and 1 server; 2 run, 5 autocompletes
```

`!discord test`: `discord bot: test sent to 1 of 1 channel (channel ...3333)`. Both read the token again. `!notify`
carries a short line too (`discord bot: on, gateway ready, notes dm; 2 notes, 9 sent, 0 failed, 0 dropped`).

## Slash commands

Ten commands, put in place by the bot itself. The first six offer suggestions as you type.

| Command | Runs | Why it is its own command |
|---|---|---|
| `/status` | `!status` | the first thing asked from a phone |
| `/stop` | `!stop` | the one that must be fast to reach |
| `/come` | `!come` | the usual "come back" |
| `/goto place:` | `!goto <place>` | the place is offered as you type, from the bot's waypoints |
| `/queue do:` | `!queue [<do>]` | empty shows the queue; `add <command>`, `pause`, `resume`, `clear`, `retry <id>` offered |
| `/run line:` | `!<line>` | every other command; the command names, then their words and waypoints, offered as you type |
| `/add user: as:` | `!discord add <user> [<as>]` | Discord's own user picker; the owner's |
| `/remove user:` | `!discord remove <user>` | the same picker; the owner's |
| `/people` | `!discord people` | the owner's list, one tap |
| `/link gamertag_or_code:` | `!link ...` | anyone, a stranger too: your gamertag, then the code the game whispers you |

`/run` reaches every command the bot has (the same line as typed after `!`: `/run line:get wood 16` is `!get wood 16`), so a new command needs nothing on
Discord's side. A command Discord may not run (`!quit`, `!test`, `!learn`) is never offered. In a server the ten show
at once; in a direct message they can take a while the first time. They work in a listed channel and in a direct
message with the bot, for listed users only, under the same rules as a typed command (`/link` works for anyone,
anywhere it shows). A refusal or a stranger gets an answer only that user sees.

## People

The people who may command the bot from Discord are the `discordUsers` setting; these commands change it for you
(the owner's, in the game, the panel, or Discord):

```
!discord add @Alex                      Alex may command the bot as a member
!discord add Alex owner                 the same, as an owner (a name is looked up in the bot's servers)
!discord add 111111111111111111 Steve   that user acts as the player Steve, with Steve's role
!discord people                         who is on the list
!discord remove Alex
```

`<who>` is an @mention (in Discord), a Discord user id, or a name. A name is matched, ignoring case, to the username,
display name or server nickname of the people in the servers the bot is in; when two people match, the bot asks for
the id or an @mention. Looking names up needs the **Server Members Intent** (Developer Portal, the application, Bot,
Privileged Gateway Intents); without it give the id or an @mention. The list holds at most 10 people.

Every answer of `!discord` (the people, add, remove, sync, setup and the rest) goes back only to whoever asked: a
whisper to a player who typed it in the game, the bot chat of the asker's own panel devices for the panel (never a
member's, [panel.md](panel.md) "The bot chat"), the reply in Discord. It never goes to the public game chat, also when
it comes a moment later; a queued job's end line says `the answer went to <name> only`, and the log keeps the line
without its text. The log masks a gamertag next to a Discord person to its first letter (`discord: !pos (as S***, an
owner, from <id>)`, `user ...1234 linked to S***`): members read the panel's log. `discordUsers`, `discordChannels`
and `discordNotes` are an owner's to read ([panel.md](panel.md) "The bot chat").

An added person may also get a panel sign-in code by Discord ([panel.md](panel.md) "Sign-in"). Removing a person
signs out the panel devices they signed in. The panel's Advanced, Access has the same list with Remove and Add.

## Linking a gamertag

A player can link their own Discord account, with no owner needed:

1. Be in the game with that gamertag.
2. In Discord, type `/link <your gamertag>` (anywhere the bot's commands show), or send `!link <your gamertag>` in a
   direct message to the bot.
3. The bot whispers you a 6-digit code in the game. Nobody else sees it, and it is never shown on Discord.
4. Type `/link <the code>` in Discord within 5 minutes. Your Discord account now acts as your player, with your
   player's role (an owner, a member, or neither: then only the read-only commands); the game whispers you that it
   is linked.

A code works once, for 5 minutes, and only for the Discord account that asked for it. Five wrong codes lock that
account out of linking for 5 minutes; at most 5 codes are whispered in 10 minutes in all, and one waits per gamertag
at a time. If the whisper names a Discord user you do not know, ignore it and never give the code to anyone. The owner
undoes a link with `!discord remove`.

## Roles and nicknames in Discord

With `discordSync` on, the bot gives each person it knows a role in your Discord server: `Bot owner` for the owners,
`Bot member` for the members (the names are `discordOwnerRole` and `discordMemberRole`), and takes it away when their
role changes or they are removed. With `discordNicknames` on too, each person linked to a gamertag gets it as their
nickname there. It runs when the bot connects, a few seconds after a change, and every hour; `!discord sync` runs it
once now and says what is missing.

The bot makes the two roles itself, with no permissions, and only ever gives, takes or renames the roles it made. A
role of the same name it did not make is left alone (rename one of the two). It never changes the server owner's
nickname: Discord lets no bot do that, so set it yourself.

What the owner does in Discord, once:

1. **Give the bot Manage Roles** (and **Manage Nicknames** for the nicknames): Server Settings, Roles, the bot's role
   (named after the bot), Permissions, switch them on, Save. Or invite the bot again with the link `!discord sync`
   prints when they are missing (it carries the two permissions; nothing else changes).
2. **Put the bot's role above the roles it gives**: Server Settings, Roles, drag the bot's role above `Bot owner` and
   `Bot member`. For nicknames it must also be above the highest role of each person it renames.
3. `!set discordSync on` (and `!set discordNicknames on`), then `!discord sync`. Each line says what was done, or what
   is still missing and where to fix it:

```
discord sync: server ...4444: roles Bot owner, Bot member (made 2); gave 2, took 0 away
missing Manage Roles in server ...4444: Server Settings > Roles > "MyBot" > Permissions: switch on Manage Roles (or invite the bot again with https://...)
missing: in server ...4444 "MyBot" sits below "Bot member", so the bot cannot give it: Server Settings > Roles: drag "MyBot" above "Bot member"
skipped: the nickname of the server owner (...1111): Discord lets no bot change it; set it yourself
```

The roles the bot made and the nicknames it set are kept in `discord-roles.json` next to `config.json` (ids only).

When `discordBot` goes off the commands stay in Discord's list but do nothing (Discord shows "The application did not
respond"); `!discord commands remove` takes them out for good.

## What you see

**Replies.** What a command says becomes one reply to your message, laid out for a phone, the game's colour codes
removed. A long answer is split between lines into at most 3 messages of 2 000 characters; the rest is counted
(`... 12 more lines (the game chat and the panel have them)`). A command that has said nothing after 1.5 s gets
`!x: no reply yet (what it says in the next 2 min follows here)`. For 2 minutes after a command, what that command says
follows into the same channel, every 2 s, at most 8 messages: a `!goto`'s `walking to ...` comes as the reply, its
`arrived at ...` a few seconds later. Only that command's own lines follow, never what the bot says for a command
typed in the game or the panel, a chore or another Discord command. Up to 4 commands are followed at once.

**How much follows.** Every line the bot says has a level (`quiet`: questions, alerts, a job's end line; `normal`:
also the start line and the major steps; `verbose`: also the reasons; `debug`: everything), and Discord gets the
lines at or under `verboseDiscord` (default `normal`): a `!get iron` sends its start and its end line, not each
step's reason. `!verbose discord verbose` sends the reasons too; `!verbose discord verbose fly` only for `!fly`
(`verboseTopics`; by default `build` follows at `verbose`). The game chat of a command typed in Discord shows only the
`quiet` lines (`verboseChat`). See [chat-style.md "Levels and channels"](chat-style.md#levels-and-channels).

**Notes.** Every alert and question that away mode lets through ([away.md](away.md) "Notifications": at most 5 in 10
minutes, a question at most every 10 s) goes to `discordNotes`. With `dm` each listed user gets it as a direct message.
Discord lets a bot send a direct message only to a user who shares a server with it and accepts direct messages from
that server's members; `!discord test` shows whether it reached them. At most 10 notes wait.

**A question** (the queue's, when a job fails and `askOwner` is on) is one message, its choices as buttons:

```
push:    Job #7 failed: retry, skip or pause the queue?
message: Job #7 failed: !goto zzqxtest                    (amber)
         No waypoint zzqxtest
         Unanswered: Skip in 5 minutes
         [ Retry ]  [ Skip ]  [ Pause queue ]             (Skip blue, the others grey)
         Bot · today at 14:02
```

The push line (all a locked phone shows) asks the question in words. The time the default is taken counts down in
your own clock. The blue button is the default; no button is green or red, because none of the choices is safe or
dangerous in itself. A press by a listed user answers at once (logged `discord: !answer 3 next (a button, as <owner>,
from <id>)`); a press by anyone else gets a private refusal and changes nothing. After the answer, or when the wait
runs out, the message turns grey, the buttons go and the last line says what happened:

```
Retried by @owner · 48 s                    (a press: the presser as a mention, which pings nobody)
Queue paused by <name> in the game · 2 min 5 s       (an answer typed elsewhere: where it came from)
No answer: skipped                          (the default taken)
Closed by a newer question: skipped         (another question took its place)
```

A button from before a restart says `(closed: the bot started again since this question)`. `!answer` with no id
answers the one open question from the game or the panel.

**An alert** (died, kicked, the connection lost for good):

```
push:    The bot died: zombie at 10 64 -4
message: The bot died                                     (red)
         Zombie at 10 64 -4
         Bot · today at 14:02
```

A death names the killer the server reported, else the cause in words (`fell`, `drowned`, `killed` for `/kill`). A
kick says whether you have to do anything (`Server closed: it reconnects by itself`). Several deaths close together
are one note: `The bot died (3 times in 1 min 12 s)` and `The last: ...`. Colours: red for alerts, amber for questions,
blurple for `!discord test` and `!notify test`, grey for a question that has ended.

**A reply** is plain text. Lines in columns and waypoint lists come as code; a long line of `;` parts or a status line
of many `key value` pairs becomes a short list. `!pos` is `pos 10.50 64.00 -3.50`; `!status`:

```
**status**
**up** 1h02m · **session** 12m03s
**reconnects** 1 · **kicks** 0
**pos** 10.50 64.00 -3.50
...
**processes**
- [active] walking to 10 -60 3, 24 blocks of walk left, eta 6 s
- [paused] gather 3/10 logs
```

## Security model

- **Closed by default**: the switch off, no token, no users. Each step is your own act.
- **Who**: Discord user ids, never names (a name can be copied; an id cannot).
- **Where**: a listed channel, or a direct message from a listed user. A listed user in another channel is ignored
  too: you decide which channels carry the replies.
- **Everything else is ignored without a reply**: strangers, other channels, other bots, webhooks, the bot itself,
  system messages. They are counted (`!discord`) and logged as one count line at most every 10 minutes. A slash
  command or a button from a stranger gets a private answer instead (Discord would show an error otherwise), which
  says nothing about who is listed.
- **A command from Discord runs as the first owner** (or the player `discordUsers` maps you to), with your role:
  what that role may not do is refused, as in the game or the panel ([commands.md](commands.md) "Who may do what").
  It is marked `discord` in the history; the log names both sides:
  `discord: !goto home (as <owner>, an owner, from <discord user id>)`. It holds the queue until it has ended, as a
  typed command does ([queue.md](queue.md) "A command typed meanwhile").
- **Refused, with the reason**: `!quit` (nothing on Discord could start the bot again), `!test` and `!run` (they send
  slash commands as an operator), `!learn` (it records a flight flown in the game), and `!set` with a value for any of
  the five `discord*` settings, `members` or `panelTokenLogin` (Discord may not widen or move its own door, nor change
  how it is taken). `!queue add` from Discord checks the line it queues by the same rule, and a `!do` plan cannot set
  those settings from anywhere.
- **Per user**: 5 commands (button presses and slash commands too) in 20 s.
- **No pings**: nothing the bot repeats (a player's chat, `@everyone`) pings anyone.
- **The token** is never a setting, a command or chat. Every output says only `set (<where>)`, `not set` or
  `refused (<where>: <reason>)`; it goes only to Discord.
- **Nothing listens**: the bot connects out; no port, no public address, no https front.

The rules with their reasons are decision [0118](decisions/0118-discord-bot.md) "Security model".

## The set-up check

`!discord setup` (or `!discord check`) walks the set-up steps and gives each `ok`, `missing`, `unknown` (not known
yet, for example before the connection is ready) or `off`, with a one-line fix for each that is not ok:

| Step | What is checked |
|---|---|
| switch | `discordBot` on |
| token | set, of the right shape, not refused by Discord |
| gateway | connected to Discord; a missing Message Content intent named |
| application | its id |
| servers | the bot is in at least one server |
| users | listed; each shares a server with the bot (else no direct message either way) |
| channel ...NNNN | each listed channel seen, in a server, and the bot's permissions there |
| notes | the notes channel writable with embeds, or each user reachable by a direct message, or `none` |
| text | `discordText` and the intent agree |
| slash | the slash commands put in place, and Discord has them |

With text commands on, a channel needs View Channel, Send Messages, Embed Links and Read Message History; with slash
commands only it needs none of its own. The check only reads, never sends a message. It ends with the invite link,
the application id filled in. A good set-up:

```
discord setup: checking (the switch, the token, the gateway, the servers, the users, the channels, the notes, the slash commands) ...
discord setup: 10 ok
ok: switch, token, gateway, application, servers, users, channel ...3333, notes, text, slash
invite: https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot+applications.commands&permissions=84992
```

A broken one (the channel's server never had the bot, a listed user shares no server with it, the notes channel
denies embeds):

```
discord setup: 7 ok, 3 missing
missing users: ...1212 shares no server with the bot: no direct message either way; fix: join a server the bot is in, or invite the bot to yours
missing channel ...3333: the bot cannot see it (403); fix: invite the bot to that server with the link below, or give its role View Channel there
missing notes: channel ...3636: seen, but the bot may not Embed Links there; fix: channel settings > Permissions: allow the bot's role Embed Links
ok: switch, token, gateway, application, servers, text, slash
invite: https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot+applications.commands&permissions=84992
```

`pnpm bot:check` (which never contacts Discord and never reads the token file) adds what it can know from the
settings: whether text commands and so the intent are wanted, that no channel means direct messages only, and that
the rest is for `!discord setup`.

## When it fails

| You see | What to do |
|---|---|
| `gateway stopped: the token was refused (401): make a new one in the developer portal` (or `4004`) | Reset Token in the portal, put the new one in place, `!discord` |
| `disallowed intents (4014): switch on the Message Content intent ...` | switch it on (step 2), or `!set discordText off` for slash commands only: the bot then connects again by itself |
| `gateway waiting (..., last: 4000 ...)` | Discord or the network is away; it tries again by itself, waiting up to 5 minutes between tries |
| no reply at all to a message | you or the channel is not listed, or you typed in a channel the bot does not take: `!discord setup` in the game |
| `Only the users this bot was told to take commands from may use it. ...` | your id is not in `discordUsers`: ask the owner (`!discord add`), or link your player with `/link <gamertag>` |
| `No player named ... is in the game now` (after `/link`) | join the game with that gamertag first, then `/link` again |
| `discord add: nobody called "..." is in the bot's servers` | give the id or an @mention, or switch on the Server Members Intent ("People") |
| `Not taken in this channel: use a channel the bot was given, or a direct message to the bot.` | add the channel to `discordChannels`, or send a direct message |
| `!quit is not taken from Discord: it ends the bot, and nothing on Discord can start it again` | type it in the game or the panel |
| `Discord may not change its own door (...)` | change the `discord*` settings in the game, the panel or `settings.json` |
| `Slow down: at most 5 commands in 20 s.` | wait; the first one over is told, the rest of those 20 s ignored |
| the slash commands do not show | invite the bot again with the link `!discord setup` prints (it needs `applications.commands`), then `!discord commands sync` |
| notes do not arrive as direct messages | the user shares no server with the bot, or does not accept direct messages there: `!discord test`, `!discord setup` |
| a button says `(closed: the bot started again since this question)` | the question ended with the restart; `!answer` lists the open ones |

A Discord outage costs the bot nothing but the messages; it goes on working in the game.

## What it does not do

- No test contacts Discord. The numbers (rate limits, message sizes, the 3 s an answer may take) are Discord's
  documented ones; if something stops working, `!discord setup` and the log are the first places to look.
- How a phone shows the messages (the push line, the countdown, the button colours) is from Discord's documentation,
  not seen on a device.
- `!quit`, `!test` and `!learn` are never taken from Discord.

How it works: [dev/discord.md](dev/discord.md). Decisions [0118](decisions/0118-discord-bot.md) (the Discord bot, its
security model, the phone layout and the slash commands), [0151](decisions/0151-message-levels-and-channels.md)
(levels and channels), [0116](decisions/0116-away-mode.md) (notes and the webhook).
