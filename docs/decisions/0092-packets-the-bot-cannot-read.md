# 0092: Packets the bot cannot read (Track P1)

Date: 2026-11-16. Status: accepted. On by default, no setting. Details and numbers:
[../versions.md](../versions.md) "Packets the bot cannot read".

## Context

bedrock-protocol catches a parse error in `Client.readPacket`, emits `error` and drops the packet. Its
`dumpFailedBuffer` runs only when nothing listens to `error`, and the bot always listens. So a packet the pinned
protocol data cannot read leaves behind one log line without the packet's name, and nothing else. On a Realm such an
error came 0 to 160 ms after three box swaps of the room chore, and each swap then timed out as "refused". The kit
rolled back a swap the server had done, and the room chore's next steps worked on a wrong model. The connection also
took the read error as its end reason, and named it as the cause of a close that came minutes later for another reason.

None of the test servers reproduced it: BDS 1.26.60.6 and 1.26.63.1, RakNet and NetherNet, the Realm's boxes rebuilt
with their NBT, both boxes named, the Realm's slots. That made 34 swaps, all read and answered.

## Decision

1. **Keep the bytes.** The Connection wraps the client's `readPacket` and its batch entry points (`handle` for
   NetherNet, `onDecryptedPacket` for RakNet). For a failed parse it writes one JSON file under
   `<logDir>/read-errors/`. The file holds the id, name, length, error, bytes, the batch's framing and the batch, the
   protocol version and start_game's `game_version`. Files are capped at 20 and 4 MiB, counting files earlier runs
   left. The login packet is never written. One WARN line names the packet and the file.
2. **A read error is not an end reason.** It does not set the session's last reason. A transport error still does.
3. **Resync the inventory after a lost inventory packet.** The model is marked unsure, and the server is asked for the
   whole inventory with an `inventory_mismatch` transaction, which BDS answers within a tick. Stack requests wait for
   the model to be sure (up to 3 s). A request left without its response after a loss ends `lost` once the server's
   inventory is back. The kit's exchange then judges by that inventory, and other callers roll back and the inventory
   is asked for again. With no answer, the bot asks 3 times, 3 s apart, and then uses the model as it is.
4. **No version bump, no protocol patch yet.** The protocol data of this packet is the same in the next minecraft-data
   and bedrock-protocol releases. The fix of the parse waits for a captured Realm packet.

## Consequences

- The next unreadable packet on the Realm leaves a file that can be decoded by hand against `protocol.json`.
- A lost swap response costs one round trip (64 to 92 ms on BDS) instead of a 2 s timeout and a wrong model.
- The mismatch request makes the server send the inventory, armour, offhand and ui windows again: a few hundred bytes,
  only after a loss.
- Unsure lasts at most 9 s. A server that ignores the request costs that wait and then behaves as before.
- Rejected: dropping the stack request's timeout to make the rollback faster. It does not help, because the rollback
  itself is wrong when the server did the swap.
- Rejected: a setting for the resync. Nothing is gained by turning it off. The e2e's before case switches it off in
  code (`InventoryResync.enabled`).

## Addendum (2026-11-16): the Realm packet decoded

The capture caught the packet on the first Realm swap after the deploy: item_stack_response, 79 bytes, answering the
swap of two named boxes. Its slot field `filtered_custom_name` is an optional string (a bool, then the string), not a
plain string as minecraft-data has it; a Realm sends `01` and the filtered name for a named item, BDS a single `00`,
which both readings take as nothing.

- The field becomes `["option", "string"]` in the minecraft-data patch, and `make-patch.mjs` applies it to every
  version it builds until upstream has it (a regenerated patch would otherwise lose it). It is data, not a
  bedrock-protocol patch: every packet that reads that type is fixed at once.
- The Realm answered `inventory_mismatch` (86 and 103 ms), so the resync works there as on BDS.
- The Realm sends `*` as start_game's `game_version`.

## Addendum (2026-12-04): blocks the model did not apply

A packet the bot does not listen to does the same harm as one it cannot read. On the Realm (2026-12-03) a mine with
a netherite pickaxe dug under gravel; the model kept the gravel where it had hung and air where it had landed. From
then on the prediction fell into a cell the server held full and the server put the body back every 6 ticks: 13 115
corrections in about 90 minutes, all `replayed 0`, and every walk from there failed until a restart loaded the
chunks again (no correction after it).

5. **Falling blocks are applied.** BDS sends a falling block's moves (measured with gravel) as `update_block_synced`
   (the cell it leaves becomes air, the cell it lands in the block, each with the falling entity's id), never as
   `update_block`. The world model did not read it. `BlockUpdates.handleUpdateBlockSynced` applies them as an
   `update_block`.
6. **The server's corrections repair the blocks round the body.** Whatever the cause (a packet like this one, a
   packet lost, a prediction of a break the server did not make), a run of corrections at one spot proves the model
   wrong there. `BlockRepair` (world/repair.ts): 4 corrections in a row within 1 block (1.5 up or down) and 2.5 s of
   each other, or a walk with no standable node where the body stands, ask the server again for the sections within 8
   blocks of the body (`subchunk_request` for columns already loaded; BDS answers it as for a new column), the answer
   replaces them, and one line says which blocks were not what the model had. At most one ask in 5 s; an answer that
   changed nothing keeps that spot quiet for 30 s. Corrections that move never ask: after a teleport over unloaded
   world the prediction held the body while the server let it fall (RC3, 4 corrections, each lower), the model was
   missing there, not wrong, and the replay followed as soon as the chunks came.
7. **No setting.** Turning either off gains nothing; the e2e's before cases switch them off in code
   (`BlockUpdates.applySynced`, `BlockRepair.enabled`).

The walks that ran into such a spot get bounds of their own: decision 0072, "Addendum: a walk the server holds in
place (2026-12-04)".

## Measured

- **The Realm (2026-11-16, three cases)**: the read error came 0 to 160 ms after the bot asked to swap two shulker
  boxes; 2 s later (the 40-tick timeout) the swap was "refused (timeout)". Rocket deposits in the same sessions worked.
  The captured packet was 79 bytes.
- **The test servers did not reproduce it**: BDS 1.26.60.6 over RakNet, 1.26.60.6 and 1.26.63.1 over NetherNet
  (WebRTC, as on a Realm), and the Realm's boxes rebuilt with a structure (a box named `bot_loot` of mixed loot with
  enchanted and damaged gear, a box of rockets of Flight 1 to 3 with explosions, two boxes both named, the third
  case's slots: main 17 and hotbar 3). Across 34 swaps every response was read and every swap answered. BDS answers a
  swap of two boxes in 39 to 51 bytes; the Realm's error needed at least 70 bytes left in the packet. The protocol data
  is the same in minecraft-data 3.117.0 (patched) and 3.119.0, and bedrock-protocol 3.61.0 changes nothing in this
  packet.
- **The resync** (e2e `read-errors`, an injected parse failure of the swap's response): without the rule the swap was
  "refused (timeout)" after 2.2 s and the model still disagreed with the server 6 s later; with it the swap was ok in
  473 ms (RakNet) and 303 ms (NetherNet), and the model matched the server 657 ms and 499 ms after the request. BDS
  answers the `inventory_mismatch` request within one tick (90 ms on RakNet, 64 ms on NetherNet).
- **Falling blocks** (e2e `world-falling`, BDS 1.26.60.6 with a netherite pickaxe and shovel, gravel over stone): every
  fall came as `update_block_synced` only (8 packets for a column of 4: 4 cells left, 4 landings; 4 `add_entity`
  falling blocks), none as `update_block`. The model against `truth:blocks` 60 ticks after each step, before -> after:
  a column whose stone a command removed 2 -> 0 cells wrong, a column dug from below 5 -> 0, the landed gravel dug
  again 3 -> 0, a face of 3 columns dug from beside 11 -> 0. A section asked again for a loaded column was answered
  at once and left 0 cells wrong (the `before` cases, 2 of 2).
- **The repair from corrections** (e2e `nav-falling`, the fall not applied, the repair on): a body teleported onto a
  gravel that fell into a hole under it got 5 corrections, one ask, the model right after it, and its goto arrived
  with 0 corrections (before: 15 corrections and the model still wrong after the goto); a walk into a gravel column
  that fell across its way got 5 corrections and arrived in 118 and 123 ticks (before: `timeout` after 639 and 643
  ticks, 94 plans, 101 corrections, 6 cells wrong); with the fall applied, 95 ticks and 0 corrections (2 runs each).
