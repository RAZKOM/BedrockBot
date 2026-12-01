// The world's game rules as the server sends them (decision 0165 "Addendum: keepinventory"): `start_game.gamerules` at
// the join, `game_rules_changed` when an operator changes one (BDS 1.26.60 also sends the whole list once after the
// join). Each rule is `{ name, editable, type: 'bool' | 'int' | 'float', value }`; the names are matched in any case
// (`keepInventory`, `keepinventory`). A rule the server has not sent is unknown (undefined), never a guessed default.
//
//   const rules = gameRulesOf(conn); // one store a connection; subscribe before the join (the afk task's registrations)
//   rules.bool('keepInventory')     // true | false | undefined
import type { PacketSource } from './types.ts';

/** What the store listens on (a connection, or a fake in the tests). */
export type RuleSource = Pick<PacketSource, 'on'>;

export type GameRuleValue = boolean | number;

export class GameRules {
  private readonly rules = new Map<string, GameRuleValue>();
  private readonly offs: (() => void)[] = [];
  /** Updates received (start_game and game_rules_changed). */
  updates = 0;

  constructor(source: RuleSource) {
    this.offs.push(
      source.on('start_game', (p) => {
        this.rules.clear(); // a new session (or another world) says all of them again
        this.apply((p as { gamerules?: unknown }).gamerules);
      }),
      source.on('game_rules_changed', (p) => this.apply((p as { rules?: unknown }).rules)),
    );
  }

  dispose(): void {
    for (const o of this.offs.splice(0)) o();
  }

  private apply(list: unknown): void {
    if (!Array.isArray(list)) return;
    this.updates++;
    for (const r of list as { name?: unknown; value?: unknown }[]) {
      if (typeof r?.name !== 'string') continue;
      if (typeof r.value === 'boolean' || (typeof r.value === 'number' && Number.isFinite(r.value))) this.rules.set(r.name.toLowerCase(), r.value);
    }
  }

  /** The rule's value, undefined while the server has not said it. */
  get(name: string): GameRuleValue | undefined {
    return this.rules.get(name.toLowerCase());
  }

  /** A true/false rule: undefined while unknown (or when the server sent a number for it). */
  bool(name: string): boolean | undefined {
    const v = this.get(name);
    return typeof v === 'boolean' ? v : undefined;
  }
}

const stores = new WeakMap<object, GameRules>();

/** The one store of `source` (a connection), made on the first call: call it before the join to hear start_game. */
export function gameRulesOf(source: RuleSource): GameRules {
  let s = stores.get(source);
  if (!s) stores.set(source, (s = new GameRules(source)));
  return s;
}

/** Does the world keep inventories at a death (`keepInventory`)? Undefined while the server has not said. */
export function keepsInventory(source: RuleSource): boolean | undefined {
  return gameRulesOf(source).bool('keepInventory');
}
