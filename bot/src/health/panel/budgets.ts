// The panel's byte budgets (docs/panel.md "Budgets", decision 0061): one per piece instead of one cap
// on the whole page, so a new card raises the piece it lives in, not a global number. Enforced in
// three places: the unit tests (worst-case fixture; panel-budgets.test.ts), the e2e on bds-core
// (panel-stream.test.ts measures the real thing), and at run time (assets.ts refuses a module over
// its budget at startup; stream.ts logs once when a snapshot or delta goes over). Measured values
// (worst-case fixture, `PANEL_MEASURE=1 npx vitest run --project unit test/unit/health/panel-budgets.test.ts`)
// are in docs/panel.md "Measured"; raise a number only with the reason written there.
export const PANEL_BUDGETS = {
  /**
   * GET / : the server-rendered structure, the CSS, the glyphs and the embedded lite state (worst case 108 KB
   * before decision 0065). Decision 0065 raised it from 120 000: the storage view's markup, the Bring picker
   * and their CSS add about 5 KB; 121.6 KB in all (docs/panel.md "Budgets"). Raised from 128 000: the
   * settings rows added since (each a few hundred bytes, in the markup and in the embedded state) had taken the worst
   * case to within one row of it, and the `flyLearnedEntry` row took it to 128 663. Raised from 130 000:
   * the mob group's four rows (mobReflex, fleeFly, sealIn, mobDodge) add 2.4 KB; 131 066 in all. Raised
   * from 134 000: the rows since had taken it to 133 866, and the `flyLandOver` row (777 bytes) took it to 134 643.
   * Raised from 136 000: the rows since had taken it to 135 390, and the `flyLandMobs` row with the longer
   * `fleeFly` description (866 bytes) took it to 136 256. Raised from 137 000: the rows since had taken it
   * to 136 990, and the `flyCaveWindows` row (709 bytes) took it to 137 699. Raised from 138 500: the
   * `milkKeep`, `autoMilk` and `milkCraft` rows and the milk vitals row (1 829 bytes) took it to 139 528. Raised
   * from 140 000: the `fireworksKeep` and `autoRockets` rows and the rockets vitals row (1 467 bytes) took it to 140 995.
   * Raised from 141 500: the `milkRange` row (710 bytes) took it to 141 705.
   * The `nightShell` row (617 bytes) took it to 142 263. Raised from 142 500: the `cookFurnace` row
   * (633 bytes) took it to 142 896. Raised from 143 500: the `smeltShell` row (615 bytes) took it to 143 511.
   * Raised from 144 000: the `deathReturn` row (596 bytes) took it to 144 107.
   * Raised from 145 000: the rows since had taken it to 144 727, and the `elytraSpare` and `autoElytra` rows and
   * the elytra vitals row (1 351 bytes) took it to 146 078.
   * The `jobDusk` and `shellBlocks` rows (1 263 bytes) took it to 147 341: raised from 146 500.
   * The `mendOnTheWay` row (630 bytes) took it to 147 971: raised from 147 500.
   * The `jobMorning` row with its description took it to 148 685, over the 148 500 it had: raised to 149 000.
   * the Jobs view's markup and CSS, its header and map buttons and the Queue buttons of the map's sheet, storage
   * and Bring (3 171 bytes) took it from 148 037 to 151 208 on its base: with the `jobMorning` row 151 922 on the merged tree: raised
   * to 152 500.
   * The `mendPost` and `autoMend` rows took it to 149 260 on its base (from 148 500) and to 153 211 on the merged
   * tree (after the `jobMorning` row and the Jobs view): raised to 154 000.
   * the Away view's markup and banner (1 842 bytes), its CSS (1 583), the Away buttons of the header, the map,
   * storage and jobs (699) and the `notify`, `askOwner` and `askWaitS` rows (1 678, and their values in the embedded state)
   * took it from 153 211 to 159 144: raised to 160 000.
   * The `morningWay` row (to 159 771) and the `notifyDiscord` row took it to 160 487: raised to 161 000.
   * The `discordBot`, `discordUsers`, `discordChannels` and `discordNotes` rows (2 453 bytes) took it from 160 487 to
   * 162 940: raised to 163 500.
   * The `workGuard` and `creeperRise` rows (1 273 bytes) took it from 162 940 to 164 213: raised to 165 000.
   * The `discordText` row and the Away view's Discord section with its CSS (807 bytes) took it from 164 302 to
   * 165 109: raised to 166 000.
   * The `workArchers` row (692 bytes on its base) took it to 165 806 on the merged tree: raised to 167 000.
   * The `buildColumnMax`, `buildBurst` and `buildResume` rows (1 923 bytes) took it from 166 472 to 168 395: raised
   * to 169 000.
   * The `foodStock` row took it to 169 768 on its base: raised to 170 000.
   * The `farmRoute` row took it to 170 471 on its base: raised to 171 000.
   * The message levels' `replyTo` and seven `verbose*` rows (decision 0151) took it to 175 334: raised to
   * 176 000.
   * Decision 0152's `stallMinutes` and `brake` rows took it to 176 853: raised to 177 500.
   * Decision 0153's `retryMax` and `resumeTyped` rows took it to 178 124: raised to 179 000.
   * Decision 0156's layout (the Now strip, the alert slot, the preview card, the dock with Activity, Items,
   * Settings and Advanced, the phone's tab bar and its icons, the Access section; the CSS 19 639 -> 23 006) took it
   * from 178 305 to 188 493 on the same fixture: raised to 190 000.
   * Decision 0155's `members` and `panelTokenLogin` rows, the longer `discordUsers` description and Access's role
   * choice and Confirm took it from 188 493 to 190 351 on the same fixture: raised to 191 000.
   * Decision 0158's `discordSync`, `discordOwnerRole`, `discordMemberRole` and `discordNicknames` rows and Access's
   * Discord list with its Add took it from 190 351 to 193 517 on the same fixture: raised to 194 500.
   * Decision 0165 addendum's `recover` and `recoverTeleport` rows took it to 195 756 on the same fixture: raised to
   * 196 500. The vitals' words (`self.healthWord`, `self.foodWord`) and the danger alert (`danger`) in the embedded
   * state add 52 bytes, within it. Decision 0169's `buildWalkways` row took it to 197 094: raised to 197 500.
   * Decision 0070's `detourFallHp` row (Track F23) took it to 197 761: raised to 198 000.
   * Decision 0110's `fightOrbs` row (Track K12) took it to 198 409: raised to 199 000.
   * Decision 0110's `mendTrips` row and the longer `autoMend` description (Track XP1) took it to 199 161: raised to 200 000.
   * Decision 0170 addendum's Designs screen (its section, its dock button, its styles and the phone's one column for it)
   * took it to 203 449: raised to 204 000. Decision 0170 addendum 2's bridge form and decision 0061 addendum 2's
   * textures switch on the Designs screen took it to 204 443: raised to 205 000. Decision 0157 addendum's
   * `buildInstantRate` row (Track B33) took it to 205 170: raised to 205 500.
   * Track DG6's materials table on the Designs screen (its box, the "Use stored kinds" button, the table's and the
   * swap's styles and the phone's folded columns), with that row, took it to 206 319: raised to 206 500. Decision 0171's
   * `buildRise` row (Track B35), with both, took it to 206 995: raised to 207 500. Track DG7's call card (its title,
   * words, facts and Cancel), the Turn row and the change box's state line on the Designs screen took it to 207 970:
   * raised to 208 500. Track PH1's Designs tab on the phone's tab bar (its button and icon, a sixth column), the page's
   * version on the body (`data-ui`) and the role the head script leaves to the server took it, with DG7's, to
   * 208 272: raised to 209 000. Track CB1's `buildInstantInFlight` row took it to 209 049: raised to 209 500.
   * Track DR1's `ironDoors` row took it to 209 728: raised to 210 000. Track NQ1's `mendNether` row took it to 210 402:
   * raised to 210 500.
   * Track BW1's `mobBow` row took it to 211 085: raised to 211 500.
   * Track EL1's `repairSpares` row and the longer `autoRepair` description took it to 211 881: raised to 212 000.
   * Track FD1's `foodFish` row took it to 212 460: raised to 213 000.
   * Track FD2's `autoEggs` row took it to 213 113: raised to 213 500.
   * Track NP1's `obsidianFromLava` row took it to 213 754: raised to 214 000.
   * Track EC1's `stashEnder` and `netherEnderSpares` rows took it to 215 271: raised to 215 500.
   * Track EV1's `autoVault`, `vaultKit` and `vaultMendingElytra` rows and the Storage view's vault card took it to
   * 217 586: raised to 218 000.
   * Track SM2's `smeltCookers` and `smelterKeep` rows and the longer `!smelt` help took it to 218 883: raised to 219 500.
   * Track ST1's `silkByTable` and `silkRollLevels` rows took it to 220 259: raised to 221 000.
   */
  html: 221_000,
  /** One browser module after type stripping (client/*.ts, shared.ts; the largest, paint.ts and mapview.ts, about 15.5 KB). */
  module: 20_000,
  /**
   * All browser modules together, raw (94 KB before decision 0062; 32 KB gzip, fetched once, then
   * cached as immutable). Decision 0062 raised it from 120 000: the map screen (paint, tiles, view,
   * sheet, actions) replaces the 14.5 KB map card with about 80 KB; 160 KB in all. Decision 0065 raised it
   * from 170 000: the storage view, the Bring picker, their action table and the view switch (storage.ts,
   * bring.ts, storedefs.ts, views.ts) add about 19.6 KB raw (7.1 KB gzip); 184 KB in all (docs/panel.md "Budgets").
   * Raised from 200 000: client/away.ts (13 959 raw, 4 609 gzip) and the notifications in boot.ts and dom.ts
   * took it from 195 255 to 214 277 (70 598 gzip): raised to 216 000.
   * the Away view's Discord lines (client/away.ts 13 948 -> 16 272 raw) and their type and timer in shared.ts
   * (7 420 -> 7 930) took it from 214 611 to 217 445 (70 759 -> 71 430 gzip): raised to 218 500.
   * the map's overview (client/overview.ts, client/squares.ts) and the kept tiles took it to 236 169 (77 878 gzip):
   * raised to 240 000.
   * Decision 0156: the strip and alert slot (client/shell.ts 9 610), the preview (preview.ts 7 062), the devices
   * (access.ts 4 089), the notifications split out of away.ts (notify.ts 6 173) and Activity's results took it from
   * 236 171 (31 modules) to 265 016 (35 modules, 89 011 gzip): raised to 270 000.
   * Decision 0155: Access's two-step approve (access.ts 6 250), the role rules as the dispatch has them and the line
   * about the running work (preview.ts 8 973), who is signed in (shell.ts 10 486) and the sign-in on a 401 (main.ts)
   * took it from 265 016 to 270 542 (90 794 gzip): raised to 272 000.
   * Decision 0158: Access's Discord list with Remove and Add (access.ts 6 250 -> 8 801) took it from 270 542 to
   * 273 290 (91 522 gzip): raised to 274 000.
   * Decision 0157: the bot's own preview of an operator command, fetched before Run now (preview.ts 9 026 -> 10 490),
   * took it from 273 290 to 274 754 (92 046 gzip): raised to 276 000.
   * Decision 0161: the live markers (client/positions.ts 16 229: the glide, faces, names, follow), their wiring in
   * mapview.ts (18 438 -> 18 867), the transport's leaving of a topic and the frame clock (dom.ts, boot.ts, main.ts,
   * transport.ts, overlays.ts, shared.ts, the overlays' source in mapdefs.ts; 1 710 together) took it from 274 754 to
   * 293 122 (36 modules, 97 799 gzip): raised to 295 000. The per-person bot chat and the owner's settings (decision
   * 0155 "Addendum: whose replies") and the vitals' words and the danger alert in the Now strip together took it to
   * 295 714: raised to 296 500. The alert slot's long job that ended short and job that gets nowhere
   * (tasks/job-alerts.ts; client/shell.ts 12 370) took it to 296 690: raised to 297 500. Decision 0170: who may ask
   * for a design (preview.ts, the rule of `!design` and the member's line) took it to 297 637: raised to 298 000.
   * Decision 0170 addendum's Designs screen: client/designs.ts (13 613), scene.ts (6 508), viewer.ts (9 967; three.js
   * itself is the `three` row, never a module) and their hooks in boot.ts, dom.ts, main.ts, preview.ts and shared.ts
   * took it to 329 904 (39 modules, 109 972 gzip): raised to 330 500. Decision 0061 addendum 2's textures (the atlas
   * load and the switch in client/designs.ts, 16 081; the faces' UVs in scene.ts, 8 658; the texture material in
   * viewer.ts, 11 826) and decision 0170 addendum 2's bridge form took it to 336 915 (39 modules, 111 997 gzip):
   * raised to 337 500. Track DG6's materials table (client/bom.ts, 7 487, a module of its own: the rows, the marks and
   * the swaps), its hooks in client/designs.ts (16 878), the mark in scene.ts (8 969) and viewer.ts (11 892) and the
   * bill types in shared.ts (12 354) took it to 345 557 (40 modules, 115 338 gzip): raised to 346 000. Decision 0170
   * addendum 5's packed views (unpackView and the six-sides test in scene.ts, the alphabet in shared.ts) took it to
   * 349 648 (40 modules, 116 717 gzip; scene.ts 12 611): raised to 350 000. Track DG7's call card and the change
   * box's sent state (client/designrun.ts, 4 510, a module of its own), the Turn row in client/designs.ts (17 574) and
   * page.run in client/commands.ts (7 168) took it to 355 722 (41 modules, 118 997 gzip): raised to 356 500. Track PH1
   * (the phone's Designs tab and the root that is no tab button in views.ts, the `new=` topics in transport.ts, the
   * reload of a page of another version in main.ts, the GET while a stream brings no list and the files that cannot be
   * opened in designs.ts; 352 822 on its own, 40 modules, 117 805 gzip) took it, with DG7's, to 359 011 (41 modules, 120 094 gzip): raised to
   * 359 500. Track SC1 (the map's Scan this area box action and its limit in mapdefs.ts, `!scan` owner-only in
   * preview.ts) took it to 359 532 (41 modules, 120 248 gzip): raised to 360 000. Track MP2 (the trail's jumps and the
   * herd rings' fade in overlays.ts, the fade's hour of grace in paint.ts, HERD_MAP_MS in shared.ts) took it from 359 737
   * to 360 713 (41 modules, 120 710 gzip): raised to 361 000; its spawners default-off (mapdefs.ts storedSwitch, prefs
   * version 3) took it to 361 037 (120 842 gzip): raised to 361 500. Track EV1's vault card in client/storage.ts
   * (`renderVault`) took it to 362 754: raised to 363 000.
   */
  modules: 363_000,
  /**
   * A state snapshot on the stream (= the lite poll; worst case 19.5 KB). Decision 0158's four Discord role rows took
   * it from 23 818 to 24 089: raised from 24 000. Decision 0165 addendum's `recover` and `recoverTeleport` rows took it
   * to 24 253: raised from 24 200. The vitals' words and the danger
   * alert add 52 bytes, within it. Decision 0169's `buildWalkways` row took it to 24 425: raised from 24 400.
   * Decision 0110's `fightOrbs` row (Track K12) took it to 24 531: raised from 24 500. Decision 0157 addendum's
   * `buildInstantRate` row (Track B33) took it to 24 642: raised from 24 600. Track CB1's `buildInstantInFlight` row
   * took it to 24 755: raised from 24 700. Track DR1's `ironDoors` row took it to 24 807: raised from 24 800.
   * Track FD1's `foodFish` row took it to 25 018: raised from 25 000. Track NP1's `obsidianFromLava` row took it to
   * 25 130: raised from 25 100. Track EC1's `stashEnder` and `netherEnderSpares` rows took it to 25 244: raised from 25 200.
   * Track EV1's `autoVault`, `vaultKit` and `vaultMendingElytra` rows took it to 25 484: raised from 25 300.
   * Track SM2's `smeltCookers` and `smelterKeep` rows took it to 25 593: raised from 25 500.
   * Track ST1's `silkByTable` and `silkRollLevels` rows took it to 25 705: raised from 25 700.
   */
  snapshot: 25_900,
  /** A state delta on a busy second (a few cells, a log line, chat, the clock, uptime; about 700 bytes). */
  delta: 4_000,
  /** One message on the events topic (an event with its text; typically 200 to 400 bytes). */
  event: 2_000,
  /**
   * The chat topic's snapshot: the newest 100 bot-chat lines (index.ts CHAT_KEEP) a page gets when its stream opens (a
   * reload, a phone that comes back after the replay ring lost its place; docs/panel.md "The bot chat"). 100 lines of
   * about 480 characters, near the longest the game takes: 52 881 bytes measured.
   */
  chat: 60_000,
  /**
   * Decision 0062: one `map` topic message. A walk across a chunk border loads a row of 21 tiles: about
   * 1.4 KB each on generated terrain, 3.6 KB each in the synthetic worst case (random heights over the
   * whole range, 60 names, liquid everywhere, the under-roof layer: 75 KB for the row).
   */
  mapMessage: 96_000,
  /** Decision 0062: a `map-live` snapshot (300 trail points, 64 entities, a path, waypoints). */
  mapLive: 24_000,
  /** Decision 0062: a `map-live` delta on a busy second (the bot, a trail point, moving entities). */
  mapLiveDelta: 4_000,
  /** Decision 0161: a `positions` snapshot (the bot, 10 players with faces, 64 mobs; 5 346 worst case, far from 0 0). */
  positions: 8_000,
  /** Decision 0161: one `positions` delta (the bot, 10 players and 64 mobs all moving at once; 3 135 worst case). */
  positionsDelta: 6_000,
  /** Decision 0161: the `positions` topic's bytes a second, the bot and 10 players walking and turning (10 deltas; 8 707; 1 517 with 1 player). */
  positionsSecond: 12_000,
  /** Decision 0062: GET /api/map/tiles for a radius 8 window (289 tiles), gzipped: the map screen's first load (39 KB on generated terrain; random worst-case art does not compress and is only measured). */
  mapFetch: 120_000,
  /** one GET /api/map/overview answer, gzipped (a batch of squares on natural terrain; random worst-case art does not compress and is only measured). */
  mapOverview: 256_000,
  /** Decision 0065: a `storage` topic snapshot (counts, 7 categories with their top 4, the 5 fullest containers, 8 recent changes; 2.8 KB worst case). */
  storage: 8_000,
  /** Decision 0065: a `storage` delta after a deposit (a few totals, a category's top, one recent change; 1.8 KB worst case). */
  storageDelta: 3_000,
  /** Decision 0065: one GET /api/storage/search answer (12 items, 8 places each, 5 recent changes each; 23 KB on the 512-container worst case). */
  storageSearch: 32_000,
  /** Decision 0065: GET /api/storage with 512 containers in the memory (every container by fullness; 120 KB worst case). */
  storageFetch: 160_000,
  /** a `jobs` topic snapshot (the running job, 32 waiting of 200 characters, 10 ended with 200-character end lines, 9 goals with long last lines; 20.2 KB worst case). */
  jobs: 24_000,
  /** a `jobs` delta when a job ends or the next starts (the lists scroll: one op each; 480 bytes worst case). */
  jobsDelta: 2_000,
  /** the `away` block's share of the lite state with 4 open questions of 6 choices and 3 notes, all at their length limits (4 738 bytes). */
  away: 8_000,
  /**
   * one GET /api/timeline answer, worst case (48 job groups, each with 10 head lines of 160 characters, a 160-character
   * end line, 300 characters of facts and its folded counts: 149 313 bytes). Fetched only while Activity shows, and again at
   * most every 3 s while the mark moves; never streamed. A real night's is a few KB.
   */
  timeline: 160_000,
  /**
   * decision 0170 addendum: a `designs` topic snapshot, worst case (40 designs with 40-character names, 160-character
   * abouts and asks, the 8 presets, a 600-character last line: 25 775 bytes measured). Sent when Designs first opens.
   */
  designs: 30_000,
  /**
   * decision 0170 addendum: a `designs` delta. A call's second and round: 284 bytes. A design saved puts its row first,
   * so every row under it moves one place (40 rows at their limits and the 600-character last line: 5 920 bytes
   * measured); a few times an hour at most.
   */
  designsDelta: 8_000,
  /**
   * decision 0170 addendum: one GET /api/designs/view answer, gzipped (a design's version with its blocks, site work,
   * dug cells, the kept site's ground and what changed). The large house on a 48 x 48 slice of hills: 25 628 bytes
   * (8 664 ground cells); on ground all caves, cut at its 24 000-cell cap: 81 164 bytes. Fetched once per design opened.
   * Track DG6's materials table in it (each kind's row, the stored kinds offered and every kind of a missing one's shape):
   * 27 963 and 83 937 bytes.
   */
  designView: 96_000,
  /**
   * decision 0061 addendum (the Designs screen): three.js's two module files, gzipped (vendor.ts), fetched once when
   * Designs opens and then cached as immutable; never part of `modules` (a page that never opens Designs never loads
   * them). three 0.187.0: three.module.js 129 714 + three.core.js 290 444 = 420 158 bytes gzipped.
   */
  three: 430_000,
  /**
   * decision 0061 addendum 2: one design view's texture atlas (GET /api/designs/atlas/<key>.png), fetched only when the
   * device's "game textures" switch is on, then kept by the browser (its key is its tiles). 18 x 18 pixels a tile;
   * measured in docs/panel.md "Measured".
   */
  designAtlas: 40_000,
} as const;
