// Decision 0163, docs/dev/enchanting-brewing.md "The stand": one round at a brewing stand over the protocol. Measured on
// BDS 1.26.60.6 (bds-craft, test/e2e/enchant-brew.test.ts `EB_PROBE=brew`):
//
//   open     the chest click on the stand -> container_set_data for the window (property 0 the brew time, 1 the fuel
//            left, 2 the fuel the last powder gave), then container_open window_type 'brewing_stand' and an
//            inventory_content of 5 slots: 0 the ingredient, 1..3 the bottles, 4 the fuel
//   fuel     a `place` of blaze powder into brewing_fuel slot 4; into an empty tank the stand burns it at once (slot 4
//            empties, property 1 and 2 go to 20): one powder is 20 brews, and the fuel stays in the stand for the next
//   bottles  one request of `place` actions into brewing_result slots 1..3 (each bottle its own place)
//   brew     a `place` of one ingredient into brewing_input slot 0; the brew time (property 0) goes 400 -> 0 in 20 s, then
//            the bottles change in place (inventory_slot of the window: potion:0 -> potion:4, new stack ids) and the
//            ingredient is gone. An ingredient the bottles do not take never starts the brew time
//   take     a `place` from brewing_result into an empty player slot (status 50 into a full one: potions do not stack)
//   close    the stand keeps what it holds when the screen closes (unlike the enchanting table), so a round stopped
//            midway takes its bottles back before it closes or leaves them in the stand
//
// Request ids from -700001 down (skills/items/anvil-use.ts lists the ranges).
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { closeScreen, openScreen, resyncInventory, type ScreenDeps } from '../enchant/enchanter.ts';
import { anvilDistance, AnvilRequests } from '../items/anvil-use.ts';
import { wireItemOf } from '../place/place.ts';
import { inventorySlot, isOk, slotInfo } from '../survival/screen.ts';
import { BLAZE_POWDER, BREW_TICKS, BREWING_STAND, FUEL_STEPS, potionText, STAND_BOTTLES, type BrewStep } from './recipes.ts';

/** The stand is used from this far (eye to the block). */
export const STAND_REACH = 4.5;
const INPUT = 'brewing_input';
const RESULT = 'brewing_result';
const FUEL = 'brewing_fuel';
const W_INPUT = 0;
const W_FUEL = 4;
const P_BREW_TIME = 0;
const P_FUEL = 1;
/** Ticks a brew must show its brew time after the ingredient goes in, else the stand does not take it. */
const START_TICKS = 40;
/** Ticks a step is waited for at most (the 400 of the brew and 10 s of slack). */
const STEP_TICKS = BREW_TICKS + 200;

export type BrewFail = 'no_stand' | 'out_of_reach' | 'open_failed' | 'stand_busy' | 'no_fuel' | 'no_bottles' | 'no_ingredient' | 'refused' | 'not_brewing' | 'timeout' | 'cancelled';

export interface RoundOutcome {
  ok: boolean;
  reason?: BrewFail;
  why?: string;
  /** Steps the bottles went through. */
  steps: number;
  /** Bottles of the round's last step's product now carried. */
  made: number;
  /** What the stand still holds that the bot put in (lost to it: it could not take it back). */
  left?: string;
  /** Brews the stand's fuel has left after the round. */
  fuel?: number;
  ms: number;
}

const sameItem = (a: ItemStack | null | undefined, item: string, aux: number): boolean => !!a && a.name === item && a.metadata === aux && a.count > 0;
const plain = (s: ItemStack | null | undefined): boolean => (s?.enchants?.length ?? 0) === 0;

/** `n` of a thing in words: `1 stick`, `4 sticks`, `2 healing potions`, `3 blaze powder`. */
function countWords(n: number, what: string): string {
  if (n === 1) return `1 ${what}`;
  if (/(potion|bottle)$/.test(what)) return `${n} ${what}s`;
  return `${n} ${/(s|dust|powder|sugar|redstone|glowstone|gunpowder)$/.test(what) ? what : `${what}s`}`;
}

/** What a stand holds, the same things counted together (`4 sticks`, `1 healing potion, 2 sugar`), and how many in all. */
export function holdsWords(items: readonly ItemStack[]): { text: string; n: number } {
  const counts = new Map<string, number>();
  for (const s of items) {
    const what = s.name === 'potion' || s.name === 'splash_potion' ? potionText({ item: s.name, aux: s.metadata }) : s.name.replace(/^minecraft:/, '').replace(/_/g, ' ');
    counts.set(what, (counts.get(what) ?? 0) + s.count);
  }
  let n = 0;
  for (const v of counts.values()) n += v;
  return { text: [...counts].map(([w, c]) => countWords(c, w)).join(', '), n };
}

/** Player slots (0..35) holding `item:aux`, never an enchanted stack. */
export function slotsOf(slots: readonly (ItemStack | null)[], item: string, aux?: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (s?.name === item && s.count > 0 && (aux === undefined || s.metadata === aux) && plain(s)) out.push(i);
  }
  return out;
}

export class Brewer {
  private readonly d: ScreenDeps;
  private readonly log: Logger;
  readonly req: AnvilRequests;
  /** The last brew time and fuel seen by window: property -> value. */
  private readonly data = new Map<number, Map<number, number>>();
  private readonly offData: () => void;
  /** The fuel left in the stands seen (`x y z` -> brews), for the plan before the next walk. */
  readonly fuelAt = new Map<string, number>();
  readonly stats = { rounds: 0, steps: 0, refused: 0 };
  /** A request of this round was refused (its prediction rolled back): the model may differ from the server. */
  private doubt = false;
  /** What the round does now (the job's line). */
  phase = 'idle';

  constructor(d: ScreenDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.req = new AnvilRequests(d.source, (n) => d.loop.waitTicks(n), -700001);
    this.offData = d.source.on('container_set_data', (p) => {
      const q = p as { window_id?: number; property?: number; value?: number };
      if (typeof q.window_id !== 'number' || typeof q.property !== 'number' || typeof q.value !== 'number') return;
      let m = this.data.get(q.window_id);
      if (!m) this.data.set(q.window_id, (m = new Map<number, number>()));
      m.set(q.property, q.value);
    });
  }

  dispose(): void {
    this.offData();
    this.req.dispose();
  }

  /** The fuel the stand at `at` had when last seen (brews), or undefined. */
  fuelKnown(at: Vec3): number | undefined {
    return this.fuelAt.get(`${at.x} ${at.y} ${at.z}`);
  }

  /**
   * One round: up to 3 bottles of steps[0].from through every step at the stand at `at` (the bot within STAND_REACH),
   * the screen open throughout. What the bot put in comes back out before the screen closes, done or not.
   */
  async round(at: Vec3, steps: readonly BrewStep[], bottles: number, cancelled: () => boolean, onStep?: (done: number) => void): Promise<RoundOutcome> {
    const t0 = Date.now();
    const { world } = this.d;
    const inv = world.inventory;
    const out: RoundOutcome = { ok: false, steps: 0, made: 0, ms: 0 };
    // the same object throughout: the take-back after a return still writes what was made into it
    const end = (o: Partial<RoundOutcome>): RoundOutcome => Object.assign(out, o, { ms: Date.now() - t0 });
    if (world.blockAt(at)?.name !== BREWING_STAND) return end({ reason: 'no_stand' });
    if (anvilDistance(this.d.loop.state.pos, at) > STAND_REACH) return end({ reason: 'out_of_reach' });
    const first = steps[0];
    if (!first) return end({ ok: true });
    const from = slotsOf(inv.slots, first.from.item, first.from.aux).slice(0, Math.min(bottles, STAND_BOTTLES));
    if (from.length === 0) return end({ reason: 'no_bottles', why: `no ${potionText(first.from)} carried` });
    this.phase = 'opening the brewing stand';
    const w = await openScreen(this.d, at, 'brew');
    if (!w) return end({ reason: 'open_failed' });
    this.stats.rounds++;
    this.doubt = false;
    const unknown0 = this.d.containers.stats?.unknownSlots ?? 0;
    for (let i = 0; i < 10 && !inv.window(w.id); i++) await this.d.loop.waitTicks(1);
    const win = (): readonly (ItemStack | null)[] => inv.window(w.id)?.slots ?? [];
    const prop = (k: number): number | undefined => this.data.get(w.id)?.get(k);
    const key = `${at.x} ${at.y} ${at.z}`;
    /** Window slots the bot filled (their contents are its to take back). */
    const ours = new Set<number>();
    let left: string[];
    try {
      const busy = [0, 1, 2, 3].map((k) => win()[k]).filter((s): s is ItemStack => !!s && s.count > 0);
      if (busy.length > 0) {
        const h = holdsWords(busy);
        return end({ reason: 'stand_busy', why: `the brewing stand at ${key} holds ${h.text} already: take ${h.n === 1 ? 'it' : 'them'} out first` });
      }
      // the fuel: what the tank has, and blaze powder lying in the fuel slot
      const tank = (): number => (prop(P_FUEL) ?? 0) + FUEL_STEPS * (win()[W_FUEL]?.name === BLAZE_POWDER ? win()[W_FUEL]!.count : 0);
      if (tank() < steps.length) {
        const pow = slotsOf(inv.slots, BLAZE_POWDER);
        // strength's ingredient is blaze powder too: one for the fuel, and the steps' own
        const needForSteps = steps.filter((s) => s.ingredient === BLAZE_POWDER).length;
        const have = pow.reduce((n, s) => n + inv.slots[s]!.count, 0);
        if (pow.length === 0 || have < needForSteps + 1) return end({ reason: 'no_fuel', why: `the brewing stand has fuel for ${prop(P_FUEL) ?? 0} brews and I carry no blaze powder to spare for it`, fuel: prop(P_FUEL) ?? 0 });
        this.phase = 'fuelling the brewing stand';
        const s = pow[0]!;
        const st = inv.slots[s]!;
        const raw = inv.rawItem(0, s);
        const before = win()[W_FUEL] ?? null;
        const beforeRaw = inv.rawItem(w.id, W_FUEL);
        // the model first, so the response finds each slot it names
        inv.setItem(0, s, st.count > 1 ? { ...st, count: st.count - 1 } : null, raw);
        inv.setItem(w.id, W_FUEL, before ? { ...before, count: before.count + 1 } : { ...st, count: 1 }, before ? beforeRaw : raw);
        const r = await this.req.send([{ type_id: 'place', legacy_type_id: 1, count: 1, source: inventorySlot(s, st.stackId), destination: slotInfo(FUEL, W_FUEL, before?.stackId ?? 0) }]);
        if (!isOk(r)) {
          inv.setItem(0, s, st, raw);
          inv.setItem(w.id, W_FUEL, before, beforeRaw);
          this.doubt = true;
          return end({ reason: 'refused', why: `the brewing stand refused the blaze powder (status ${String(r.status)})` });
        }
        // into an empty tank it burns at once (the tank fills, and the server's inventory_slot empties the slot); else it waits there
        for (let i = 0; i < 10 && (prop(P_FUEL) ?? 0) < steps.length; i++) await this.d.loop.waitTicks(1);
        if (win()[W_FUEL]?.name === BLAZE_POWDER) ours.add(W_FUEL);
      }
      // the bottles
      this.phase = `putting ${from.length} ${potionText(first.from)}${from.length === 1 ? '' : 's'} in`;
      const actions = from.map((s, j) => ({ type_id: 'place', legacy_type_id: 1, count: 1, source: inventorySlot(s, inv.slots[s]!.stackId), destination: slotInfo(RESULT, j + 1, 0) }));
      const raws = from.map((s) => ({ it: inv.slots[s]!, raw: inv.rawItem(0, s) }));
      from.forEach((s, j) => {
        inv.setItem(0, s, null);
        inv.setItem(w.id, j + 1, raws[j]!.it, raws[j]!.raw);
      });
      const rb = await this.req.send(actions);
      if (!isOk(rb)) {
        from.forEach((s, j) => {
          inv.setItem(0, s, raws[j]!.it, raws[j]!.raw);
          inv.setItem(w.id, j + 1, null);
        });
        this.doubt = true;
        return end({ reason: 'refused', why: `the brewing stand refused the bottles (status ${String(rb.status)})` });
      }
      from.forEach((_s, j) => ours.add(j + 1));
      const k = from.length;
      // the steps
      for (const step of steps) {
        if (cancelled()) return end({ reason: 'cancelled' });
        const src = slotsOf(inv.slots, step.ingredient)[0];
        if (src === undefined) return end({ reason: 'no_ingredient', why: `no ${step.ingredient} carried for the ${potionText(step.to)}` });
        this.phase = `brewing ${potionText(step.to)} with ${step.ingredient}`;
        const st = inv.slots[src]!;
        const raw = inv.rawItem(0, src);
        inv.setItem(0, src, st.count > 1 ? { ...st, count: st.count - 1 } : null, raw);
        inv.setItem(w.id, W_INPUT, { ...st, count: 1 }, raw);
        const ri = await this.req.send([{ type_id: 'place', legacy_type_id: 1, count: 1, source: inventorySlot(src, st.stackId), destination: slotInfo(INPUT, W_INPUT, 0) }]);
        if (!isOk(ri)) {
          inv.setItem(0, src, st, raw);
          inv.setItem(w.id, W_INPUT, null);
          this.doubt = true;
          return end({ reason: 'refused', why: `the brewing stand refused the ${step.ingredient} (status ${String(ri.status)})` });
        }
        ours.add(W_INPUT);
        const doneStep = (): boolean => [...Array(k).keys()].every((j) => sameItem(win()[j + 1], step.to.item, step.to.aux));
        let started = false;
        let i = 0;
        for (; i < STEP_TICKS && !doneStep(); i++) {
          if (cancelled()) return end({ reason: 'cancelled' });
          if ((prop(P_BREW_TIME) ?? 0) > 0) started = true;
          if (!started && i >= START_TICKS) return end({ reason: 'not_brewing', why: `the brewing stand does not brew ${step.ingredient} into these bottles` });
          await this.d.loop.waitTicks(1);
        }
        if (!doneStep()) return end({ reason: 'timeout', why: `the ${potionText(step.to)} did not come in ${Math.round(STEP_TICKS / 20)} s` });
        // the ingredient is used up by the brew
        if (!win()[W_INPUT]) ours.delete(W_INPUT);
        out.steps++;
        this.stats.steps++;
        onStep?.(out.steps);
      }
      out.ok = true;
      return end({});
    } finally {
      this.phase = 'taking the bottles back';
      left = await this.takeBack(w.id, ours);
      const fuel = prop(P_FUEL);
      if (fuel !== undefined) this.fuelAt.set(key, fuel + FUEL_STEPS * (win()[W_FUEL]?.name === BLAZE_POWDER ? win()[W_FUEL]!.count : 0));
      await closeScreen(this.d, w.id, w.type);
      // the brewed bottles came into the window's model by the server's own inventory_slot (their new kind, stack ids
      // and wire items) and back by the take-back above: the whole inventory is asked for only when a request was
      // refused or a response named a slot the model did not expect
      if (this.doubt || (this.d.containers.stats?.unknownSlots ?? 0) > unknown0) await resyncInventory(this.d, 'the brewed bottles');
      for (let s = 0; s < 9; s++) this.d.hotbar?.noteRaw?.(s, wireItemOf(inv.slots[s], inv.rawItem(0, s)));
      const last = steps[out.steps - 1];
      out.made = last ? slotsOf(inv.slots, last.to.item, last.to.aux).length : 0;
      if (left.length) out.left = left.join(', ');
      const f = this.fuelAt.get(key);
      if (f !== undefined) out.fuel = f;
      out.ms = Date.now() - t0;
      this.phase = 'idle';
      if (left.length) this.log.warn(`brew: left in the stand at ${key}: ${left.join(', ')}`);
    }
  }

  /** The window slots the bot filled back into empty player slots (each bottle its own: potions do not stack). */
  private async takeBack(window: number, ours: ReadonlySet<number>): Promise<string[]> {
    const inv = this.d.world.inventory;
    const stayed: string[] = [];
    const container = (k: number): string => (k === W_INPUT ? INPUT : k === W_FUEL ? FUEL : RESULT);
    for (const k of [...ours].sort((a, b) => b - a)) {
      const it = inv.window(window)?.slots[k];
      if (!it || it.count <= 0) continue;
      let to = -1;
      for (let i = 0; i < 36 && to < 0; i++) if (!inv.slots[i]) to = i;
      const what = it.name === 'potion' || it.name === 'splash_potion' ? potionText({ item: it.name, aux: it.metadata }) : `${it.count} ${it.name}`;
      if (to < 0) {
        stayed.push(what);
        continue;
      }
      const raw: ItemV4 | undefined = inv.rawItem(window, k);
      // the model first, so the response finds the player slot it names (the brewed bottle's wire item goes with it)
      inv.setItem(window, k, null);
      inv.setItem(0, to, { ...it }, raw);
      const r = await this.req.send([{ type_id: 'place', legacy_type_id: 1, count: it.count, source: slotInfo(container(k), k, it.stackId), destination: inventorySlot(to, undefined) }]);
      if (!isOk(r)) {
        inv.setItem(0, to, null);
        inv.setItem(window, k, it, raw);
        this.doubt = true;
        this.log.warn(`brew: taking ${what} back out of the stand refused (${String(r.status)})`);
        stayed.push(what);
      }
    }
    return stayed;
  }
}
