// The seen-area rule (world/seen.ts): a "none near X" verdict only for an area in view, loaded, for the settle time.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { AreaWatch, blocksSeen, ENTITY_VIEW, notInView, SEEN_GAP_MS, SEEN_SETTLE_MS, type ViewSource } from '../../../src/world/seen.ts';
import type { Vec3 } from '../../../src/world/types.ts';

function view(o: { at?: Vec3; loaded?: (cx: number, cz: number) => boolean } = {}) {
  const s = { at: o.at, loaded: o.loaded ?? (() => true) };
  const src: ViewSource = { position: () => s.at, isLoaded: (cx, cz) => s.loaded(cx, cz) };
  return { s, src };
}
const HOME = { x: 100, y: 64, z: 100 };

describe('notInView', () => {
  it('in view: every column loaded and the whole area within the entity view', () => {
    expect(notInView(view({ at: HOME }).src, HOME, 24)).toBeUndefined();
    expect(notInView(view({ at: { x: 100 + ENTITY_VIEW - 24, y: 64, z: 100 } }).src, HOME, 24)).toBeUndefined();
  });

  it('not in view: no position, too far, an area wider than the view, a column missing', () => {
    expect(notInView(view().src, HOME, 24)).toBe('my position is not known yet');
    expect(notInView(view({ at: { x: 160, y: 64, z: 100 } }).src, HOME, 24)).toBe(`it is 60 blocks away (I see ${ENTITY_VIEW} blocks round me)`);
    expect(notInView(view({ at: HOME }).src, HOME, 96)).toBe(`96 blocks is more than I can see (${ENTITY_VIEW})`);
    // the column of the far edge (x 124 -> cx 7) not loaded yet
    expect(notInView(view({ at: HOME, loaded: (cx) => cx !== 7 }).src, HOME, 24)).toMatch(/^[0-9]+ chunks of it not loaded yet$/);
  });

  it('Track SM1: one block is said as one', () => {
    expect(notInView(view({ at: { x: 101, y: 64, z: 100 } }).src, HOME, ENTITY_VIEW)).toBe(`it is 1 block away (I see ${ENTITY_VIEW} blocks round me)`);
    expect(notInView(view({ at: HOME }).src, HOME, 1, 0)).toBe('1 block is more than I can see (0)');
  });
});

describe('AreaWatch', () => {
  it('seen only after the settle time in view without a break', () => {
    let t = 0;
    const v = view({ at: { x: 130, y: 64, z: 100 } }); // walking home: 30 blocks out, the area's edge at 54
    const w = new AreaWatch(v.src, { now: () => t });
    expect(w.look(HOME, 24)).toMatchObject({ seen: false, why: expect.stringMatching(/^in view for 0\.0 s/) as string });
    t += 1000;
    expect(w.look(HOME, 24).seen).toBe(false);
    t += SEEN_SETTLE_MS - 1000;
    expect(w.look(HOME, 24)).toEqual({ seen: true });
  });

  it('out of view restarts the settle; so does a gap between looks', () => {
    let t = 0;
    const v = view({ at: HOME });
    const w = new AreaWatch(v.src, { now: () => t });
    w.look(HOME, 24);
    t += SEEN_SETTLE_MS;
    expect(w.look(HOME, 24).seen).toBe(true);
    v.s.at = { x: 300, y: 64, z: 100 }; // moved away (a teleport, a trip)
    t += 500;
    expect(w.look(HOME, 24)).toMatchObject({ seen: false, why: expect.stringContaining('blocks away') as string });
    v.s.at = HOME;
    t += 500;
    expect(w.look(HOME, 24).seen).toBe(false); // back: the mobs come again first
    t += SEEN_SETTLE_MS;
    expect(w.look(HOME, 24).seen).toBe(true);
    t += SEEN_GAP_MS + 1; // no look in between: nothing shows that the view held
    expect(w.look(HOME, 24).seen).toBe(false);
  });

  it('a column unloaded (a dimension change, a reconnect) is not seen', () => {
    let t = 0;
    let loaded = true;
    const v = view({ at: HOME, loaded: () => loaded });
    const w = new AreaWatch(v.src, { now: () => t });
    w.look(HOME, 24);
    t += SEEN_SETTLE_MS;
    expect(w.look(HOME, 24).seen).toBe(true);
    loaded = false;
    t += 1000;
    expect(w.look(HOME, 24).seen).toBe(false);
    loaded = true;
    t += 1000;
    expect(w.look(HOME, 24).seen).toBe(false);
  });

  it('a teleport between two looks starts the settle again', () => {
    let t = 0;
    const v = view({ at: HOME });
    const w = new AreaWatch(v.src, { now: () => t });
    w.look(HOME, 24);
    t += 1000;
    v.s.at = { x: 120, y: 64, z: 100 }; // still in view of home, 20 blocks further in one second
    t += 1000;
    expect(w.look(HOME, 24).seen).toBe(false);
    t += SEEN_SETTLE_MS;
    expect(w.look(HOME, 24).seen).toBe(true);
  });

  it('for blocks the columns loaded are enough (no entity range, no settle)', () => {
    const v = view({ at: HOME });
    expect(blocksSeen(v.src, HOME, 48)).toEqual({ seen: true });
    expect(blocksSeen(v.src, undefined, 16)).toMatchObject({ seen: false, why: 'no home set' });
    expect(blocksSeen(view({ at: HOME, loaded: () => false }).src, HOME, 16).seen).toBe(false);
    expect(new AreaWatch(v.src).look(HOME, 96, { for: 'blocks' })).toEqual({ seen: true });
  });

  it('areas are watched apart', () => {
    let t = 0;
    const v = view({ at: HOME });
    const w = new AreaWatch(v.src, { now: () => t });
    w.look(HOME, 24);
    t += SEEN_SETTLE_MS;
    expect(w.look(HOME, 24).seen).toBe(true);
    expect(w.look(HOME, 16).seen).toBe(false);
    expect(w.look({ x: 110, y: 64, z: 100 }, 24).seen).toBe(false);
  });
});

// ---- guard: every chore that can back off on "none in an area" goes through the rule ----------------------------------

const SRC = new URL('../../../src/', import.meta.url);
/** The chores whose back-off can follow "none in an area", and the area. Each looks through world/seen.ts first. */
const JUDGES_ABSENCE: Record<string, string> = {
  'tasks/process/milk.ts MilkChore': 'no cow, mooshroom or goat within milkRange of home',
  'tasks/process/food.ts FoodChore': 'nothing to hunt within 48 blocks of the bot',
  'tasks/process/food.ts BreedChore': 'no animals in the pen',
  'tasks/process/food-stock.ts FoodStockProcess': 'nothing to hunt within 48 blocks of home',
  'tasks/process/unload.ts HomeChore': "the session's scan: the containers within homeChestRadius of home",
};
/** The chores that judge no area, and what they judge instead. */
const NO_AREA: Record<string, string> = {
  'tasks/process/elytra.ts ElytraChore': 'the elytras carried, boxed and in the chest memory',
  'tasks/process/rockets.ts RocketsChore': 'the rockets and their makings carried, boxed and in the chest memory',
  'tasks/process/repair.ts RepairChore': 'the elytra worn, the membranes carried or remembered',
  'tasks/process/mend.ts MendChore': 'the Mending pieces carried; its sources are remembered (the furnace its smelt left, the chest memory)',
  'tasks/process/nether-owed.ts ParkedReturn': 'the items a trip left at home on its note and what is carried (Track RF19); the take asks the chest memory',
  'tasks/process/farm-new.ts FarmChore': 'the field once it is loaded (an unloaded field gives no verdict and no back-off); its back-off follows a run there',
  'tasks/process/room.ts RoomChore': 'the inventory',
  'tasks/process/eggs.ts EggsChore': 'the egg items in view within 24 of home (none lying: no verdict, it looks again every second); its back-off follows a pass that picked none up (Track FD2)',
  'tasks/shell-refill.ts BlocksChore': 'its back-off follows a refill that dug where the bot stood',
  'tasks/process/vault.ts VaultChore': 'the ender memory (its ledger) and the chest memory at home (Track EV1); its back-off follows a step that did nothing',
};

function sources(dir: URL, rel: string): { rel: string; text: string }[] {
  const out: { rel: string; text: string }[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...sources(new URL(`${e.name}/`, dir), `${rel}${e.name}/`));
    else if (e.name.endsWith('.ts')) out.push({ rel: `${rel}${e.name}`, text: readFileSync(new URL(e.name, dir), 'utf8').replace(/\r\n/g, '\n') });
  }
  return out;
}

/** The body of `export class Name` (to the first line that closes a top-level block). */
function classBody(text: string, name: string): string {
  const at = text.search(new RegExp(`\\nexport class ${name}\\b`));
  if (at < 0) return '';
  const end = text.indexOf('\n}\n', at);
  return text.slice(at, end < 0 ? undefined : end);
}

describe('guard: a chore says "none here" only for an area it has seen', () => {
  const files = sources(new URL('tasks/', SRC), 'tasks/');
  // a chore: an auto process at the chores' priority (and the food stock, a refill at its own rank)
  const chores = files
    .flatMap((f) => [...f.text.matchAll(/\nexport class (\w+) extends BaseProcess \{/g)].map((m) => ({ f, name: m[1]! })))
    .filter(({ f, name }) => classBody(f.text, name).includes('return PRIORITY.chore;') || name === 'FoodStockProcess');

  it('every chore is listed: it judges an area (through world/seen.ts) or it judges none', () => {
    const found = chores.map(({ f, name }) => `${f.rel} ${name}`).sort();
    expect(found).toEqual([...Object.keys(JUDGES_ABSENCE), ...Object.keys(NO_AREA)].sort());
  });

  it('each chore that judges an area looks through the rule before its back-off', () => {
    for (const key of Object.keys(JUDGES_ABSENCE)) {
      const [rel, name] = key.split(' ') as [string, string];
      const f = files.find((x) => x.rel === rel)!;
      expect(f.text, key).toMatch(/from '\.\.\/\.\.\/world\/seen\.ts'/);
      expect(classBody(f.text, name), key).toMatch(/\.look\(|lookAtPen\(|homeSeen\(\)/);
    }
  });

  it('the wiring hands each one the world model', () => {
    const chat = sources(new URL('chat/', SRC), 'chat/');
    const text = (rel: string): string => chat.find((x) => x.rel === rel)!.text;
    const view = /view: \{ position: .*isLoaded: \(cx, cz\) => world\.isLoaded\(cx, cz\) \}/;
    expect(text('chat/commands-milk.ts')).toMatch(view);
    expect(text('chat/commands-food.ts')).toMatch(view);
    expect(text('chat/commands-home.ts')).toMatch(/homeSeen: \(\) => blocksSeen\(\{ position: .*isLoaded: \(cx, cz\) => world\.isLoaded\(cx, cz\) \}/);
  });
});
