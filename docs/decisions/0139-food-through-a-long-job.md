# 0139: Food through a long job, and a flee that ends at home (Track K8)

Date: 2026-11-27. Status: accepted. One new setting, `foodStock` (40 hunger points; 0: off), and one new PvE rule,
`healHome` (on). Details: [../food.md](../food.md) "When a hunt may start" and "A job's food stock",
[../survival.md](../survival.md) "Rotten flesh and the Hunger effect" and "Phantoms", [../pve.md](../pve.md) "After a
flee: home to heal" and "The elytra flee keeps near home". Builds on the food chore ([../food.md](../food.md)), the
flight on foot's way back ([0079](0079-never-die-to-mobs.md), Track M10) and the elytra flee ([0086](0086-landing-looks-at-mobs.md)).

## Context

During a long build the bot fell to health 1. Home was the build site and its chests held no food. The build held the
chores (its hold is a user process), so the food chore, which runs only with no user process, never ran while the bot
ate what it carried. When the build stopped the chore started at dusk and paused in the field at nightfall. With no
other food the bot ate rotten flesh (4 points; food 5 to 9 heals nothing: regeneration needs 18), and the night's mobs
and phantoms took it down. Each flee, on foot or by elytra, ran it to safe ground in another direction; between them a
chore took the body on. It ended about 200 blocks from home.

## Decision

1. **A job keeps a food stock** (`tasks/process/food-stock.ts`, `skills/food/stock.ts`). An auto process just over the
   user commands pauses a job that has run a minute while the food carried is under `foodStock`, and refills: the
   home chests (by the chest memory, best food first, to twice the stock), then raw food cooked at a furnace near the
   bot, then a hunt; raw food a hunt brings back is cooked at home when the hunt ended away from the furnace (else
   the raw beef was eaten raw at 3 points a piece). It is not tried again for 10 minutes when nothing can be had. A setting because the owner may
   want a job never paused (0 turns it off) or a larger stock for a long trip; 40 is a night's healing and a bar.
2. **Hunts only by day with time to come back, and near home**: a hunt starts only when a minute at the herd and the
   walk both ways end by 11000, and with a home only within 64 of it, walking only to herds within 128 of it. A chore
   hunt still under way at 11500 ends and the bot walks home (it used to pause where it stood).
3. **Rotten flesh stays a last resort, its Hunger counted**: the eating rules read the bar less what a Hunger effect
   on the bot will still take (measured 0.005 exhaustion a tick at level I), so a food bar the effect drains is not
   trusted.
4. **After a flee, home to heal** (`healHome`): while the health is under the flee's recovery mark, the body goes to
   the nearer of the shelter and home within 400 when the way is clear, and holds there to heal; jobs wait, the owner's
   commands disarm it. The flight on foot also eats under that mark with food under 18, and its far legs keep within
   64 of home (or of where the flight began, if farther); a tethered leg that finds no way runs untethered.
5. **The elytra flee's chain stays near home**: with a home, a flee lands nearer home than the body when a bearing
   away from the hostiles allows it, else within 160 of home, else on a shorter flight, else as near home as it can.
6. **Phantoms**: the night process counts the nights that ended without sleep and says, once a night from the second
   on, why the bot did not sleep. Placing a bed by itself is not built (it needs a cell off the build, a bed or its
   materials and the owner's leave; it would ship off).

## Consequences

- A long job now stops for a few minutes when the food runs low; with no food at home, no furnace and the window shut
  it goes on and says why once every 10 minutes.
- A bot far from home (more than 64) does not hunt by itself; the owner's `!food` still does.
- After a flee at low health a job waits until the bot is healed at home or 3 minutes have passed there.
- A build's fetch round still carries no food (the build module is another track's); the stock covers it from outside.
- The bot still never sleeps with no bed where the night rule looks: phantoms after three nights remain until a bed is
  set near home or at the `bed` waypoint.
