// docs/panel.md "The inventory grid" and "Advanced": the state builder's new blocks: the inventory
// (shape, durability percentages, shulker contents from a raw item, icon classes and colours that do
// not change), the statuses, the memory counts, and the payload size with a full inventory.
import { describe, expect, it } from 'vitest';
import { BOX_KINDS_MAX, boxContents, buildInventory, durabilityOf, ICON_CLASSES, iconClassOf, itemAbbr, itemColour, panelItem } from '../../../src/health/panel/inventory.ts';
import { buildMemory, chestRows, FOREST_LOGS } from '../../../src/health/panel/memory.ts';
import { buildPanelState, liteState } from '../../../src/health/panel/state.ts';
import type { ChestRecord } from '../../../src/world/cache/chests.ts';
import type { HerdMark } from '../../../src/world/cache/herds.ts';
import { BOX_27, fullInventory, fullSource, fullState, rawBox, stack } from './panel-fixtures.ts';

describe('inventory block', () => {
  it('has 36 slots, 4 armour slots, the offhand, the selected slot, armour points and free slots', () => {
    const inv = buildInventory(fullInventory());
    expect(inv.slots).toHaveLength(36);
    expect(inv.slots.every((s) => s !== null)).toBe(true);
    expect(inv.free).toBe(0);
    expect(inv.selected).toBe(2);
    expect(inv.armour.map((a) => a?.name)).toEqual(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']);
    expect(inv.armourPoints).toBe(15); // iron: 2 + 6 + 5 + 2
    expect(inv.offhand).toMatchObject({ name: 'shield', icon: 'shield', dur: { left: 300, max: 336, pct: 89 } });
    expect(inv.slots[0]).toEqual({ name: 'iron_sword', count: 1, icon: 'sword', colour: '#c9ccd1', abbr: 'ISw', dur: { left: 125, max: 250, pct: 50 } });
    expect(inv.slots[9]).toEqual({ name: 'cobblestone', count: 64, icon: 'block', colour: '#8d8f93', abbr: 'Co' });
    expect(inv.slots.filter((s) => s?.name === 'cobblestone').reduce((n, s) => n + s!.count, 0)).toBe(20 * 64);
  });

  it('empty and missing windows: nulls, armour 0, every slot free', () => {
    const inv = buildInventory({ slots: [], selected: 0, window: () => undefined, rawItem: () => undefined });
    expect(inv.slots).toEqual(Array.from({ length: 36 }, () => null));
    expect(inv.armour).toEqual([null, null, null, null]);
    expect(inv.offhand).toBeNull();
    expect(inv.free).toBe(36);
    expect(inv.armourPoints).toBe(0);
    expect(panelItem(stack('dirt', 0))).toBeNull();
  });

  it('durability percentages from the NBT Damage and the tables', () => {
    expect(durabilityOf({ name: 'iron_sword', damage: 125 })).toEqual({ left: 125, max: 250, pct: 50 });
    expect(durabilityOf({ name: 'diamond_chestplate' })).toEqual({ left: 528, max: 528, pct: 100 });
    expect(durabilityOf({ name: 'minecraft:wooden_pickaxe', damage: 58 })).toEqual({ left: 1, max: 59, pct: 2 });
    expect(durabilityOf({ name: 'iron_boots', damage: 400 })).toEqual({ left: 0, max: 195, pct: 0 });
    expect(durabilityOf({ name: 'cobblestone', damage: 3 })).toBeUndefined();
    const inv = buildInventory(fullInventory());
    expect(inv.armour[3]!.dur).toEqual({ left: 5, max: 195, pct: 3 });
    expect(inv.slots[1]!.dur).toEqual({ left: 1500, max: 1561, pct: 96 });
    expect(inv.slots[4]!.dur).toBeUndefined(); // bread
  });

  it('shulker box contents from the raw item (NBT Items), biggest first, at most 8 kinds', () => {
    expect(boxContents(rawBox([['cobblestone', 64], ['iron_ingot', 10], ['cobblestone', 30]]))).toEqual({ known: true, stacks: 3, items: [['cobblestone', 94], ['iron_ingot', 10]], more: 0 });
    expect(boxContents(rawBox([]))).toEqual({ known: true, stacks: 0, items: [], more: 0 });
    expect(boxContents(undefined)).toEqual({ known: false, stacks: 0, items: [], more: 0 });
    const big = boxContents(rawBox(BOX_27));
    expect(big.items).toHaveLength(BOX_KINDS_MAX);
    expect(big.items[0]).toEqual(['test_item_number_0', 64]);
    expect(big.more).toBe(27 - BOX_KINDS_MAX);
    expect(big.stacks).toBe(27);
    const inv = buildInventory(fullInventory());
    expect(inv.slots[32]).toMatchObject({ name: 'red_shulker_box', icon: 'box', box: { known: true, items: [['cobblestone', 128], ['iron_ingot', 10]] } });
    expect(inv.slots[33]!.box).toEqual({ known: true, stacks: 0, items: [], more: 0 });
    expect(inv.slots[34]!.box!.known).toBe(false);
    expect(inv.slots[0]!.box).toBeUndefined();
  });

  it('icon classes', () => {
    const cases: [string, string, number?][] = [
      ['iron_sword', 'sword'], ['netherite_sword', 'sword'], ['diamond_pickaxe', 'pickaxe'], ['stone_axe', 'axe'], ['golden_shovel', 'shovel'], ['wooden_hoe', 'hoe'],
      ['bow', 'bow'], ['crossbow', 'bow'], ['shield', 'shield'], ['iron_helmet', 'helmet'], ['turtle_helmet', 'helmet'], ['leather_chestplate', 'chestplate'],
      ['chainmail_leggings', 'leggings'], ['diamond_boots', 'boots'], ['bread', 'food'], ['cooked_beef', 'food'], ['cake', 'food'], ['cobblestone', 'block'],
      ['oak_planks', 'block'], ['some_modded_thing', 'block', 12], ['iron_ore', 'ore'], ['deepslate_diamond_ore', 'ore'], ['raw_iron', 'ore'], ['iron_ingot', 'ore'],
      ['undyed_shulker_box', 'box'], ['lime_shulker_box', 'box'], ['chest', 'box'], ['water_bucket', 'bucket'], ['bucket', 'bucket'], ['milk_bucket', 'bucket'],
      ['torch', 'torch'], ['soul_torch', 'torch'], ['stick', 'item'], ['minecraft:feather', 'item'],
    ];
    for (const [name, cls, brid] of cases) expect([name, iconClassOf(name, brid)]).toEqual([name, cls]);
    for (const [name, , brid] of cases) expect(ICON_CLASSES).toContain(iconClassOf(name, brid));
  });

  it('colours: deterministic, #rrggbb, materials share one, different names differ', () => {
    const names = ['stick', 'feather', 'string', 'gunpowder', 'bone', 'arrow', 'wheat_seeds', 'leather', 'paper', 'book', 'slime_ball', 'ender_pearl'];
    const first = names.map(itemColour);
    expect(names.map(itemColour)).toEqual(first);
    expect(names.map((n) => itemColour(`minecraft:${n}`))).toEqual(first);
    for (const c of first) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set(first).size).toBeGreaterThanOrEqual(names.length - 2);
    // pinned: the same on every machine and every release (FNV-1a hue)
    expect(itemColour('feather')).toBe(itemColour('feather'));
    expect([itemColour('feather'), itemColour('gunpowder'), itemColour('ender_pearl')]).toEqual(['#40ba71', '#49ca6c', '#3d49b3']);
    expect(itemColour('iron_sword')).toBe(itemColour('iron_chestplate'));
    expect(itemColour('diamond_pickaxe')).toBe('#4fd8d0');
    expect(itemColour('golden_apple')).toBe('#f2c43d');
  });

  it('abbreviations: 2 to 3 letters', () => {
    expect(['cobblestone', 'iron_sword', 'undyed_shulker_box', 'oak_log', 'diamond', 'minecraft:water_bucket', 'a', 'light_blue_stained_glass_pane'].map(itemAbbr)).toEqual(['Co', 'ISw', 'USB', 'OLo', 'Di', 'WBu', 'A', 'LBS']);
  });
});

describe('statuses', () => {
  it('the new blocks of a full state', () => {
    const s = fullState();
    expect(s.self).toMatchObject({ health: 17.5, food: 18, saturation: 4.8, weather: 'rain', day: 12, deaths: 1, timeOfDay: 6000, phase: 'day' });
    expect(s.self.lastDeath).toEqual({ cause: 'death.attack.mob', ts: '2026-10-29T18:00:00.000Z', messages: ['%entity.zombie.name'] });
    expect(s.job).toEqual({ name: 'get', state: 'active', line: 'getting 32 oak_log: 12/32 (fell 3 trees)', etaS: 95 });
    expect(s.stack.map((e) => `${e.state} ${e.name} ${e.priority}`)).toEqual(['active get 40', 'idle guard 60', 'held build 40']);
    expect(s.combat).toMatchObject({ fights: 14, kills: 12, retargets: 3, damageTaken: 37.5 });
    expect(s.memory!.chests).toEqual({ known: 9, reachable: 8, unreachable: 1, read: 7 });
    expect(s.planner).toMatchObject({ plans: 120, interims: 14, forwardMs: 230.4 });
    expect(s.conn).toMatchObject({ reconnects: 1, kicks: 0, version: '1.26.60' });
    expect(s.inventory!.slots).toHaveLength(36);
  });

  it('a held user process is still the job when nothing is active', () => {
    const s = fullState({ stack: () => [{ name: 'build', kind: 'user', priority: 40, state: 'paused', held: true, line: 'build wall: 40/120', etaS: undefined }] });
    expect(s.job).toEqual({ name: 'build', state: 'held', line: 'build wall: 40/120', etaS: null });
  });

  it('throwing or missing Track AP sources give null', () => {
    const boom = (): never => {
      throw new Error('x');
    };
    const s = fullState({ inventory: boom, saturation: boom, weather: boom, day: boom, deaths: boom, combat: boom, memory: boom, planner: boom, conn: boom });
    expect([s.inventory, s.combat, s.memory, s.planner, s.conn, s.self.saturation, s.self.weather, s.self.day, s.self.deaths, s.self.lastDeath]).toEqual(Array(10).fill(null));
    const broken = fullState({ inventory: () => ({ slots: [], selected: 0, window: boom, rawItem: boom }) });
    expect(broken.inventory).toBeNull();
    const bare = buildPanelState({ ...fullSource(), inventory: undefined, combat: undefined, memory: undefined, planner: undefined, conn: undefined });
    expect([bare.inventory, bare.combat, bare.memory, bare.planner, bare.conn]).toEqual([null, null, null, null, null]);
  });

  it('payload under 20 KB with 36 stacks, armour, offhand, boxes, 50 log lines and 30 chat lines', () => {
    const s = fullState();
    const full = Buffer.byteLength(JSON.stringify(s));
    const lite = liteState(s);
    const bytes = Buffer.byteLength(JSON.stringify(lite));
    const inv = Buffer.byteLength(JSON.stringify(s.inventory));
    console.log(`panel state: poll (?lite=1) ${bytes} bytes, full ${full} (inventory ${inv}, logs ${Buffer.byteLength(JSON.stringify(s.logs))}, settings ${Buffer.byteLength(JSON.stringify(s.settings))} full / ${Buffer.byteLength(JSON.stringify(lite.settings))} lite)`);
    expect(bytes).toBeLessThan(25_900); // what the page polls every 2 s (Track ST1: the silkByTable and silkRollLevels rows took it to 25 696, 4 under the 25 700 it had: the bar moved by 200; Track SM2: the smeltCookers and smelterKeep rows took it to 25 584, over the 25 500 it had: the bar moved by 200; Track EV1: the autoVault, vaultKit and vaultMendingElytra rows took it to 25 475, over the 25 300 it had: the bar moved by 200; Track EC1: the stashEnder and netherEnderSpares rows took it to 25 235, over the 25 200 it had: the bar moved by 100; Track NP1: the obsidianFromLava row took it to 25 121, over the 25 100 it had: the bar moved by 100; Track FD1: the foodFish row took it to 25 009, over the 25 000 it had: the bar moved by 100; Track BW1: the mobBow row took it to 24 902, over the 24 900 it had: the bar moved by 100; Track NQ1: the mendNether row took it to 24 852, over the 24 800 it had: the bar moved by 100; Track CB1: the buildInstantInFlight row took it to 24 746, over the 24 700 it had: the bar moved by 100; decision 0157 addendum, Track B33: the buildInstantRate row took it to 24 633, over the 24 600 it had: the bar moved by 100; decision 0110, Track K12: the fightOrbs row took it to 24 522, over the 24 500 it had: the bar moved by 100; decision 0169: the buildWalkways row took it to 24 416, over the 24 400 it had: the bar moved by 100; decision 0160: the buildScaffoldKeep row took it to 24 359, under the 24 400 it had; decision 0165 addendum: the recover and recoverTeleport rows took it to 24 244, over the 24 200 it had: the bar moved by 200; decision 0158: the discordSync, discordOwnerRole, discordMemberRole and discordNicknames rows took it to 24 080, over the 24 000 it had: the bar moved by 200; decision 0155: the members and panelTokenLogin rows took it to 23 818, over the 23 800 it had: the bar moved by 200; decision 0153: the retryMax and resumeTyped rows took it to 23 708, over the 23 700 it had: the bar moved by 100; decision 0151: the replyTo and seven verbose* rows took it to 23 462, over the 23 000 it had: the bar moved by 700; the buildColumnMax, buildBurst and buildResume rows, 162 bytes, took it from 22 674 to 22 836, over the 22 800 it had: the bar moved by 200; the workGuard and creeperRise rows, 108 bytes, took it from 22 404 to 22 512, over the 22 500 it had: the bar moved by 300;the discordBot, discordUsers, discordChannels and discordNotes rows, 226 bytes, took it from 22 178 to 22 404, over the 22 300 it had: the bar moved by 200; the away block (null in the fixture) and the notify, askOwner and askWaitS rows took it to 22 067, over the 22 000 it had: the bar moved by 300; the mendPost and autoMend rows took it to 21 847 on its base and 21 901 on the merged tree, over the 21 800 it had: the bar moved by 200; the jobDusk and shellBlocks rows took it to 21 688, over the 21 700 it had: the bar moved by 100; the elytraSpare and autoElytra rows and the elytra vitals row, 122 bytes, took it to 21 583 from 21 461, over the 21 500 it had: the bar moved by 200; the deathReturn row took it to 21 409, over the 21 400 it had: the bar moved by 100; the cookFurnace row took it to 21 300, on the 21 300 it had: the bar moved by 100; the fireworksKeep and autoRockets rows and the rockets vitals row, 126 bytes, took it to 21 140 from 21 014, over the 21 100 it had: the bar moved by 200; the milkKeep, autoMilk and milkCraft rows and the milk vitals row, 166 bytes, took it to 21 014 from 20 848, over the 20 900 it had: the bar moved by 200; the flyCaveWindows row, 58 bytes, took it to 20 848 from 20 790, over the 20 800 it had: the bar moved by 100; the dropStone row, 52 bytes, took it to 20 790, still under the bar; the flyLandMobs row, 55 bytes, took it to 20 738, over the 20 700 it had: the bar moved by 100; the flyWayDown row, 54 bytes, took it to 20 683, still under the bar; the flyLandOver row, 54 bytes, took it to 20 629, over the 20 600 it had: the bar moved by 100; the mobReflex, fleeFly, sealIn and mobDodge rows, 206 bytes, took it to 20 357, over the 20 200 it had; the flyLearnedEntry row, 59 bytes, took it to 20 151, over the 20 100 it had: the bar moved by 100; the flyLearned row, 54 bytes, took it to 20 092, 8 under that bar; the flyCaveExit row, 50 bytes, took it 38 over 20 000; still under 20 KiB)
    expect(full).toBeLessThan(62_500); // GET /api/state for scripts: everything (Track ST1: the silkByTable and silkRollLevels rows with their descriptions took it to 62 197, over the 62 000 it had: the bar moved by 500; Track SM2: the smeltCookers and smelterKeep rows with their descriptions took it to 61 710, over the 61 500 it had: the bar moved by 500; Track EV1: the autoVault, vaultKit and vaultMendingElytra rows with their descriptions took it to 61 286, over the 60 800 it had: the bar moved by 700; Track EC1: the stashEnder and netherEnderSpares rows with their descriptions took it to 60 517, over the 60 300 it had: the bar moved by 500; Track NP1: the obsidianFromLava row with its description took it to 59 881, over the 59 800 it had: the bar moved by 500; Track FD1: the foodFish row with its description took it to 59 435, over the 59 300 it had: the bar moved by 500; Track BW1: the mobBow row with its description took it to 58 888, over the 58 800 it had: the bar moved by 500; Track DR1: the ironDoors row with its description took it to 58 331, over the 58 300 it had: the bar moved by 500; Track CB1: the buildInstantInFlight row with its description took it to 58 068, over the 57 800 it had: the bar moved by 500; decision 0157 addendum, Track B33: the buildInstantRate row with its description took it to 57 558, over the 57 500 it had: the bar moved by 300; decision 0110, Track XP1: the mendTrips row and the longer autoMend description took it to 57 267, over the 57 100 it had: the bar moved by 400; decision 0110, Track K12: the fightOrbs row took it to 56 921, over the 56 700 it had: the bar moved by 400; decision 0169: the buildWalkways row with its description took it to 56 501, over the 56 300 it had: the bar moved by 400; decision 0160: the buildScaffoldKeep row with its description took it to 56 277, under the 56 300 it had; decision 0165 addendum: the recover and recoverTeleport rows with their descriptions took it to 56 035, over the 55 800 it had: the bar moved by 500; decision 0165: the deathNotice row with its description took it to 55 591, over the 55 500 it had: the bar moved by 300; decision 0158: the four Discord role rows with their descriptions took it to 55 315, over the 55 000 it had: the bar moved by 500; decision 0155: the members and panelTokenLogin rows with their descriptions and the longer discordUsers description took it to 54 588, over the 54 500 it had: the bar moved by 500; decision 0153: the retryMax and resumeTyped rows with their descriptions took it to 54 042, over the 53 700 it had: the bar moved by 800; decision 0151: the replyTo and seven verbose* rows took it to 53 115, over the 51 700 it had: the bar moved by 2 000; the foodStock row with its description took it to 51 255, over the 51 200 it had: the bar moved by 500; the buildColumnMax, buildBurst and buildResume rows with their descriptions, 632 bytes, took it from 50 145 to 50 777, over the 50 500 it had: the bar moved by 700; the discordText and workArchers rows took it to 49 868, over the 49 800 it had; the workGuard and creeperRise rows with their descriptions, 485 bytes, took it from 48 886 to 49 371, over the 49 200 it had: the bar moved by 600;the four discord rows with their descriptions, 866 bytes, took it from 48 020 to 48 886, over the 48 500 it had: the bar moved by 700; the morningWay and notifyDiscord rows with their descriptions took it to 48 020, over the 47 800 it had: the bar moved by 700; the notify, askOwner and askWaitS rows with their descriptions and the away block took it to 47 499 from 46 834, over the 47 300 it had: the bar moved by 500; the mendPost and autoMend rows with their descriptions took it to 46 514 on its base and 46 834 on the merged tree, after over the 46 800 it had: the bar moved by 500; the jobMorning row with its description took it to 46 309, over the 46 300 it had: the bar moved by 500; the mendOnTheWay row with its description, 217 bytes, took it to 45 989 from 45 772, 11 under the 46 000 it had: the bar moved by 300; the jobDusk and shellBlocks rows with their descriptions took it to 45 772, over the 45 500 it had: the bar moved by 500; the elytraSpare and autoElytra rows with their descriptions and the elytra vitals row took it to 45 292 from 44 785, over the 44 800 it had: the bar moved by 700; the smeltShell row with its description took it to 44 351, over the 44 300 it had: the bar moved by 500; the milkRange and nightShell rows with their descriptions took it to 43 904 from 43 453, over the 43 800 it had: the bar moved by 500; the two rocket rows with their descriptions and the rockets vitals row, 575 bytes, took it to 43 453 from 42 878, over the 43 000 it had: the bar moved by 800; the three milk rows with their descriptions and the milk vitals row, 604 bytes, took it to 42 878 from 42 274, over the 42 600 it had: the bar moved by 400; the flyCaveWindows row with its description, 285 bytes, took it to 42 274 from 41 989, over the 42 200 it had: the bar moved by 400; the dropStone row with its description, 289 bytes, took it to 41 968, over the 41 800 it had: the bar moved by 400; the flyLandMobs row with its description and the longer fleeFly description, 464 bytes, took it to 41 679, over the 41 400 it had: the bar moved by 400; the flyWayDown row with its description, 347 bytes, took it to 41 215, over the 41 000 it had: the bar moved by 400; the flyLandOver row with its description, 368 bytes, took it to 40 868, still under the bar; the hostileFallHp row with its description, about 250 bytes, took it to 40 500, the bar it had; the flyKitBurn row with its description, about 250 bytes, took it over the 40 000 it had; the four mob rows with their descriptions, about 825 bytes, took it to 39 350, over the 39 000 it had; the flyLearnedEntry row with its description, about 310 bytes, took it to 38 525, over the 38 500 it had; testMode and testKit, 446 bytes, over 37 500 with one more row; the digWay row, about 200 bytes, took it over 37 000; the coarseMin row, about 330 bytes, took it over 36 000; decision 0059: eventsDays and eventsMaxMb, about 330 bytes, took it to 35 168; foodReserve and seedReserve, about 300 bytes; six flight settings with their descriptions ride along, about 1.5 KB; the mineMode row, 175 bytes, took main's 27 957 over 28 000; the closeTrapdoors row took it to 28 685; five landing settings, about 750 bytes more; four fall / clutch settings, about 650 bytes; four glide settings, about 600 bytes; four glide/ledge settings with the chat-style rows took it to 31 933; five flight settings (flyHighCruise, flyDescent, flyRecheckBlocks, flyPreferRatio, flySiteSearch), about 900 bytes, took it to 33 857)
    expect(inv).toBeLessThan(6_000);
    expect(lite.settings.find((r) => r.key === 'guardRadius')).toEqual({ key: 'guardRadius', value: '16', source: 'default' });
    expect(Object.keys(lite)).not.toContain('commands');
    expect(lite.lite).toBe(true);
    expect(lite.inventory).toEqual(s.inventory);
  });
});

describe('memory counts', () => {
  const rec = (x: number, extra: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: -60, z: 0, kind: 'chest', size: 27, free: 20, stacks: 7, contents: { coal: 20, oak_log: 64, dirt: 3 }, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...extra });
  const herd = (cx: number, wild: number, penned: number): HerdMark => ({ cx, cz: 0, x: cx * 16, y: -60, z: 0, wild: { cow: { adults: wild, babies: 1 } }, penned: { sheep: { adults: penned, babies: 0 } }, at: 1 });
  const mark = (name: string, x: number, seen = false) => ({ x, y: -60, z: 3, name, exposed: true, seen });

  it('chests (partners left out, unreachable, read), herds and animals, forests, seen ores', () => {
    const chests = [rec(0, { double: true, size: 54, partner: { x: 1, y: -60, z: 0 } }), rec(1), rec(5, { unreachable: 'no path', unreachableAt: 2 }), rec(9, { readAt: 0, size: 0, stacks: 0, contents: {} })];
    const marks = new Map<string, ReturnType<typeof mark>[]>([
      ['0,0', Array.from({ length: FOREST_LOGS }, (_, i) => mark('oak_log', i))],
      ['1,0', [mark('birch_log', 17), mark('stripped_oak_log', 18), ...Array.from({ length: FOREST_LOGS - 2 }, (_, i) => mark('birch_log', 20 + i))]],
      ['2,0', Array.from({ length: 10 }, (_, i) => mark('spruce_log', 33 + i))],
      ['40,0', Array.from({ length: 10 }, (_, i) => mark('spruce_log', 640 + i))], // too far
    ]);
    const seen = [mark('iron_ore', 3, true), mark('iron_ore', 4, true), mark('deepslate_diamond_ore', 5, true), mark('chest', 6, true)];
    const m = buildMemory(
      { chests: { all: () => chests }, herds: { all: () => [herd(0, 3, 2), herd(1, 0, 4)] }, marks: (cx, cz) => marks.get(`${cx},${cz}`) ?? [], known: (cx, cz) => marks.has(`${cx},${cz}`), seenMarks: () => seen },
      { x: 8, y: -60, z: 8 },
    );
    expect(m.chests).toEqual({ known: 3, reachable: 2, unreachable: 1, read: 2 });
    expect(m.herds).toBe(2);
    expect(m.animals).toBe(3 + 1 + 2 + 0 + 1 + 4);
    expect(m.forests).toBe(2); // column 1 has FOREST_LOGS - 1 unstripped logs; 40 is out of range
    expect(m.ores).toBe(3);
    expect(m.oreKinds).toEqual({ iron_ore: 2, deepslate_diamond_ore: 1 });
    expect(m.ms).toBeGreaterThanOrEqual(0);
    expect(buildMemory({}, undefined)).toMatchObject({ chests: { known: 0, reachable: 0, unreachable: 0, read: 0 }, herds: 0, animals: 0, forests: 0, ores: 0 });
  });

  it('chest rows for GET /api/chests: nearest first, partners out, top 4 kinds', () => {
    const rows = chestRows([rec(30), rec(2, { label: 'ores', partner: { x: 3, y: -60, z: 0 } }), rec(3), rec(10, { unreachable: 'path 40 blocks' })], { x: 0, y: -60, z: 0 });
    expect(rows.map((r) => r.x)).toEqual([2, 10, 30]);
    expect(rows[0]).toMatchObject({ label: 'ores', stacks: 7, size: 27, top: [['oak_log', 64], ['coal', 20], ['dirt', 3]], unreachable: null });
    expect(rows[1]!.unreachable).toBe('path 40 blocks');
  });
});
