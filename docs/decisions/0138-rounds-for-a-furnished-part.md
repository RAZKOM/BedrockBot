# 0138: Fetch rounds for a furnished part, and a bot that gets back into the build (Track B13)

Date: 2026-11-27. Status: accepted. No new setting. Details: [../build.md](../build.md) "Rounds for a furnished part
(Track B13)" and "Back into the build"; the rounds before are [0134](0134-fetch-rounds-that-fit.md) and
[0135](0135-never-stranded.md), the cut-off rules [0136](0136-upper-floor-with-a-real-kit.md), the take from the home
chests [0040](0040-bring.md)'s withdrawal.

## Context

A house of 9 388 blocks built to its end on a test server with everything in the carried boxes (0136). On a real world
the same house had stopped a few times, and by its upper floor the decoration kinds lay loose in the home chests beside
the site. There the furnished part went at about 500 blocks an hour:

- a fetch round every 30 to 70 blocks, each for one kind the build ran out of, 10 to 15 commands and 2 to 3 minutes;
- its steps alternated `!bring <kind> 1..3 home` and `stow into my boxes: <that kind>`: the kit left 4 or 5 slots free,
  3 are kept free, so each take was one kind;
- two rounds reached the limit of 40 commands and stopped the build;
- a round short 16 logs of about 200 cut trees before it crafted the planks in reach;
- after each round the bot stood on the ground outside the house and the next two walks found no way to a stand
  before the section was planned again; once the plan was refused (nothing placed since the last) and 116 cells were
  skipped;
- after a flee that ran 200 blocks the section skipped its cells from there and the job ended `done` with 1 101 cells
  skipped, could not be resumed, and a new build over it was refused for the whole file's bill.

With the same state on the test server (the kinds of at most 64 blocks and the logs loose in 8 home chests, the kit
with its dead weight) the build stopped at its second section: `fetch round 2: 40 commands in 102 s and still short`,
26 takes of one kind each and 8 stows among them.

## Decision

1. **One transit slot a round.** `roundNeed` counts a slot for each stack a kind adds and one slot for the round, not
   one more for each kind; what is had of a kind tops up its stack.
2. **One take for many kinds.** The home logistics get `takeLoose`: the loose stacks of several kinds, one visit a
   chest. A fetch step `home` names every kind of the bill that fits (craft inputs first, alone); it leaves 1 slot
   free. Kinds inside a shulker box in a chest stay a `!bring` each.
3. **One stow for all of it.** The stow runs when the next take does not fit and carries every loose kind of the bill;
   the last takes of a round stay loose.
4. **Dead weight parked first, once.** A round that goes home parks what neither its bill nor the build uses, the
   build's own empty boxes and the spare empty boxes (the stacks the build still has to place and 27 slots more stay
   as room). No park step for what is picked up later in the round.
5. **A round at its limit goes on** when the kind the build ran out of is in hand.
6. **`!get` last in a round**, and not while the build has what it asked for; a craft short of its inputs makes the
   part the stock gives.
7. **Back from a trip:** the reach proof for the stands ahead first, a plan at once when it says no; else the first
   walk that finds no way asks for the plan (two while building). A walk back that ended elsewhere is no walk back.
8. **Planned again once a feet cell**, at most 3 cells with nothing placed between; the runner asks once more before
   every cell waits.
   When no walk gets back to the cell the bot left, it climbs back there with scaffold blocks before anything is
   planned from outside (a plan made outside closed walls reaches nothing inside: the house's last 3 blocks ended
   skipped).
   A plan made from the cell the bot stands in is not made again from it, and with no plan to be had the runner
   **climbs**: one walk to the stands it needs (and those of the 12 steps ahead) that may pillar up with scaffold
   blocks, once a cell; what it leaves is scaffold out, dug at the end. (Back in a ground-floor room after every trip
   with the roof left, a build placed nothing in 20 minutes over 6 rounds: every cell `waits: cut off`.)
9. **Taken away from the build** (more than 16 blocks from its box): back first. Nothing is planned or run from more
   than 48 blocks: the job stops, resumable, its cells not skipped.
10. **A build `done` with cells left is resumed** by `!build resume`.
11. **The bill leaves out what stands in its cell already**, marked or not.
12. **A scaffold block still out at the end is dug** for any build.
13. **Every box step ends.** A round's stow opened its box and then did nothing for 29 minutes; the pickup after
    `!build stop` hung too, until a restart. A cause found in the code (not confirmed from that world's log): the
    waits of a container step are counted in ticks of the input loop,
    whose clock (the connection's) starts at 1 again with every spawn: a wait begun before a reconnect was due at a
    tick of the old clock and never ended, and the step held the home logistics' lock. Now a wait keeps the ticks it
    had left when the clock starts again; the open, each take or deposit and the close at a placed box are bounded by
    the clock as well (20 s, 120 s, 10 s), a step that ran out counting as failed with the box broken and picked up;
    and a job of the home logistics waits for the one before it at most 10 minutes.

## Measured

The house e2e in that state, with the stop, the resume, the bot restart and the bot put into a ground-floor room at
93 %: `done`, 0 skipped, blocksdiff 0 of 42 228, 6 902 s from the command (4 899 blocks an hour), 6 rounds of 47
commands; the upper floor 2 425 s (4 777 blocks an hour) with one round of 16 commands in 58 s. Back from that round
no walk got to the cell the bot had left: it climbed to a planned stand in 13 s and went on with its plan. Details:
[../build.md](../build.md) "Measured (Track B13)".

## Alternatives

- **A `!bring` that takes a list.** The owner's command stays one item; the fetch needs counts a kind, no delivery walk
  and no room made, which is another job (`takeLoose`), run as a process of its own like a park.
- **Keeping 3 slots free for every take.** Needed only for a box taken out of a chest; for loose stacks it made a kit
  with 4 free slots bring one kind a take.
- **Parking every empty box.** They are the stow's room: a round sized to the boxes' room would find it gone.
- **Stopping the job when a sweep plans nothing.** The cause was the distance, and it is checked before a plan; a
  build that ends with cells left can be resumed instead.
- **Flying in, or the building's own stairs.** A flight lands on open ground, and a roof under construction is not
  a landing; the stairs are the goto's to find, and where it finds none a column of scaffold blocks is the way that
  needs nothing of the building.
- **A plan again at every cut-off.** A plan made from the same cell that did not help is not made twice; 3 cells
  bound the tries when nothing is placed.

## Consequences

- A round's log line counts its takes (`(3 taking 116 from home)`); `!build status` says `take from home: ...` as the
  step.
- A build over 48 blocks away that the bot cannot walk to stops with its reason, where it planned from afar before.
- `!build resume` after `done` goes on while cells are left; a cell another block stands in keeps the build
  resumable.
- A scaffold block the progress has out is dug at the end of every build, not only a map art's.
- A home job longer than 10 minutes no longer keeps the next one waiting: two could then work at once (none is that
  long: an unload of a full inventory takes a few minutes).

## Still missing

- A round still walks to the chests and back; with the home at the site the bot comes back on the ground and the
  section is planned again (a few seconds, one scaffold step) after every round.
- The climb pillars straight up (the navigator has no bridge move): a stand reached only across a gap, or under a
  ceiling with no opening, still waits. Each climb leaves its column (up to the roof's height in scaffold blocks)
  until the end.
- Kinds inside shulker boxes in the home chests come a kind a command.
