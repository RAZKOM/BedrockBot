# 0155: Three roles checked in the command dispatch, and the panel signs in each device with a code

Date: 2026-11-30. Status: accepted. It builds on [0026](0026-lan-control-panel.md) (the panel on the health
port behind a token), [0118](0118-discord-bot.md) (Discord as a door to the same handler), [0115](0115-job-queue-and-standing-goals.md)
(the job queue) and [0151](0151-message-levels-and-channels.md) (replies to the one who asked). Two new settings
(`members`, `panelTokenLogin`), no new dependency. Details are in [../commands.md](../commands.md) "Who may do what",
[../panel.md](../panel.md) "Sign-in" and "Threat model", and [../queue.md](../queue.md) "A command typed meanwhile".

## Context

The bot knew two kinds of people: an owner, who could do everything, and everyone else, ignored. A friend who should
be able to send the bot for wood could only be made an owner, with the settings, the brake and the op-level slash
commands of `!test cmd`. The panel let in whoever held its one token: the token sat in a link that was copied between
devices, could not be taken back from one device, and was a second owner check beside the chat's. Discord had its own
refusal list. Each door checked in its own way, so a gap in one was a gap for everything behind it. And a command run
from the panel's "Run now" paused the queue until someone typed `!queue resume`; an owner who sent one walk found the
queue still stopped hours later.

## Decision

1. **Three roles**: owner (`owners`, the console while `consoleOwner` is on), member (the `members` setting), and
   everyone else. A member may do everything except change settings, roles and the brake, and `!run`, `!test`,
   `!quit`; everyone else only the read-only commands. Each command's role is declared next to the commands
   (`chat/roles.ts`, with argument rules: `!set <key>` shows for a member, `!set <key> <value>` is an owner's); a
   command without an entry needs an owner, and a guard test fails for any registered command without one.
2. **One check, in the dispatch** (`Chat.handleLine`). Every door hands in who sent the line and with what role: the
   game chat and whispers by name, the panel by its signed-in device, Discord by `discordUsers` (a bare id an owner,
   `=member`, or `=<gamertag>` that player's role), the queue by the role of whoever queued the job. The role rides the
   command scope, so a nested dispatch (a `!do` plan's steps) is checked the same way.
3. **The panel signs in each device.** With no signed-in device it serves the sign-in page and nothing else. A device
   gets a six-digit code, single use, 5 minutes, bound to that browser by an HttpOnly, SameSite=Strict cookie. Three
   ways to complete it: `!panel login <code>` in the game (the bot whispers what it would sign in, the browser, its
   address and when it asked, and `!panel login yes` confirms: typing a code is a confirmation, not a blind accept);
   a code sent by Discord DM to a `discordUsers` user; approval by a signed-in device (the same preview first: the
   code entered twice), at most with the approver's role. A device stays in 90 days with a random id in its cookie
   (the file keeps its hash), its role checked again against its person's role now on every request. 5 wrong codes lock that address 5 minutes; 15 from everyone lock
   every attempt 5 minutes. The bot never says a code; every reply about sign-in is a whisper to the one who asked.
   The page (decision 0156) follows the same rules: Access's Approve shows the preview and Confirm sends the same code
   again; the server writes the device's role into the page, so nothing the role may not use shows before `/api/me`
   answers; a 401 from any API call sends the page to the sign-in.
4. **The token stays the scripts' route and the recovery path** while `panelTokenLogin` is on (the default): the
   bearer header (and the token in an API call's query) is an owner on every path, `POST /api/cmd` included, exactly
   as before, and makes no device; the `?token=` link makes a browser an owner's device. It is shown nowhere a
   newcomer looks.
5. **`!run </command>` replaces the body of `!test cmd`**, which stays as its alias. Sending a slash command as the bot
   is an owner's tool, not a test-bench feature: it needs the bot op'd but not `testMode`, and it keeps the refusal of
   `/op`, `/kick`, `/ban`, `/stop` and the like. The alias stays because the runbook and the Realm procedures use it.
   `!say <text>` is a member's.
6. **A typed command holds the queue until it has ended**, then the queue goes on by itself in one line. A bare
   `!stop` still pauses it.

## Consequences

- A member can be given the bot without the settings; a guest who types `!set` is told who may.
- Losing a phone no longer means a new token for every device: `!panel revoke <name>`.
- The panel cannot be opened by a link alone any more (once the token login is off). Anyone who reaches the port can
  ask for a code, but a code works only with an in-game, Discord or device confirmation by someone who is signed in,
  and only on the device that asked for it.
- 15 wrong codes from anyone block sign-in for everyone for 5 minutes: a nuisance an attacker who reaches the port can
  cause, accepted against guessing.
- A new command needs a line in `COMMAND_ROLES`, or only the owner can use it. The page's preview keeps its own copy
  of the rules (a browser module cannot import the chat's); a guard test runs every command for a member and a guest
  against `COMMAND_ROLES`.
