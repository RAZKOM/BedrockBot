# 0164: A reply to a person goes first; a job's steps wait, merge or leave the chat

Date: 2026-11-30. Status: accepted. It builds on [0151](0151-message-levels-and-channels.md) (levels and channels)
and the reply queue ([../chat-style.md](../chat-style.md) "The reply queue"). There is no new dependency and no new
setting. Details are in [../chat-style.md](../chat-style.md) "Which line goes first".

## Context

- The bot sends at most 8 messages in 10 s, chat and whispers together. Every line waited in one queue in the order
  it was said, so a player's `!pos`, a member's refusal or a question waited behind the step lines of jobs nobody
  was watching: 6.9 to 8.4 s on a local server with one busy job, about 10 s for a refusal in the operator e2e.
- The 8 in 10 s is the bot's own guard. BDS 1.26.60.6 relayed 40 chat lines, 40 whispers and 20 + 20 mixed, each
  sent at once by one player, within 0.12 s with no kick: the server has no limit of its own to keep to.

## Decision

1. **Each line has a priority, set where it is made**: `alert` (tagged at the brake, a death, the watchdog's stop, a
   bot that needs help, a danger and its end, a player's death notice), `reply` (every `quiet` line, a line for the
   asker alone, `sayKept`, and what a command a person typed says while its handler runs plus its first line),
   `progress` (everything else). Never from the text.
2. **Order**: waiting alerts before replies before progress; in the order said within one priority.
3. **Progress gets half the window** (`PROGRESS_RESERVE` 4 of 8), so a reply or an alert finds a slot at once.
4. **Under pressure only progress gives way**: waiting lines of one command and priority are joined; at most 6
   progress messages wait and one still waiting 10 s after it was said is dropped from the chat. A job's reply carries
   its newest waiting step ahead of it and drops the older ones. The log counts what was joined or dropped; the chat
   says nothing; the panel's list got every line when it was said.
5. **The guard stays 8 in 10 s for chat and whispers together** until the Realm is measured.

## Consequences

- A busy bot answers a typed `!pos` in 107 to 236 ms (bds-reg, n = 24), down from 6.9 to 8.4 s (n = 12).
- About half of a job's lines reach the chat when it says one every 250 ms; the rest are in the panel's Activity.
- The builder and `!get` tag their own lines: a build's start line and end line are replies, so an auto-resumed
  build's end reaches a busy chat; out of blocks, cut off from the stands, nothing fetched, a fetch stopped or ended
  by a death, an auto-resume too far away, what `!get` cannot get and a `!get` job ended by a step that got nothing at all are
  alerts (one done short stays a reply); the rest of their lines progress.
