# Enchanting and brewing: `!enchant`, `!brew`

The bot uses an enchanting table and a brewing stand that are already in the world. It walks to one, puts in what is
needed, picks what you asked for and takes everything back out. It never collects experience for the table: the levels
are the ones it has. It sets down a table of its own only for a Silk Touch pickaxe, by home, when no table stands there
([home.md](home.md) "The Silk Touch pickaxe"); `!enchant ... at enchanting` uses that one.

Both are a member's commands, like the other work ([commands.md](commands.md) "Who may do what"). How it works inside:
[dev/enchanting-brewing.md](dev/enchanting-brewing.md); the decision: [0163](decisions/0163-enchanting-and-brewing.md).

## Enchanting

| Command | What it does |
|---|---|
| `!enchant <item>` | Enchants the item with the best offer the bot can pay (the same as `best`). |
| `!enchant <item> best` | The offer that needs the highest level it has, with its levels and lapis. |
| `!enchant <item> cheap` | The cheapest offer: 1 level and 1 lapis. |
| `!enchant <item> <enchantment>` | The offer that has that enchantment (`silk_touch`, `fortune`, `protection`, `mending` ...), at its highest level. |
| `!enchant slot <0..35> ...` | That exact inventory slot (as `!inv` numbers them). |
| `!enchant ... at <waypoint>` | The table within 8 blocks of the waypoint, instead of the nearest one. |
| `!enchant status` | The nearest table and its power, the bot's level, the lapis it carries. |

The item is a tool, a weapon, a piece of armour or a book. The bot looks for it in its inventory, then in the shulker
boxes it carries and the chests at home it knows, and does the same for lapis lazuli (it takes 3 when it can, since
the best offer takes 3). The table is the nearest one within 48 blocks that the bot can see, or the one by a waypoint.

What you see:

```
!enchant diamond_pickaxe best
enchant: diamond_pickaxe got Efficiency III for 3 levels and 3 lapis (the best of 3 offers: 3, 7, 30; table power 15; level 30 -> 27)
!enchant diamond_pickaxe cheap
enchant: diamond_pickaxe got Unbreaking I for 1 level and 1 lapis (the cheapest of 3 offers: 9, 19, 30; table power 15; level 30 -> 29)
```

The three numbers are the levels the table's three offers need. Taking the first costs 1 level and 1 lapis, the
second 2 and 2, the third 3 and 3, whatever level it needs. The item gets every enchantment the offer lists, which can
be more than the one the table's tooltip shows.

**Table power** is the bookshelves that count, up to 15. A bookshelf counts when it stands two blocks out from the
table, level with it or one block higher, with air between it and the table (a torch or a carpet in between hides
it). With 15 the third offer needs level 30. Below 15 the line says so and how to raise it.

### When it says no

| Line | What to do |
|---|---|
| `my diamond pickaxe has Mending, and I never put an enchanted item on the table (the owner can name it exactly: slot <n>)` | The bot never puts an enchanted item on the table by name. The owner can name it by slot: `!enchant slot 3`. An enchanted item gets no offers anyway. |
| `... only the owner may name an enchanted item for that` | A member named an enchanted item by its slot: ask the owner. |
| `I have no levels, and the table needs some ...` | Give the bot levels (it does not collect experience for the table). |
| `the cheapest offer needs level 7 and 1 lapis, and I have level 5 and 3 lapis` | Not enough levels or lapis for any offer. |
| `none of the offers has Silk Touch (7: Efficiency I; 16: ...)` | The table did not offer it this time. The offers change after each enchant, so enchanting a book with `cheap` first gives new offers. |
| `no lapis lazuli in my inventory, my boxes or the chests at home I know: bring some` | Give it lapis or put some in a chest at home. |
| `no enchanting table within 48 blocks that I can see ...` | Stand nearer one, or set a waypoint by it and add `at <waypoint>`. |
| `the table offers nothing for the ...` | The table does not take that item; `: it is already enchanted (...)` after it says the item has enchantments, and a table never adds to them (an anvil and a book do). |

When the table refuses, the bot takes the item and the lapis back out before it closes the table, because the game
keeps nothing in a table: what is left there when the screen closes is lost.

## Brewing

```
!brew <potion> [long|strong] [splash] [n] [at <waypoint>]
```

`n` is 3 when not given, at most 12. The potions:

| Potion | Ingredient | Long (redstone) | Strong (glowstone dust) |
|---|---|---|---|
| healing | glistering melon slice | - | yes |
| regeneration | ghast tear | yes | yes |
| fire_resistance | magma cream | yes | - |
| night_vision | golden carrot | yes | - |
| swiftness | sugar | yes | yes |
| strength | blaze powder | yes | yes |
| slow_falling | phantom membrane | yes | - |
| water_breathing | pufferfish | yes | - |

`splash` adds gunpowder. Every potion starts as water bottles, with nether wart to make them awkward, then the
ingredient, then redstone or glowstone dust, then gunpowder. Examples: `!brew healing 3`, `!brew long swiftness 6`,
`!brew strong healing splash`.

What the bot does:

1. It works out what it needs: one of each ingredient for every 3 bottles (the stand holds 3), and glass bottles for
   the water bottles it does not carry. Awkward potions it carries skip the nether wart.
2. If anything is short it says so in one line and does nothing else:
   `brew: missing 1 sugar for 3 swiftness potions (I looked in my inventory, my boxes and the chests at home I know)`.
3. It takes what it needs out of its boxes or the chests at home, fills the glass bottles at the nearest water it
   can see (within 48 blocks), and walks to the stand. Water bottles do not stack: each needs a free slot, and
   without enough it says so before it fills any (`no room: water bottles do not stack, ...`): drop something or
   unload at home, then brew again.
4. It stays at the stand while each step brews (20 seconds each), then takes the bottles out.

```
!brew healing 3
brew: 3 healing potions in 42 s (2 brews of 20 s at the brewing stand at 0 64 3; fuel left for 18)
```

Fuel is blaze powder: one gives the stand 20 brews, and the stand keeps what is left for next time. The bot puts one
in only when the stand needs it, so a stand with fuel left needs no blaze powder.

### When it says no

| Line | What to do |
|---|---|
| `brew: missing ...` | Bring what it names, or put it in a chest at home. `(or water bottles)` after glass bottles: water bottles count too. |
| `the brewing stand at ... holds 4 sticks already: take them out first` | The bot only uses an empty stand. |
| `no brewing stand within 48 blocks that I can see ...` | Stand nearer one, or add `at <waypoint>`. |
| `filled 1 of 3 water bottles: no water within 48 blocks that I can see ...` | Bring water bottles, or bring the bot near water. |
| `the brewing stand does not brew ... into these bottles` | The bottles are not what the step needs (a potion of another kind). |

`!stop` ends a brew; the bot takes the bottles back out of the stand first.
