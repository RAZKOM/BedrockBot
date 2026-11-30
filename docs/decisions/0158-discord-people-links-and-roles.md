# 0158: Discord people by command, linking a gamertag by a whispered code, and Discord roles in step

Date: 2026-11-30. Status: accepted. It builds on [0118](0118-discord-bot.md) (the Discord bot and its door) and
[0155](0155-roles-and-panel-sign-in.md) (three roles checked in the dispatch; the panel's sign-in codes). Four new
settings (`discordSync`, `discordOwnerRole`, `discordMemberRole`, `discordNicknames`), no new dependency. Details are
in [../discord.md](../discord.md) "People", "Linking a gamertag" and "Roles and nicknames in Discord", and
[../dev/discord.md](../dev/discord.md) "People and links" and "The role sync".

## Context

Signing in to the panel by Discord worked, but nothing said so: `!help` and `!panel` named only the in-game code, and
the way needed a Discord id in `discordUsers`, which the owner had to copy with Developer Mode and type as a setting.
A friend could not add themselves, and the owner could not add someone by name. The server's own roles said nothing
about who may command the bot.

## Decision

1. **Findable by help, not by diagnostics.** `!help`'s last line and `!panel` say the panel's code can come by Discord
   once the Discord account is added. The sign-in page shows the Discord way only while a code can go out, and nothing
   about why when it cannot: the owner asked that the product never show debug state to the people signing in.
   `!discord` opens with one plain line: connected or not, and how many people it knows.
2. **People by command** (the owner's in `COMMAND_ROLES`): `!discord add <who> [member|owner|<gamertag>]`,
   `!discord remove <who>`, `!discord people`, also `/add`, `/remove` and `/people` with Discord's user picker. They
   write `discordUsers` through the settings layer, as `!set` does. `<who>` is an @mention, an id, or a name looked up
   in the bot's servers (exact, ignoring case; two matches are refused). This is the one way `discordUsers` changes
   from Discord: `!set discordUsers` from Discord stays refused (decision 0118), but an owner's role change is the
   owner's wherever they type it, and the dispatch checks it as every other role change.
3. **A player links their own account** with `/link <gamertag>` (or `!link` in a direct message): the bot whispers a
   6-digit code to that player in the game, and `/link <code>` in Discord writes `<id>=<gamertag>`, so the account
   takes that player's role. It is open to anyone, a stranger too, because only the player who reads the whisper can
   finish it. The panel's code rules apply: single use, 5 minutes, bound to the account that asked, wrong codes counted
   per account and in all; at most 5 codes whispered in 10 minutes and one per gamertag at a time, so a stranger
   cannot flood the game. The code is never shown on Discord or in public: a whisper that is not a said line (no
   listener sees it), never resent to the chat, never logged; `!link` typed in a channel only points to the private
   ways.
4. **Discord roles in step** (`discordSync`, off): the bot makes two roles with no permissions, gives each known person
   the one of their bot role and takes it away when that changes, and with `discordNicknames` sets the nickname of a
   linked person to the gamertag. It touches only the roles it made (their ids kept in `discord-roles.json`) and the
   nicknames it set; a role of the same name it did not make is left alone, and the server owner's nickname is never
   changed. `!discord sync` runs it once and says in plain words what the owner must change in Discord (the
   permission, the role order), with an invite link carrying the two permissions.

## Consequences

- An owner adds a friend with one line; a player links themselves without the owner.
- Anyone in a server with the bot can make the bot whisper a code to a player in the game (rate-limited). The whisper
  names the asker and tells the player to ignore it if it is not them.
- Looking names up needs the Server Members intent; without it the reply says to give an id or an @mention.
- The sync needs Manage Roles and the bot's role above the roles it gives; until the owner does that it only reports.
- The panel's Access lists the Discord people with Remove and Add, through the preview; its budgets grew (page
  190 351 -> 193 517 bytes, modules 270 542 -> 273 290 on the worst-case fixture).

## Measured: Discord people and links

On a test server with two players connected and a local fake Discord (`test/e2e/discord-link.test.ts`, n = 2): `/link`
for a player not in the game answered in 2 to 5 ms with no code; `/link <gamertag>` answered in 4 ms and the whisper with
the code reached that player 61 to 124 ms after it; no text, title, toast or command output the other player got, no call to
Discord and nothing the bot printed held the code; the wrong code linked nothing; the right one linked in 1 to 3 ms, the
player was told by whisper, and a direct message from the account ran `!pos` as that player, a member. The role sync,
the name look-up and the panel's Discord list are unit-tested only (no Discord server).
