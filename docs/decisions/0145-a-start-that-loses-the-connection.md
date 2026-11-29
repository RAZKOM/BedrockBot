# 0145: A start that loses the connection, a refused build kept, room for a full kit (Track B16)

Date: 2026-11-29. Status: accepted. It builds on [0131](0131-fetch-builds-that-run-by-themselves.md),
[0143](0143-the-kit-is-never-a-material.md) and [0144](0144-room-near-home.md). There is no new setting and no new
dependency. Details are in [../build.md](../build.md) "A start that loses the connection" and [../home.md](../home.md)
"What a build carries".

## Context

- A start straddled a network drop. The home scan went on across it: the visit in flight failed, the record it left
  was kept, and right after the rejoin the inventory was empty for a moment. The bill counted most of the house as
  `cannot get`.
- A fetch build refused after its plan stopped protecting its kinds. The idle unload then stored the bot's empty boxes
  (the build's stow room) and its banners, whose colour a chest's count loses.
- A box a chore was filling was left standing when a `!build` interrupted the chore. Only the build's job picked boxes
  up, after its bill.
- A probe from where a chore had left the bot found no path to a row of home chests 33 path blocks off. The row was
  marked unreachable and the next bill ignored its fresh records.
- With the Realm kit (36 slots, 27 used) a house ran at about 4 700 blocks an hour. The B15 take rule left one free
  slot, because the boxes had room for the round's boxed stacks. But the runner could not make room: it stows only
  loose build items, and a throwaway kind (355 dirt in 6 slots) never was one. The park kept 5 food kinds as kit. With 2
  to 5 free slots the runner took one stack's worth for a stretch of one slot: 1 to 3 blocks for each box set down.

## Decision

1. **A session and a ready wait.** The build host counts the connection's closes (`session`) and can wait for the bot
   to be back (`ready`). Back means spawned and alive, the inventory sent again after the close and still for 1 s, the
   chunks round the bot loaded, and `READY_SETTLE_MS` (5 s) since the spawn. A start that lost the connection before
   its bill, or while the chests were read again, waits up to `READY_MS` (60 s), 3 times. It then reads the chests again
   and counts from that read, or says that the connection was lost and counts nothing. A fetch step across a drop
   counts for nothing, and the bill is made again.
2. **A scan across a drop ends.** The home scan stops with `connection lost` when the session changes. It marks nothing
   unreachable and remembers nothing read after the close.
3. **A refused build is kept.** A fetch build refused after its plan stays the build for the home chores until another
   build command, `!build stop` or `REFUSED_KEEP_MS` (an hour).
4. **The unload keeps what a build carries.** While a build exists, the build's carried boxes (`build_box`) and its
   loose-only items (`build_loose`) are never stored, boxed or counted as spares or full boxes.
5. **A box left out is picked up before the bill.**
6. **A failed probe from off home is made again from home.** Its result is the container's.
7. **Room for a full kit.** A round's park also moves the kit's spare food kinds (`kitSpare`, `KIT_FOOD_KEEP` 50 hunger
   points of the best kind kept). A throwaway kind the build places is stowed past the reserve, by the round
   (`FetchNow.neverKeep`) and by the runner's evict (which keeps the reserve and what the stretch places).

## Consequences

- A start or a round that loses the connection takes up to a minute more, or ends with a line, instead of refusing
  what home holds.
- For an hour after a refusal, the chores leave the bot's empty boxes and banners alone even if the owner gives up.
  `!build stop` releases them at once.
- A start walks to a box left out before it counts.
- Tools, weapons and other items with durability stay the kit; only food beyond the best kind is parked.
- Dropped: a look-ahead for small takes (bring what the next 64 steps place). With 3 kinds in turn and room for 2 it
  doubled the box operations.
