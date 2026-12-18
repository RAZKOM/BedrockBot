# 0175: The bot's ender chest: its own storage, known, crafted when asked, never broken without Silk Touch

Date: 2026-12-18. Status: accepted. Track EC1 ([../home.md](../home.md) "The ender chest", [../dev/home.md](../dev/home.md)
"The ender chest"). Two settings: `stashEnder` (on) and `netherEnderSpares` (off). No new dependency. It closes the
"no ender chest step" of decisions 0025 and 0028.

## Context

An ender chest's 27 slots belong to each player alone, and every ender chest in the world opens onto the same slots for
the same player. For the bot that is storage no one else can reach, and storage that goes wherever it goes: a stash
place far from home that needs no walk home, and a place for what it wants kept safe. The bot did not open ender chests
at all (the chest skill answered `not_a_container:ender_chest`), knew nothing of what one held, and an eye of ender was
any recipe's ingredient. A plain pickaxe breaks an ender chest into 8 obsidian, so a careless dig destroys it.

## Decisions

1. **What it holds is remembered from any open.** Whenever the bot opens an ender chest, by any job, its 27 slots are
   read on the open, on every change while it is open, and on the close, into `EnderMemory`
   (`bot/src/world/cache/ender.ts`): a sidecar `ender.json` of the world cache's directory, one for every dimension
   (the slots are the same in all of them). It also keeps the placed ender chests it knows by place and dimension, each
   marked `bot` (it set that one down) or `seen` (anyone's). `!stock`, `!bring`'s replies and the panel's storage index
   count the slots and say them apart; `!stock ender` lists them. A home chest scan, `!unload`, the junk sweep and the
   tidy step never treat an ender chest as a home container.
2. **Crafted only when asked, and the eye kept for it.** `!get ender_chest [n]` crafts from 8 obsidian and an eye of
   ender each, out of the inventory, the carried boxes and the chests at home; short of either it says what is missing
   and does nothing (it never mines obsidian or makes an eye for this). An eye of ender is an ingredient of no other
   craft (`INGREDIENT_ONLY_FOR`, the crafter's keep rule), and nothing crafts an ender chest by itself.
3. **Which ender chest.** At home, one standing in the home area; else one within 16 blocks of the bot; else the
   carried one, set down on a free cell beside the bot and picked up again after the use; with none carried, a
   remembered one within 64 blocks is walked to. `!put <item> [n] in ender` and `!bring <item> [n] from ender` go
   through it. A plain `!bring` still takes only from the chests and names the ender chest when the chests are short
   (taking from it unasked would empty the bot's one safe place).
4. **Never broken without Silk Touch, and never anyone else's.** The Digger refuses every dig of an ender chest
   (`ender_chest_kept`) but the ender skill's own pick-up, and that one only with a Silk Touch pickaxe in hand
   (`no_silk_touch`). The pick-up digs only an ender chest the memory marks `bot`. With no Silk Touch pickaxe carried,
   the carried one set down stays standing and remembered, and the next use of it with one carried picks it up. The
   walks already never dig an ender chest (it is a protected block of the planner). Each player's ender slots are
   their own, so the bot cannot take what the owner put into an ender chest even from one the owner placed.
5. **The stash step's ender step** (`stashEnder`, on) comes after the chest and before junk drops, a shulker box or a
   walk home. It needs an ender chest standing within 6 blocks, or the carried one and a Silk Touch pickaxe (the
   stash never leaves the bot's ender chest behind), and room in it as last read. It takes the job's produce and other
   items of value only (`packClass` 0 and 1), never filler or junk.
6. **The Nether trip's spares** (`netherEnderSpares`, off): when on, the stow step puts the spare elytras into the ender
   chest before it parks the rest at home; they stay there, owed to nothing. A Mending elytra and the elytra the flight
   kit flies with never go into the ender chest (`enderRefusal`), so the real Mending elytra still stays home and never
   goes into it until the owner says otherwise.

## Consequences

- A full inventory far from home with an ender chest and a Silk Touch pickaxe keeps the job's finds without a trip.
- The ender chest's window takes the chest's slot type (`container`); see [../dev/home.md](../dev/home.md) "Slot types".
- Open: the bot does not empty its ender chest into the home chests by itself, and `!bring` does not take from it
  unasked; the panel's Bring picker offers only what the chests hold.

## Addendum: where a bring out of it ends, and what stays out of it (Track RF35)

- A bring out of the ender chest goes to a player who is online and named (or the asker), or home when `home` is said.
  For an asker who is not online, or the console, it keeps the items where the bot stands; it never starts a walk home
  for nobody (Realm check 35: such a bring started a walk of 20 101 blocks home). A plain `!bring` with nobody to bring
  to takes the items home only when home is within 64 blocks, else it is refused.
- What the bot uses itself never goes into the ender chest by the stash step: all gunpowder and paper (like the rockets
  they make), the arrows while `mobBow` is on, the unload's reserves and the items its skills take loose (the fall
  guard's water bucket, torches, bone meal). Realm check 35 put the 22 gunpowder of the rocket reserve in.

## Addendum: the ender vault (Track EV1)

Decision 0176 keeps the ender chest's slots as shulker boxes by theme (emergency kit, rockets, spare elytras, bulk),
read into a ledger on every open. The stash step's loose ender step (decision 5) runs after the vault's box swap, and
only when no carried box takes the job's items. `!get silk_touch_pickaxe` makes the Silk Touch pickaxe decision 4 asks
for, from a book at home on an anvil.
