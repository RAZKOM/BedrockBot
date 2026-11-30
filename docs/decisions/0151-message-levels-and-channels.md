# 0151: Message levels and channels, replies whispered to the asker, a welcome for a new owner

Date: 2026-11-29. Status: accepted. It builds on [0034](0034-ux-tiers-help-modes.md) (tiers, help, the welcome),
[0050](0050-chat-style.md) (chat style and routes) and [0118](0118-discord-bot.md) (the Discord bot). There is no
new dependency. Details are in [../chat-style.md](../chat-style.md) "Levels and channels" and [../ux.md](../ux.md).

## Context

- Every line the bot said went to the public game chat, the panel and Discord alike: a job's start, each step's
  reason, the chores' progress and its end line. On a server with other players the chat filled up with lines
  meant for the owner who asked, and the one line that mattered (the end, a question, an alert) scrolled away.
- A reply to a player's command went to the public chat, so everyone read it.
- The welcome keyed on `0.0.0+w9` (the package said `0.0.0`) and spoke of what was new in wave 9 to an owner who
  had never used the bot.
- `!do` was on the front door and in the welcome with natural language off, where it can only say it is off.

## Decision

1. **Every line has a level and a topic.** `quiet` (questions, alerts, the one end line of a job), `normal` (plus
   one start line and the major steps), `verbose` (plus the reasons), `debug` (everything else). The topic is the
   command the line belongs to, or `other`. A line is tagged by its caller (`reply(m, 'quiet')`), by `at(level, fn)`
   round code that holds a plain callback, is `normal` while its command's handler runs, `quiet` through `sayKept`,
   and `verbose` otherwise: an untagged line said later is not in the quiet chat.
2. **Each channel shows the lines at or under its level**, a setting each: the public chat `verboseChat` (`quiet`),
   whispers `verboseWhisper` (`normal`), Discord `verboseDiscord` (`normal`), the panel's bot-chat list
   `verbosePanel` (`verbose`), the log `verboseLog` (`debug`). `verboseTopics` raises or lowers one topic on one
   channel. A seventh, `verboseConsole` (`debug`), is the level of a command typed in the server console: those lines
   go to the chat, and the e2e suites, which type there, keep reading every line they read before.
3. **A reply goes to the player who asked**, as `/tell` through the command route, while `replyTo` is `whisper`
   (the default; `chat` keeps it in the public chat). A console, panel, Discord or queue command has no player: the
   chat. A text with an `@`, or a server that refuses `/tell`, sends it to the chat; on a refusal whispers pause for
   a minute and the bot says once why the chat is used and how to keep it there. Lines for everyone (alerts, deaths,
   chores) stay in the chat.
4. **`!verbose`** lists the channels' levels, the topics and where replies go, and sets one channel or one topic.
5. **The panel and Discord listen with `Chat.onSaid`** and filter at their own channel, instead of wrapping `say`;
   the other wrappers of `say` pass the tag on (a guard test).
6. **`!do` is `front` only with a provider set up** (any provider, not by name), and only then in the welcome.
7. **The welcome is 3 lines for a new owner** (what the bot does, five commands to try, `!help` and `!verbose`) and
   keys on the package version, now `0.1.0`.

## Consequences

- The public chat carries the end lines, questions and alerts; the asker sees the start and the major steps in a
  whisper; the panel keeps the reasons; the log keeps everything with its level and topic.
- Measured on BDS 1.26.65.1 (ux-core on bds-reg): a member-permission bot's `/tell` works, and a member player sees
  nothing of a whisper to another. An operator player sees the server's grey command feedback line of it while the
  `sendcommandfeedback` game rule is on; the bot cannot hide that. Cheats off is not measured.
- `!build`'s lines are not tagged yet. `verboseTopics` defaults to `discord:build=verbose whisper:build=verbose`, so
  they still reach Discord and the asker; the public chat shows only its questions, so a build started from the panel
  or Discord has its end line on the panel and in Discord, not in the game chat, until its end line is tagged.
- An e2e suite that waits in the public chat for a line said outside a command (a chore, a reflex) now needs that
  line tagged or `verboseChat` raised in its harness. Suites whose player types a command read the whisper through
  `Chat.onSaid` (core-truth, pve-truth, gaunt-truth).
