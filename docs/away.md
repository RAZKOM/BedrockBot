# Away mode

Leave the bot with a queue of jobs ([queue.md](queue.md)) and come back later: the panel's Activity tells you what
happened, alerts reach you while you are away, and a failed job can ask you what to do next.

Away mode answers three questions:

- What happened? The timeline and its summary line, in the panel's Activity ([panel.md](panel.md) "Activity").
- What needs me now? Notifications, the panel's alert slot and the tab title.
- What should the bot do when a job fails? A question with choices, a wait and a default.

None of it moves the bot. An answer chooses among paths the bot already had, and a question nobody answers ends the
way the bot behaved before questions existed.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `notify` | on | alerts and questions become notes for the open panel pages, through the rate limit ("Notifications") |
| `notifyDiscord` | off | the same notes to a Discord channel through your own webhook ("Discord" below) |
| `discordBot`, `discordNotes` | off, dm | the same notes through your own Discord bot, a question's choices as buttons ([discord.md](discord.md)) |
| `discordText` | on | off: the Discord bot takes slash commands only and needs no privileged intent ([discord.md](discord.md)) |
| `askOwner` | off | a failed queued job asks you: retry, go on or pause |
| `askWaitS` | 120 s (10 to 1800) | how long a question waits before its default is taken |

The switches other than `notify` are off by default because each one changes what leaves the machine or when the
queue goes on. `notify` is on: its notes stay on the bot's machine and reach only an open panel page, and a stalled or
failed job nobody hears of is the failure the alerts exist for. The timeline needs no setting: it only reads the
event history ([events.md](events.md)). Notes are made while `notify` or `notifyDiscord` is on; each path gets them
only while its own switch is on.

## Commands

| Command | What it does |
|---|---|
| `!notify` (or `!notify status`) | where notes go: the panel switch and the counts, then a line for Discord |
| `!notify test` | one test note through every path that is on, outside the rate limit, and what happened on each |
| `!answer` | the questions that wait |
| `!answer <choice>` | answers the only open question, by its word, its number or an alias |
| `!answer <id> <choice>` | answers one question by its id (`!answer 2 retry`) |
| `!yes` / `!no` | answer too, when no `!do` plan waits and exactly one open question has a choice with that word |

`!notify`: `notify: panel on; 3 notes made, 0 folded, 0 waiting`, then `discord: on, webhook set (id ...5678,
discord-webhook.url); 3 sent, 0 failed, 0 dropped, 0 waiting; last sent (204) 2 min 0 s ago`. `!notify test`:
`panel: a note for the open pages`, `discord: sent (204)`.

## The timeline

The panel's Activity reads the event history and groups it.

- **By job**: each job you queued is one group, from its start to its end; the time between jobs is grouped by the
  hour, in your own time zone. You think in the jobs you queued ("did the kit finish?"); what happened between them (a
  chore, a night, a fight at home) has no job to hang it on.
- Newest group first, at most 48. Older groups are counted, and a shorter time span shows them.
- In a group, **the head lines** tell its story: alerts in red and notable events in amber, oldest first, at most the
  newest 10. One **facts** line says what was gained and lost (the top 4 each), fights, kills and damage, chores run and
  commands started. The routine events are **folded** into counts (`7 more: 3 commands, 4 item changes`); a tap shows
  them all. A night of chores is hundreds of routine lines: you want the few that matter first.
- **The summary line**: `while away 3 h 12 min: 5 jobs done, 1 failed, 0 deaths, 1 reconnect`. Jobs, failures, deaths
  and reconnects are always said, even at 0, because "0 deaths" is news too. Cancelled jobs, jobs partly done, kicks
  and questions (with how many went unanswered) are said only when there are any. A command you typed outside the
  queue (a `!goto`) counts as a job too.
- **Since I last looked.** The page remembers when you last looked, in this browser. Leaving Activity, or **Mark
  seen**, sets it. A first look from a browser, or a browser that blocks storage, shows the last 8 h and says so.
- Activity reads at most 5 000 events; when the time span held more it says so, and the counts are then lower
  bounds.

The panel's Advanced tab has a **Discord** part under Diagnostics: the webhook's line and the Discord bot's three lines,
as `!notify` and `!discord` say them, read when it opens and every 10 s while it shows ("Discord" below).

## Notifications

What notifies: every **alert**, every **question**, and the end of a danger. Each note says what happened and what you can do:

| What happened | The note | What you can do |
|---|---|---|
| the bot died | the bot died | nothing at once: it respawns by itself, and what it carried lies at the spot for 5 minutes; on a world that keeps inventories it says the bot kept its things and nothing lies at the spot; the panel's Activity shows what led to it |
| the bot was kicked | the bot was kicked (not for a game version the server refused when the bot joins with its next version by itself: [versions.md](versions.md) "Choosing a version") | nothing when it reconnects by itself; else start it again on its machine |
| the connection was lost for good | the bot lost the connection for good | start it again on its machine |
| a question | the bot asks (#N); on Discord the question's own title, such as `Job #7 failed: !goto zzqxtest` | answer in the panel's alert slot or Activity, or `!answer N <choice>` in the game, before the wait runs out (the default is named) |
| a job failed, ended partly done or stalled | `job #4 !mine coal 16 failed`, `... partly done`, `... stalled` ("Alerts") | the job's why says what would let it finish |
| a job that ran 10 min or more ended partly done or failed | `job build partly done after 3 h 12 min`; the owners in the game get the line as a whisper | the job's why says what would let it finish |
| a running job got nothing done for 30 min (cells placed, blocks mined, crops harvested), or was held that long | `job build made no progress for 45 min`, `job build held for 31 min`; again every 30 min; `job build is getting on again` when it does | look where it is and what it does (`!build status`), or stop it ([processes.md](processes.md) "Working without getting anywhere") |
| the brake tripped | the bot stopped working (the brake) | look at why, then `!brake release` ([queue.md](queue.md) "The brake") |
| the bot starving with nothing to eat, or at critical health, for a minute | the bot is starving, the bot's health stays low (again every 30 min, `(for 31 min)`); the bot is out of danger when it is over | bring it food, or send it home ([survival.md](survival.md) "When the bot is in danger") |
| another alert | its line | the panel's Activity has the rest |

**The rate limit**, so 3 deaths in a minute are not 3 pings:

- One kind at most once a minute. The ones in between fold into one note sent when the minute ends: `the bot died (2
  times in 20 s)`, with the last one's text.
- At most 5 notes in 10 minutes over all kinds. Beyond that they wait, folded by kind, until there is room.
- A question is never held by the 5 in 10 minutes and never folded with another, because it has a deadline; at most
  one every 10 s. At most 4 questions are open.

The bot keeps the newest 20 notes; the panel's Activity shows them.

### Alerts

A job that ends short is an alert: you hear of it without opening the timeline.

- A queued job that failed (by its own result, a stall, a time limit, a disconnect) or ended partly done.
- The same for a command typed outside the queue. A chore's end makes no note.
- A job the bot stopped because it made no progress says `stalled` ([processes.md](processes.md) "The watchdog").
- A job that ran 10 minutes or more and ended short: one note for the whole job (a build's rounds and steps
  together), in place of its own; the owners in the game also get it as a whisper, or the public chat when no owner
  is in the game ([processes.md](processes.md) "When a long job ends short").
- A running job that got nothing done for 30 minutes, or was held that long; nothing is stopped
  ([processes.md](processes.md) "Working without getting anywhere").
- The brake ([queue.md](queue.md) "The brake"): urgent, never held by the 5 in 10 minutes.
- Deaths, kicks and a lost connection.
- The bot starving with nothing to eat, or at critical health, for a minute: urgent, never held by the 5 in 10
  minutes; again every 30 minutes while it lasts, and a note when it is over
  ([survival.md](survival.md) "When the bot is in danger").

A job ended by a death, a restart or the brake makes no job note: the death, the restart or the brake has its own.
Neither does a job you or a newer command stopped (it is cancelled, not short). A queued job that is tried again
([queue.md](queue.md) "Retries") notes only its last try's end.

**One note per job's end, a summary when several end close together.** The first job end in a minute is a note at once
(`job #4 !mine coal 16 failed`, its why as the body); the ones within the next minute fold into one summary when the
minute ends: `3 more jobs ended short in 20 s`, each one named
(`#5 !goto field stalled; #6 !smelt iron 8 failed; #7 !bring iron 20 home partly done`).

With `askOwner` on, a failed queued job gives two notes: the failure, then the question about it.

## Where notes reach you

The panel is served over plain http on the bot's machine, to the LAN or a VPN address. A browser shows a system
notification only on a **secure page**: https, or http on `localhost` / `127.0.0.1`.

| Where you are | What you get |
|---|---|
| the page open, anywhere | the alert slot, the tab title `(2) ...`, the count on the Activity tab |
| the page open on the bot's machine (`127.0.0.1`) | also a system notification: the page asks for permission when you tap the device switch |
| the page open over the LAN or a VPN (a phone) | no system notification (the browser forbids it on plain http); a short tone plays instead, once you have tapped the device switch (browsers allow sound only after a tap) |
| the page open behind https ("A secure page") | a system notification while a panel tab is open, in the foreground or the background |
| the page closed | nothing from the panel |
| Discord | a message and a push on a phone with the Discord app, with the page closed, on any network ("Discord", [discord.md](discord.md)) |

## A secure page

The panel itself speaks plain http. https comes from a front you run on the bot's machine or your network: any
reverse proxy (Caddy, nginx, Apache, Traefik), `tailscale serve` on a tailnet, or another TLS front with a certificate
the phone trusts. The bot neither needs nor prefers one. Whatever the front, it must:

- **Pass the `Host` header unchanged.** A POST from the page carries `Origin: https://<the name in the address bar>`,
  and the panel accepts it only when it equals `https://<Host>` (or `http://<Host>`). A front that rewrites `Host` to
  `127.0.0.1:<port>` turns every command into a 403 `cross-origin request`.
- **Pass `Origin` and `Cookie` through, and serve the panel beyond the loopback.** With `panel.host` `127.0.0.1` the
  panel answers only a `Host` that names the loopback (403 `this panel serves this machine only`), so a front that
  keeps the `Host` needs `panel.host` `0.0.0.0` (or the address the front connects to). Each browser then signs in
  once, as on the LAN ([panel.md](panel.md) "Sign-in"); a script behind the front passes `Authorization` too.
- **Not buffer the stream.** `GET /api/stream` sends a heartbeat every 5 s, and the panel sends
  `X-Accel-Buffering: no` and `Cache-Control: no-transform`. A front with a read timeout under 5 s, or one that holds
  the response until it ends, leaves the page polling: it still works, a second or two behind.

Examples, not requirements: Caddy's `reverse_proxy 127.0.0.1:<panel port>` keeps the Host and streams by default;
nginx needs `proxy_set_header Host $host;` and `proxy_buffering off;`; `tailscale serve --bg --https=443
http://127.0.0.1:<panel port>` serves the panel at `https://<machine>.<tailnet>.ts.net/` inside one tailnet. None of
these was measured with the panel by this project. The rules above are what the panel checks.

## Discord

A closed page gets nothing, and a phone's system notification needs https. A Discord webhook reaches a phone with the
page closed, on any network, with no https: the bot posts each note to a channel, and the Discord app shows a push
for it. Nothing in the bot names a server or a channel: every user makes their own webhook. A webhook is one way: to
answer a question from Discord, or to command the bot there, set up the Discord bot ([discord.md](discord.md):
slash commands and `!discord setup` are there too).

**Set-up (once).**

1. In Discord, on a server where you may manage webhooks: open the channel's settings (the gear by its name), then
   Integrations, Webhooks, New Webhook. Name it (that name shows as the sender), then Copy Webhook URL. A private
   channel is best: anyone who can read the channel sees what the bot sends.
2. Give the URL to the bot, in one of two places:
   - the environment where the bot starts: `BEDROCKBOT_DISCORD_WEBHOOK=https://discord.com/api/webhooks/123/EXAMPLE`;
   - a file named `discord-webhook.url` in the config directory (next to `config.json`; by default
     `%LOCALAPPDATA%\bedrockbot\` on Windows), with the URL on one line (blank lines and `#` comments are skipped).

   The environment wins over the file, and `--no-config` leaves the file unread. The bot reads the URL at start and
   again on every `!notify` and `!set notifyDiscord`, so a file put in place while the bot runs is picked up without
   a restart.
3. `!set notifyDiscord on`. The reply says whether a URL is set: `notifyDiscord: webhook set (id ...5678,
   discord-webhook.url); !notify test sends one`, or `no webhook URL is set, so nothing is sent: ...`.
4. `!notify test` sends one test message: `discord: sent (204)`.

**Never through chat.** The game chat is read by every player and written to the bot's log and the event history,
and a webhook URL is all anyone needs to post in that channel. So no command or setting takes it, and the bot never
prints it: everything says only `set (id ...5678, <where>)` (the last 4 digits of the webhook's id, which is not the
secret part), `not set`, or why it was refused. `discord-webhook.url` is in `.gitignore`, and the bot warns when that
file sits inside the repository. Only Discord's own webhook address is accepted (`https://discord.com/api/webhooks/<id>/<token>`
and Discord's other hosts); a refusal names the rule broken, never the value.

**What you see.** Each note is one message: a push line that says what happened (`The bot died: zombie at 10 64 -4`,
`Job #7 failed: retry, skip or pause the queue?`), then a title, one line of cause and the time; red for an alert,
amber for a question, blurple for a test. A question adds when its default is taken (`Unanswered: Skip in 5
minutes`, in your own clock) and how to answer: ``Answer: `!answer 7 retry`, `next` or `stop` in the game or the
panel``. Nothing the bot sends can ping `@everyone`, a role or a user. The examples: [discord.md](discord.md) "What
you see".

## Ask the owner

With `askOwner` on, a queued job that fails asks you ([queue.md](queue.md) "A failed job"):

- The choices: `retry` (the job again, first in line), `next` (go on), `stop` (pause the queue).
- The default is the queue's `onfail` rule, so unanswered is what the queue did without the question. It is taken
  after `askWaitS`.
- The queue holds while it asks. With `onfail stop` the pause is saved at once, so a restart during the question
  leaves the queue paused.

The question is said in the game chat: `ask #2: job #4 ... failed: retry it, go on with the next, or pause the queue?
!answer 2 retry|next|stop (!yes retry, !no next); in 2 min 0 s: next`. It shows in the panel's alert slot (on every
tab) and in Activity's Questions with a button per choice and the countdown, as a note, and on Discord with buttons.

**Answering.**

- **In the panel**: tap a choice in the alert slot or in Activity's Questions (it sends `!answer <id> <choice>`).
- **In the game**: `!answer` lists the open questions; `!answer <choice>` answers the only one; `!answer <id>
  <choice>` answers one by its id; `!yes` and `!no` answer when no `!do` plan waits and exactly one open question has a
  choice with that word (with two such questions neither is guessed; a `!do` plan keeps `!yes` / `!no` first).
- **On Discord**: press a button ([discord.md](discord.md)).

The reply: `ask: #2 answered: retry`; the log: `ask: #2 answered retry by Steve (panel) after 14 s`, or `ask: #3
unanswered after 2 min 0 s: next (the default)`. Answering does not pause the queue.

## When it fails

| You see | What to do |
|---|---|
| `discord: not set (BEDROCKBOT_DISCORD_WEBHOOK or discord-webhook.url in the config directory; ...)` | put the URL in place (step 2 of "Discord") |
| `discord: off (!set notifyDiscord on)` | `!set notifyDiscord on` |
| `discord: refused (...)` | the URL is not a Discord webhook address; copy it again from Discord |
| `discord: 401 the webhook is invalid or was deleted` (or 403, 404) | make a new webhook and put its URL in place; sending stops until the URL changes or `!notify test` |
| `discord: 429 rate-limited: wait ...`, `discord: rate-limited for ... more` | Discord is limiting the webhook; the bot waits by itself |
| `notify: away mode is off (the panel is off and no Discord sink)` | turn the panel on, or set up Discord |
| `ask: no question waits` | nothing to answer |
| `ask: 2 questions wait (#2, #3): !answer <id> <choice>` | name the question: `!answer 2 retry` |
| `ask: #2 has no choice x (1 retry, 2 next, 3 stop)` | use one of the words or numbers listed |
| `ask: no question takes !yes` | no open question has a `yes` choice; use `!answer` |
| no system notification on a phone | the page is plain http over the LAN or VPN: use "A secure page", or Discord |

## What it does not do

- A closed page gets nothing except through Discord (the webhook or the Discord bot). Web Push, which could wake a
  closed page, and other channels (mail, ntfy, Pushover, Telegram) are not built.
- The webhook is one way: answer in the game, the panel, or through the Discord bot's buttons.
- Over plain http on the LAN or a VPN an open page has a tone, the alert slot and the title, not a system
  notification.
- A system notification on Chrome for Android behind https was not tried on a phone.
- Only a failed queued job asks. Other places that could ask (a death far from home, a trip refused for wear) do not.
- A death during a queued walk ends the job cancelled, so it does not ask ([queue.md](queue.md) "Known limits").

How it works: [dev/away.md](dev/away.md). Decisions [0116](decisions/0116-away-mode.md) (away mode and the webhook),
[0152](decisions/0152-watchdog-brake-alerts.md) (jobs that end short as alerts), [0118](decisions/0118-discord-bot.md)
(the Discord bot), [0156](decisions/0156-panel-by-the-owners-questions.md) (Activity and the alert slot).
