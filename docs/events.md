# Event history

The bot keeps a history of what it does, on its own machine, across restarts: connections and kicks, deaths, fights,
jobs and how they ended, items gained and lost, chests filled and emptied, questions and your commands.

The panel's Activity ([away.md](away.md)) is built on it: the timeline, the summary line and the notifications all
read this history. You can also read it yourself over the panel's address ("Reading the history").

## What it records

- Connections: the first connection, reconnects, kicks and a connection lost for good.
- Deaths and respawns; fights (the damage summary), kills, flights from danger, damage taken (one line a minute).
- Jobs: each command or chore that ends, how it ended (done, partly done, failed, stopped) and why, with the counts.
- Queued jobs: start and end, retries, and the brake.
- Items gained and lost (one line per job and per minute, never per item), and what went into or out of a chest,
  barrel or shulker box.
- The home return, food, tools or rockets running low, your commands (from the game chat, the server console, the
  panel or Discord), and the questions the bot asked you with their answers.

Nothing secret is recorded: the files are plain text.

## Where the files are

| What | Where |
|---|---|
| the files | `<config dir>/events/<server id>/YYYY-MM-DD.jsonl` (UTC days), next to `<config dir>/cache/<server id>/`; default `%LOCALAPPDATA%\bedrockbot\events\` or `~/.bedrockbot/events/` |
| another root | env `BEDROCKBOT_EVENTS_DIR` (the e2e uses a temporary directory) |
| memory only | env `BEDROCKBOT_EVENTS=0`, or `--no-config` without `BEDROCKBOT_EVENTS_DIR` (tests, like the runtime settings) |

On start the log says `events: <dir> (continuing after id 1234)` or `events: in memory only (...)`. Each server has
its own history (the world cache's server id), so a Realm and a local server never share one.

A busy hour (mining, two fights, a few chests, a dozen commands) is about 100 events of 200 to 400 bytes, so a day is
well under 1 MB; the 64 MB default holds weeks.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `eventsDays` | 14 (1 to 365) | days kept; older files are deleted |
| `eventsMaxMb` | 64 (1 to 4096) | the size cap: the oldest days go first; today's file is never deleted |

Both are in the `system` group of `!set` (`!set eventsDays 14`, `!set eventsMaxMb 64`). Old files are deleted at the start, every hour and when the UTC day changes.

## Kinds

Every event has a kind and a severity. The table is generated from the bot's registry; `?` = optional field.

<!-- events:kinds -->
| kind | severity | fields | when |
|---|---|---|---|
| `connection.connected` | info | `server` `version` | first spawn of this run |
| `connection.reconnected` | notable | `server` `offlineS` | spawned again after a lost connection |
| `connection.disconnected` | notable | `reason` `kind` `sessionS` `retryInS?` | the session ended and a reconnect is scheduled (kicks have their own kind) |
| `connection.kicked` | alert | `reason` `message?` `willReconnect` | the server sent a disconnect packet |
| `connection.lost` | alert | `reason` `kind` | the session ended for good: a version mismatch, retries used up, reconnect off (the bot leaving on purpose is not recorded) |
| `life.died` | alert | `n` `cause` `messages?` `at?` `kept?` | the bot died (cause from death_info when the server sent one; kept: the world keeps inventories, when known) |
| `life.respawned` | info | `at` | back alive after a death |
| `life.playerdied` | alert | `player` `cause` `at?` `dim` `waypoint` | an owner or member died: where (when known), how, and the waypoint that marks it |
| `life.danger` | alert | `why` `health` `food` `sinceS` `again` `text` | the bot has been starving with nothing to eat, or at critical health, for a minute (`again`: still so, every 30 min); `text` is the line it said |
| `life.recovered` | notable | `health` `food` `afterS` `text` | the danger of life.danger has been over for a minute (not after a death: the death says it) |
| `combat.fight` | info | `mob` `outcome` `ticks` `attacks` `landed` `damageTaken` `kills` | one fight ended: the damage summary (attacks, hits landed, damage taken, kills) |
| `combat.kill` | info | `mob` | a mob the bot fought died |
| `combat.flee` | notable | `why` `from` `health` | a flight started (low health, a creeper, recovering) |
| `combat.damage` | info | `hits` `damage` `by` `periodS` | damage taken, batched: one event per minute with hits (and before a death) |
| `job.started` | info | `job` `kind` `line` `by?` | a process that ends (a command, a chore episode, the home return) was added |
| `job.finished` | info | `job` `result` `durationS` `got?` `wanted?` | a job reached its goal (decision 0150: state done), with what it got when it counts |
| `job.partial` | alert | `job` `why` `durationS` `got?` `wanted?` `kind?` `queued?` `onward?` | a job ended by itself short of its goal (state partial: got some, or skipped some), with why and what would finish it; `kind` and `queued` say whose (decision 0152: a command typed outside the queue notifies) |
| `job.failed` | alert | `job` `reason` `durationS` `got?` `wanted?` `endedBy?` `kind?` `queued?` `onward?` | a job ended without its goal (state failed), with why; `endedBy` when a death, a restart, a limit, the watchdog or the brake ended it; `kind` and `queued` as for job.partial; `onward`: one step of a job that went on another way (a trip's flight, then the walk), which notifies nobody |
| `job.stopped` | info | `job` `reason` `durationS` `by?` `endedBy?` `why?` | the owner or a newer command stopped a job before it ended (state cancelled; `reason` the manager's), and by whom when a command did it |
| `job.long` | alert | `job` `state` `durationS` `why` `endedBy?` `text` | a job that ran 10 min or more ended partly done or failed, not stopped by a person (a command, all its processes and steps); `text` is the line the owners got |
| `job.nowork` | alert | `job` `held` `minutes` `again` `text` | a running job whose count of work done (cells placed, blocks mined, crops harvested) stood still for 30 min (`held`: held that long by the night, a flee, food, danger); again every 30 min while it lasts; nothing is stopped |
| `job.working` | notable | `job` `afterS` `text` | the count of a job of job.nowork moved again |
| `items.changed` | info | `gained` `lost` `jobs` `periodS` | what the inventory gained and lost outside chests, batched: at the end of each job and once a minute |
| `container.deposit` | info | `at` `block?` `items` | items put into a chest, barrel or shulker box (one event per open) |
| `container.withdraw` | info | `at` `block?` `items` | items taken out of a chest, barrel or shulker box (one event per open) |
| `home.arrived` | info | `durationS` | the home return (after a fight, at dawn, after a respawn) arrived |
| `resource.low` | notable | `resource` `left` `detail` | carried food, a tool class or rockets (with an elytra) ran low; once until it recovers |
| `command.received` | info | `command` `text` `source` `sender` | an owner command ran (from the game chat, the server console, the panel or Discord) |
| `queue.started` | info | `id` `command` `by` | a queued job started (its command line runs as the owner) |
| `queue.finished` | info | `id` `command` `state` `end` `durationS` `why?` `endedBy?` `tries?` | a queued job ended done, cancelled (by the owner or a newer command: `endedBy`) or skipped, with its end line and why |
| `queue.partial` | alert | `id` `command` `end` `why` `durationS` `got?` `wanted?` `tries?` | a queued job ended short of its goal (decision 0150), with its end line and why; it counts as a failure for onfail and askOwner |
| `queue.failed` | alert | `id` `command` `end` `durationS` `why?` `endedBy?` `tries?` | a queued job ended without its goal, with its end line and why (`endedBy` a death, a restart, the time limit, the watchdog or the brake); `tries` when it was tried more than once |
| `queue.retry` | notable | `id` `command` `try` `tries` `cause` `why` `inS` `next?` | a try of a queued job ended short by a restart, a lost connection, a death or a passing fault: the same job goes on as its next try after `inS` (decision 0153), with the line it runs when that is not its command (`next`) |
| `brake.tripped` | alert | `trigger` `why` `count` `windowS?` `stopped` | the brake tripped (deaths, failed jobs in a row or reconnects in a short time): the queue holds, the commands and chores stop, survival runs on |
| `brake.released` | notable | `how` `by?` `afterS` | the brake was released (`!brake release`, the panel or Discord, or the `brake` setting turned off) |
| `ask.asked` | notable | `id` `key` `text` `choices` `default` `waitS` | the bot asked the owner a question with choices; unanswered, the default is taken after the wait |
| `ask.answered` | info | `id` `choice` `how` `by?` `afterS` | a question was answered (panel, chat, console, discord), or its wait ran out and the default was taken (timeout), or it was replaced or closed |
<!-- /events:kinds -->

## How serious each event is

- **alert**: look now, also when away: the bot died, was kicked, lost the connection for good, a job failed or ended
  partly done, the brake tripped. Every alert is a notification ([away.md](away.md) "Notifications").
- **notable**: worth a line in the panel's Activity even when nothing is wrong yet: a flight from danger, a reconnect, a
  resource ran low, a question, a retry.
- **info**: routine: jobs starting and finishing, fights, kills, items, chests, commands.

| Level | The panel's Activity (the timeline) | A notification (`notify` on) |
|---|---|---|
| alert | a head line of its group (red) | yes, through the rate limit |
| notable | a head line of its group (amber) | no; a question (`ask.asked`) is the one exception, because it needs an answer before its wait runs out |
| info | folded into the group's counts, shown on a tap | no |

## Reading the history

The panel's Activity is the usual way. The same history is served behind the panel's sign-in (docs/panel.md "Auth"):

| Request | Answer |
|---|---|
| `GET /api/events?since=&until=&kinds=&min=&limit=` | the events, oldest first, each with its display text |
| `GET /api/events/summary?hours=8` | what the bot did in the last hours: counts, items, chests, fights, every job with its result, deaths, the notable and alert lines |
| `GET /api/events/kinds` | the kinds, with their severity and fields |

Examples (the token as a bearer header, the scripts' route; a signed-in browser sends its device cookie):

```sh
curl -H "authorization: Bearer $TOKEN" "http://127.0.0.1:9466/api/events?min=notable&limit=50"
curl -H "authorization: Bearer $TOKEN" "http://127.0.0.1:9466/api/events?since=$(( $(date +%s) * 1000 - 8*3600*1000 ))&kinds=job"
curl -H "authorization: Bearer $TOKEN" "http://127.0.0.1:9466/api/events/summary?hours=8"
```

The parameters are in [dev/events.md](dev/events.md) "Query API".

## When it fails

- `events: writing ... failed (...); keeping events in memory only from now on`: the bot could not write to the
  events directory (a full disk, no permission). Nothing else stops: the panel and its Activity keep working, but
  events from then on are lost at the next restart. Fix the directory and restart the bot.
- A line cut off by a crash or a hand edit is skipped and counted (`skipped` in the API's answer), never fatal. A hard
  kill loses at most the last second of events.

## What it does not record

- Flight details (rockets used, go-arounds) are only in a flight job's result.
- A skill that refuses for lack of something (`eat: no food`, `no rockets in the hotbar`) records it as the job's
  failure reason, not as a low-resource event.
- The bot leaving on purpose (`!quit`, `--duration`) and failed connection attempts while offline.

How it works: [dev/events.md](dev/events.md). Decisions [0059](decisions/0059-event-store.md) (the history),
[0150](decisions/0150-how-a-job-ended.md) (how a job ended), [0152](decisions/0152-watchdog-brake-alerts.md) (jobs that
end short are alerts).
