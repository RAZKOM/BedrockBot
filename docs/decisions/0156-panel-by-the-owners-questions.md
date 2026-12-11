# 0156: The panel is laid out by the owner's questions, with one strip, one alert slot and one preview

Date: 2026-11-30. Status: accepted. It replaces the five views of [0062](0062-map-screen.md),
[0065](0065-storage-database.md), [0115](0115-job-queue-and-standing-goals.md) and [0116](0116-away-mode.md) with one
layout, and reads what [0150](0150-how-a-job-ended.md) (results), [0151](0151-message-levels-and-channels.md) (levels),
[0152](0152-watchdog-brake-alerts.md) (the watchdog and the brake) and [0153](0153-retries-and-resume.md) (tries) put
in the state. Sign-in and roles on the server are their own work; the page reads `GET /api/me` and the devices. One
new state field (`brake`), no new setting, no new dependency. Details are in [../panel.md](../panel.md) "Layout".

## Context

The panel had five full-screen views (map, cards, storage, jobs, away) with a different set of buttons on each. The
same fact had several homes: the current job was in the map's HUD, the Status card, the Jobs view and the Away
timeline, each in other words. A command could be typed in two boxes, neither on the map. A question, the most urgent
thing the panel can show, waited in the Away view. The inventory and the storage answered one question in two views.
146 settings sat in one table next to counters only a developer reads. Every action confirmed itself in its own way
(a sheet's Send, a storage confirm, two taps). On a phone the owner away needs four answers in order: is it all right,
does it ask me something, why did it stop, what happened.

## Decision

1. **Organise by the owner's questions, not by subsystem.** Always shown: the **Now strip** (the link, the job in
   plain words with its count, time left and why, the vitals, Pause and Stop) and the **alert slot** under it (one
   thing at a time: the brake, then a question, then a stalled job, each with its own buttons). One tap away:
   **Activity** (now, the questions, the queue, the results, the notes, one window and one detail level), **Items**
   (carried and stored with one search), **Settings** (the mode, the 15 that `!set` shows, the standing goals), and
   **Advanced** (every other setting, the log, the processes, the counters, access, the reference).
2. **Desktop and phone are two layouts.** A desktop always shows the map with the command bar under it and a dock
   for the four tabs. A phone opens on Now (the strip as a card, the alert, Activity) with a tab bar of Now, Map,
   Command, Items and More; the strip folds to one line with Stop on the other tabs.
3. **One command bar and one preview.** Every action, from the bar, a chip, the map, a cell, an Items row, a Retry or
   a mode, opens one card with the exact command and its checks (the role, the link, the brake, what happens to the
   running job, the action's own limits), then Run now, Add to queue or Cancel. After a Run now the queue goes on by
   itself. A command that only answers runs at once.
4. **Limits as data.** The map's box actions carry the bot's own limits (a quarry 512 across and within 64 blocks, a
   build 262 144 blocks) and say them before sending; a box is no longer held to 64 on a side.
5. **The page follows the role.** A member may do everything except change the settings, the roles and the brake; a
   viewer runs nothing. The page hides what the role may not use, the preview says why, and the server checks again.
6. **Every old feature keeps a place**, listed in [../panel.md](../panel.md) "Where each feature went" and checked by a
   guard test. Dropped on purpose: the quick-button editor, the two-tap arming, the group by hour, the clock dial.

## Consequences

- The page and its modules grew: the HTML from 178 305 to 188 493 bytes on the worst-case fixture and the modules from
  236 171 to 265 016 bytes raw (89 011 gzip); the budgets are 190 000 and 270 000.
- A new feature goes in the place that answers its question and gets a row in the guard test's feature list.
- The phone and the desktop share one page and one set of modules; the layout is CSS and one `views` switch.
- The page leans on the sign-in endpoints (`GET /api/me`, `/api/devices`) for the role and the devices; without them
  it behaves as the owner and says the bot has no device sign-in.

## Addendum (2026-12-11): Designs is a phone tab (Track PH1)

On a phone the Designs screen was behind More, two taps from anywhere, and the owner looked for it on the tab bar. The
question it answers (what will the bot build, and how does it look) is one the owner asks from the phone. Decided: the
phone's tab bar is Now, Map, Command, Items, Designs and More (six columns); Designs opens in one tap from any tab, and
More keeps Settings and Advanced. On a desktop nothing changes (Designs is a dock tab).

The page's own `<html data-tab>` (the tab that shows, set by the script in `<head>`) is never one of the tab buttons: a
tab click handler bound to it ran on every tap that bubbled up and took the Command sheet down the moment it opened, so
no phone browser could send a command from the sheet since this layout came in.
