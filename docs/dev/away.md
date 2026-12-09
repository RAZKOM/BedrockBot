# Away mode: how it works

The timeline over the event history, the notes and their rate limit, which events are alerts, what a browser allows
on which origin, the Discord webhook sink, and the question box that asks the owner. The settings, commands, replies
and failures are in the user guide, [../away.md](../away.md). Decisions: [0116](../decisions/0116-away-mode.md) (away
mode, its addendum the webhook), [0152](../decisions/0152-watchdog-brake-alerts.md) (jobs that end short as alerts),
[0118](../decisions/0118-discord-bot.md) (the Discord bot, one more sink), [0059](../decisions/0059-event-store.md)
(the event history it reads), [0150](../decisions/0150-how-a-job-ended.md) (how a job ended),
[0156](../decisions/0156-panel-by-the-owners-questions.md) (the timeline in the panel's Activity, the alert slot).

## Files

| File | What |
|---|---|
| `bot/src/events/timeline.ts` | `buildTimeline`: the groups, their head lines, folded counts and facts, the summary counts and line (pure) |
| `bot/src/health/panel/notes.ts` | `noteFor` (which event notifies and what it says), `NoteLimiter` (the rate limit) (pure) |
| `bot/src/health/panel/away.ts` | `AwayLive`: the state's `away` block, `GET /api/timeline`, `GET /api/away`, `GET /sw.js`, `!notify test`; `NoteSink` |
| `bot/src/health/notify/discord.ts` | the webhook URL (`loadWebhook`, the shape check `parseWebhook`, `webhookText`, `scrub`), the message (`payloadFor`), `DiscordSink` (the queue, 429, the timeout) |
| `bot/src/health/notify/discord-bot.ts` | the Discord bot, one more `NoteSink` beside the webhook ([discord.md](discord.md)) |
| `bot/src/health/panel/client/away.ts`, `notify.ts` | Activity's timeline, results, questions and notes, the count and the tab title; the notification switches, the browser notifications and the Discord lines |
| `bot/src/tasks/ask.ts` | `AskBox`: questions with choices, the bounded wait, the default |
| `bot/src/chat/commands-ask.ts` | `!answer`, the task's box (`askBoxOf`); `!yes` / `!no` in `chat/commands-nl.ts` |
| `bot/src/tasks/queue.ts` | the first use: a failed job asks (`askOwner`) |
| `bot/test/unit/events/timeline.test.ts`, `unit/health/panel-away.test.ts`, `unit/tasks/ask.test.ts`, `unit/tasks/queue.test.ts` | the rules, the routes, the sizes, Activity on the fake DOM |
| `bot/test/e2e/panel-away.test.ts` | on bds-core through the panel's API: a failed job and a death in the timeline, a question answered, one left to time out |
| `bot/test/unit/health/notify-discord.test.ts`, `bot/test/e2e/panel-discord.test.ts` | the shape check, the masking, the limits; a local fake webhook (never Discord) gets a death and a question once each |

## The timeline

`GET /api/timeline?since=<ms>&group=job|hour&tz=<minutes east of UTC>` reads the window from the event history (the
ring, else the files: [events.md](events.md) "Query API"), at most 5 000 events, and groups it (`buildTimeline`). The
answer says `truncated` when the window held more; the counts are then lower bounds, and the page says so.

**Groups.**

- `group=job` (the default): a queued job is one group, from its `queue.started` to its `queue.finished`,
  `queue.partial` or `queue.failed`. The time between jobs is grouped by the hour.
  - Why: the owner thinks in the jobs they queued. What happened between jobs has no job to hang it on, and an hour
    is the next unit people think in.
- `group=hour`: every event in its hour (the panel asks for `group=job` only since decision 0156; `group=hour` stays
  for scripts).
- Hours are the page's own. The page sends its time zone (`tz`), so 14:00 starts at 14:00 where the owner is.
- Newest group first, at most 48. Older groups are counted (`olderGroups`), and a shorter window shows them.

**In a group.**

- **Head lines**: the notable and alert events, oldest first: the story of the group. At most the newest 10;
  `moreHead` counts the rest.
- **Facts**: one line made from the info events: items gained and lost (the top 4 each), fights, kills and damage,
  chores run by name, and commands started (hour groups).
- **Folded**: the info events as counts per kind (`7 more: 3 commands, 4 item changes`), with the group's id range.
  A tap fetches them all (`/api/events?since=<first - 1>&until=<last>&limit=200`).
  - Why folded: a night of chores is hundreds of info lines. The owner wants the few that matter first and the rest
    on demand.

**The summary.** `while away 3 h 12 min: 5 jobs done, 1 failed, 0 deaths, 1 reconnect`. Jobs, failures, deaths and
reconnects are always said, even at 0. Cancelled jobs, `partly done` jobs, kicks and questions (with how many went
unanswered) are said only when there are any. Jobs count:

- queued jobs by their end;
- user processes started outside a queued job (a typed `!goto`) by their `job.*` end;
- a process inside a queued job is not counted again.

**Since I last looked.** The page keeps the time of the last look in the browser (`localStorage` `bbpanel-seen`).
Leaving Activity, or Mark seen, sets it. Storage that the browser blocks is caught: the window is then the last
8 h. A first look from a browser is the last 8 h and says so.

**The Discord part.** The panel's Advanced, Diagnostics shows the webhook's line (as `!notify` says it) and the Discord
bot's three diagnostic lines (those `!discord` writes to the log), read from `GET /api/away` (`discord`, `discordBot`) when the section opens
and every 10 s while it shows. They are not in the streamed state, because the gateway's age changes every second.
Everything secret is masked there as in chat.

## Notifications

What notifies (`notes.ts` `noteFor`): every event of severity alert and every `ask.asked` (notable, an exception, because
it needs an answer before its wait runs out), and `life.recovered` (notable: the end of a danger that was noted).

| Event | Title |
|---|---|
| `life.died` | the bot died |
| `life.playerdied` | `<player> died` (an owner's or member's death, decision 0165) |
| `connection.kicked` | the bot was kicked (never emitted for a close with `versionRetry`: a version refusal the bot answers with its next version, `events/wire.ts`) |
| `connection.lost` | the bot lost the connection for good |
| `ask.asked` | the bot asks (#N); on Discord the question's own title, such as `Job #7 failed: !goto zzqxtest` |
| `queue.failed`, `queue.partial`, `job.failed`, `job.partial` | `job #4 !mine coal 16 failed`, `... partly done`, `... stalled` ("Alert rules") |
| `brake.tripped` | the bot stopped working (the brake) |
| `life.danger` | the bot is starving, the bot's health stays low, or both; `(for N min)` on a repeat (`tasks/danger.ts`) |
| `life.recovered` | the bot is out of danger (the owner who heard of the danger hears it ended) |
| another alert kind | its line |

**The rate limit** (`NoteLimiter`):

- One kind at most once a minute (`NOTE_COOLDOWN_MS`). The ones in between fold into one note sent when the minute
  ends: `the bot died (2 times in 20 s)`, with the last one's text.
- At most 5 notes in 10 minutes over all kinds (`NOTE_WINDOW_MAX`, `NOTE_WINDOW_MS`). Beyond that they wait, folded
  by kind, until the window frees a place.
- A question skips the window and is never folded with another, because it has a deadline. Its own cooldown is
  10 s. The box keeps at most 4 questions open.
- `brake.tripped` is urgent: it skips the window too. So is `life.danger`: the bot may die before the window frees.

Notes are kept by the bot (the newest 20, `GET /api/away`). The newest 3 ride in the state's `away` block. Notes are
made while `notify` or `notifyDiscord` is on; each sink (`NoteSink`: the open pages, the webhook, the Discord bot)
gets them only while its own switch is on. `!notify test` goes through every sink that is on, outside the rate limit.

### Alert rules

Decision 0152. The alert-level events ([../events.md](../events.md) "Kinds"):

- `queue.failed` and `queue.partial`: a queued job failed (by its own result, by the watchdog, a time limit, a
  disconnect) or ended partly done;
- `job.failed` and `job.partial`: the same for a command typed outside the queue. They carry `kind` (user or auto) and
  `queued`, so a note is made once per job: from the queue event for a queued job (its process makes no second note),
  from the job event for a typed command, never for a chore (`kind` auto), nor for a step a trip went on from (`onward`,
  decision 0150: a trip's flight that came down short or out of rockets, a corridor's walk leg the trip went past);
- the watchdog's stop is `job.failed` / `queue.failed` with `endedBy` `watchdog`, worded `stalled`
  ([processes.md](../processes.md) "The watchdog");
- `brake.tripped` ([queue.md](../queue.md) "The brake");
- the deaths, kicks and lost connections;
- `life.danger` (`tasks/danger.ts`): starving with nothing to eat (`skills/survival/eat.ts` `chooseFood` finds
  nothing) or health at 6 or less (`chat/vitals.ts`), each for a minute without a break; the same again every 30
  minutes while it lasts, `life.recovered` once both have been clear for a minute; a death ends it without an event.
  Its game line is a whisper to each owner in the game (`tellOwners`: the online names from the server's player list,
  `OnlinePlayers`, whose role is owner; `sayKept` in a scope of that owner with `to: 'asker'`), the public chat only
  while no owner is in the game.
  Before it there was no alert for either: `resource.low` (food carried at 2 items or fewer) is notable, so it made a
  timeline line and no note, and nothing read the health and food bars.

- `job.long` (`tasks/job-alerts.ts` `JobEnds`): a job (every process its command added, a `!get` or `!mend` job with
  its steps) that ran 10 minutes or more ended partly done or failed, not by a person, a death, a restart, a lost
  connection or the brake. Its note is the job's one note: `job.failed`, `job.partial`, `queue.failed` and
  `queue.partial` of 10 minutes or more make none, except a stall (its `stalled` note stays; `job.long` makes none for
  it), a time limit and a lost connection. Its game line goes to the owners as `life.danger`'s does, not to an owner
  who already got the job's end line in the game (`SaidLog` over `Chat.onSaid`: who each line of the job's command
  reached since its result), and not to the chat twice.
- `job.nowork` and `job.working` (the work clock, `watchdog.ts` `WorkWatch` through `ProcessManager.watchWork`): a job's
  count of work done still for 30 minutes while it runs, or a hold of 30 minutes; again every 30 minutes; its end.

A job ended by a death, a restart or the brake (`endedBy`) makes no job note: the death, the restart or the brake has
its own. Neither does a cancelled job (stopped by the owner or a newer command). A queued job that is tried again
(decision 0153, [queue.md](../queue.md) "Retries") notes only its last try's end (`queue.retry` is notable, no note).

**One key for every job's end.** Every job's end shares one limiter key (`job.end`), so the first one in a minute is a
note at once (`job #4 !mine coal 16 failed`, its why as the body), and the ones within the next minute fold into one
summary when the minute ends: `3 more jobs ended short in 20 s`, with each one named
(`#5 !goto field stalled; #6 !smelt iron 8 failed; #7 !bring iron 20 home partly done`). The window of 5 notes
in 10 minutes holds over all kinds.

With `askOwner` on, a failed queued job gives two notes: the failure, then the question about it.

## What reaches the owner

The panel is served over plain http on the bot's machine, to the LAN or a VPN address. What a browser allows depends
on whether the page is a **secure context**: https, or http on `localhost` / `127.0.0.1`. Measured with headless Edge
on the PC (n=1 per origin):

| Origin | `isSecureContext` | `Notification.permission` | `navigator.serviceWorker` | `PushManager` |
|---|---|---|---|---|
| `http://127.0.0.1:<port>` | true | `default` (it can ask) | yes | yes |
| `http://localhost:<port>` | true | `default` | yes | yes |
| `http://<LAN address>:<port>` | false | `denied` (fixed: it cannot ask) | no | present but unusable without a service worker |

So:

| Path | Works? | Why |
|---|---|---|
| **The page open, any origin**: the alert slot, the tab title `(2) ...`, the count on the Activity tab | yes | plain page content |
| **The page open on the bot's machine** (`127.0.0.1`): a system notification | yes | a secure context: the page asks for permission on the device switch's tap |
| **The page open over the LAN or VPN**: a system notification | no | not a secure context: the permission is `denied` and cannot be asked. A short tone plays instead, once the device switch has been tapped |
| **The page open behind https**: a system notification | yes, while a panel tab is open, in the foreground or the background | Chrome on Android shows it only through a service worker: the page registers `/sw.js` on a secure origin only |
| **The page closed** | no | nothing runs. Only Web Push can wake a closed page (below) |
| **Discord**: a message in a channel, a push on a phone with the Discord app | yes, with the page closed, on any network | the bot posts to the user's own webhook or bot; no https and no open page needed |
| **Another outbound channel** (mail, ntfy, Pushover, Telegram) | not built | each needs its own account or token (below) |

The https front and what it must pass through: [../away.md](../away.md) "A secure page" (the `Origin` check is
decision 0116's; `GET /api/stream` is `text/event-stream`).

### Web Push (not built)

A closed page can get a notification only through the browser maker's push service: Google's FCM for Chrome,
Mozilla's autopush for Firefox, Apple's for Safari. The bot would send each message there, and that service wakes the
browser.

- Acceptable in principle. The message is end-to-end encrypted to the browser (RFC 8291 aes128gcm), the sender is
  identified by its own VAPID key pair, and no account is needed. But every notification would leave the house
  through a third party's servers, and only when the browser maker keeps the service up.
- Not built, because it needs a secure origin: a service worker and `PushManager.subscribe` exist only there, and the
  panel's LAN or VPN origin is plain http. On iOS, Web Push works only for a page added to the Home Screen and served
  over https.
- What it would need:
  1. https for the panel ([../away.md](../away.md) "A secure page");
  2. a VAPID key pair made once and kept in the config directory;
  3. `POST /api/push/subscribe`, with the subscriptions kept beside the queue file;
  4. the RFC 8291 encryption with `node:crypto` (ECDH P-256, HKDF, AES-128-GCM; no new package);
  5. outbound https from the bot's machine to the push service;
  6. a `push` handler in `/sw.js`.

  The rate limit and the notes are ready for it.

### Other outbound channels (not built)

Mail (an SMTP account), ntfy, Pushover or a Telegram bot would each need an account or a token the user makes, a place
for the secret (as for Discord: an environment variable or a file in the config directory, never chat) and outbound
network access. `DiscordSink` is the pattern: it takes every note the rate limit lets through.

## The Discord webhook

`DiscordSink` (decision 0116, its addendum). The set-up is in the user guide ([../away.md](../away.md) "Discord").

**The secret.** The URL comes from `BEDROCKBOT_DISCORD_WEBHOOK`, else `<config dir>/discord-webhook.url`, read at the
start and again on every `!notify` and `!set notifyDiscord`. `!notify`, `!set`, the panel's settings and Diagnostics,
the log and the events say only `set (id ...5678, <where>)`, `not set`, or why it was refused (`webhookText`); every
line the Discord code logs or returns passes `scrub()`, and the panel's log ring hides any `webhooks/<id>/<token>` too.

**The shape check** (`parseWebhook`). Only `https://<host>/api/webhooks/<id>/<token>` is accepted.

- The host is one of `discord.com`, `discordapp.com`, `canary.discord.com`, `ptb.discord.com`,
  `canary.discordapp.com`, `ptb.discordapp.com`.
- An API version (`/api/v10/webhooks/...`) and a trailing slash are allowed. A port, a user, a query (`?thread_id=`,
  `?wait=`) or a fragment are refused.
- Why: the URL decides where the bot sends what happened in the user's game, so it may only ever be Discord's own
  webhook endpoint. A refusal names the rule broken, never the value.

**What is sent.** Every note the rate limit lets through, as one message, built by `payloadFor` (the same builder
serves the Discord bot; the layout rules: [discord.md](discord.md) "What the messages look like"):

- `content`: the push line, the matter and its cause in words (`The bot died: zombie at 10 64 -4`, `Job #7 failed:
  retry, skip or pause the queue?`). Why: a phone's push shows only this line, so it must say what happened.
- one embed: the title is the matter (`The bot died`, `Job #7 failed: !goto zzqxtest`), the description its cause in
  one line, the time as the embed's timestamp (Discord shows it in the reader's own clock), the footer the bot's name
  and nothing else (an event kind such as `ask.asked` means nothing to the reader); red for an alert, amber for a
  question, blurple for a test. A folded note says `(3 times in 1 min 12 s)` in its title and `The last: ...` below.
- for a question, two more lines and no fields: when the default is taken, as a Discord relative timestamp
  (`Unanswered: Skip <t:...:R>`), and how to answer in one line (``Answer: `!answer 7 retry`, `next` or `stop` in the
  game or the panel``). A webhook cannot carry an answer back.
- `allowed_mentions: { parse: [] }`, so no text the bot sends (a player's name, a chat line) can ping `@everyone`, a
  role or a user;
- no `username` override: the webhook's own name shows (Discord refuses some names).

**The limits** (`DiscordSink`), on top of the note limiter's:

- **Discord's message limits** (characters): content 2 000, embed title 256, description 4 096, a field's value
  1 024, footer 2 048, 6 000 in all for an embed. Each text is cut to its limit, counted in UTF-16 units (never more
  than Discord counts) and never splitting a surrogate pair. These are the numbers in Discord's developer
  documentation; no test checks them against the live service.
- **One request at a time**, each with a 10 s timeout.
- **A `429` is honoured.** Its `retry_after` (from the JSON body, else the `Retry-After` header) holds every request
  until it passes, and the note goes back to the head of the queue, at most 3 tries. A wait over 10 minutes drops the
  queue. An answer with `X-RateLimit-Remaining: 0` holds the next request for `X-RateLimit-Reset-After`.
  - Why: Discord limits each webhook (a few requests a second, about 30 messages a minute in one channel) and blocks
    an address for a while after many 401, 403 or 429 answers. So the bot never hammers it.
- **At most 10 notes wait.** Beyond that the oldest is dropped and counted (`dropped` in `!notify`).
- **A 5xx answer or no answer** is tried once more after 30 s, then dropped. No retry storm.
- **A `401`, `403` or `404`** (a wrong token, a deleted webhook) stops the sending until the URL changes or
  `!notify test` (which tries once). One warning is logged.
- **Failures are logged at most once in 10 minutes.** Nothing the sink does is thrown into the bot.

**Testing without Discord.** No test contacts Discord. The unit tests and the `panel-discord` e2e post to a fake
webhook server inside the test (ports 10120 to 10129; `N1_PANEL_PORT` and `N1_FAKE_PORTS=<lo>-<hi>` move them)
through `BEDROCKBOT_DISCORD_TEST_ORIGIN`. That variable accepts only `http://127.0.0.1:<port>` or
`http://localhost:<port>`; the path stays the webhook's, and the URL must still pass the shape check. Set to anything
else, the bot logs an error and sends nothing. The fake server answers 204; the unit tests feed 429, 401, 404, 5xx and
requests that never answer.

## Ask the owner

`tasks/ask.ts` `AskBox`, one per task (`askBoxOf(task)`).

```ts
const q = box.ask({ key: 'queue-fail', text: 'job #4 ... failed: retry it, go on with the next, or pause the queue?',
  choices: [{ id: 'retry', label: 'retry it', aliases: ['yes'] }, { id: 'next', label: 'go on', aliases: ['no'] }, { id: 'stop', label: 'pause' }],
  default: 'next', waitMs: 120_000 });
const a = await q.answer; // { choice, how: 'panel' | 'chat' | 'console' | 'timeout' | 'replaced' | 'closed', by?, afterMs }
```

Each rule, and why:

- **The default is required, and it is one of the choices.** It is what the bot did before it asked. So a question
  nobody answers never makes anything riskier, and nothing waits for ever.
- **The wait is bounded**: 10 s to 30 min, whatever the caller asks. A shorter wait could not be answered; a longer
  one would hold the work all night.
- **One question per key.** A second one replaces the first, which takes its default (`replaced`). At most 4 are
  open; a fifth closes the oldest with its default (`closed`). The task stopping closes them all.
- **Every question and every answer is an event and a log line**: `ask.asked` (notable: the timeline shows it) and
  `ask.answered` (`ask: #2 answered retry by Steve (panel) after 14 s`, `ask: #3 unanswered after 2 min 0 s: next
  (the default)`). The question is also said in the game chat, kept past the chat's rate limit (`sayKept`):
  `ask #2: ... !answer 2 retry|next|stop (!yes retry, !no next); in 2 min 0 s: next`.
- **What a question shows elsewhere** (`AskSpec.title`, `detail`, `push`, and per choice `short` and `done`) is for
  Discord's layout; the game chat's text is unchanged.

**Answers.** The panel's alert slot (on every tab) and Activity's Questions have a button per choice with the countdown;
a tap sends `!answer <id> <choice>` through `POST /api/cmd`. `!answer` takes a choice by its word, its number or an
alias, with or without the id (without only when one question is open). `!yes` and `!no` answer when no `!do` plan waits
and exactly one open question has a choice with that word (`AskBox.takes`); with two such questions neither is guessed,
and a plan from `!do` keeps them first. An answer from the panel is marked `panel`, one from the server console
`console`, one from the game `chat`, one from Discord `discord`. `!answer`, `!yes` and `!no` answering a question do not
pause the queue: they are not work.

**Where it is used: a failed queued job** (`askOwner`; [queue.md](../queue.md) "A failed job"): the choices `retry`
(the job again, first in line), `next` (go on), `stop` (pause the queue); the default is the queue's `onfail` rule;
the queue holds while it asks, and with `onfail stop` the pause is saved at once.

## Sizes

The away block and the timeline have budgets in `health/panel/budgets.ts` (`away`, `timeline`); the unit worst cases
are in decision 0116 "Measured".
