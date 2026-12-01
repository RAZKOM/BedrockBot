// The bot's own status effects, from the server's `mob_effect` packets for its runtime id (docs/movement.md "Effects"),
// on the input ticks they apply to, and the ones that change movement as the movement model reads them.
//
// Measured on BDS 1.26.60.6 (bds-hard, test/e2e/fall-effects.test.ts, decision 0003 "Addendum: effects"): `mob_effect.tick`
// is the input the packet follows: an effect added with tick t and a duration of d ticks moves the body from input t + 1
// through input t + d, and its `remove` comes with tick t + d (40 of 40 ticks of a 2 s Slow Falling, 60 of 60 of a 3 s
// Levitation). A packet with tick 0 is tied to no input: it applies from the next one.

/** Bedrock's effect ids (mob_effect effect_id) of the effects the movement model reads. */
export const EFFECT = Object.freeze({ speed: 1, slowness: 2, jumpBoost: 8, levitation: 24, slowFalling: 27 });

/**
 * The movement effects on one input, each by its amplifier (0 = level I); absent = not on. A field of `MoveCommand`, so the
 * history keeps what each input was simulated with and a replay reproduces it.
 */
export interface MoveEffects {
  speed?: number;
  slowness?: number;
  jumpBoost?: number;
  levitation?: number;
  slowFalling?: number;
}

/** One effect on the inputs `from` through `until` (inclusive; undefined: until a remove says otherwise). */
export interface EffectSpan {
  id: number;
  amplifier: number;
  from: bigint;
  until: bigint | undefined;
}

/** `mob_effect` as minecraft-data 1.26.60 reads it (event_id add / update / remove, or 1 / 2 / 3). */
export interface MobEffectPacket {
  runtime_entity_id: bigint | number;
  event_id: string | number;
  effect_id: number;
  amplifier?: number;
  duration?: number;
  tick?: bigint | number;
}

const isRemove = (e: string | number): boolean => e === 'remove' || e === 3;

/** The effects on the bot by input tick: fed with its own `mob_effect` packets, cleared on a respawn or a new spawn. */
export class EffectTracker {
  private spans: EffectSpan[] = [];

  /**
   * Take one `mob_effect` packet for the bot (the caller checks the runtime id). `now`: the last input sent (the
   * input a packet with tick 0 follows). Returns the last input the change leaves as it was (the inputs after it
   * move differently), or undefined for a packet that changes nothing.
   */
  apply(p: MobEffectPacket, now: bigint): bigint | undefined {
    if (typeof p.effect_id !== 'number') return undefined;
    let t: bigint;
    try {
      t = BigInt(p.tick ?? 0);
    } catch {
      t = 0n;
    }
    if (t <= 0n) t = now;
    const id = p.effect_id;
    // the span this packet replaces or ends: the one that holds input t + 1
    for (const s of this.spans) {
      if (s.id !== id || (s.until !== undefined && s.until <= t)) continue;
      s.until = t;
    }
    this.spans = this.spans.filter((s) => s.until === undefined || s.until >= s.from);
    if (!isRemove(p.event_id)) {
      const d = typeof p.duration === 'number' ? p.duration : 0;
      this.spans.push({ id, amplifier: typeof p.amplifier === 'number' ? Math.max(0, p.amplifier) : 0, from: t + 1n, until: d > 0 ? t + BigInt(d) : undefined });
    }
    return t;
  }

  /** No effects (a respawn: the server clears them; a new spawn: the tick clock starts again). */
  clear(): void {
    this.spans = [];
  }

  /** Forget the spans that ended before input `tick` (older than any input a replay re-simulates). */
  prune(tick: bigint): void {
    this.spans = this.spans.filter((s) => s.until === undefined || s.until >= tick);
  }

  /** The effect `id` on input `tick`, undefined when it is not on. */
  get(id: number, tick: bigint): EffectSpan | undefined {
    for (let i = this.spans.length - 1; i >= 0; i--) {
      const s = this.spans[i]!;
      if (s.id === id && s.from <= tick && (s.until === undefined || tick <= s.until)) return s;
    }
    return undefined;
  }

  /** Inputs from `tick` on that effect `id` still lasts, counting `tick` (0: not on; Infinity: no end known). */
  ticksLeft(id: number, tick: bigint): number {
    const s = this.get(id, tick);
    if (!s) return 0;
    return s.until === undefined ? Infinity : Number(s.until - tick) + 1;
  }

  /** Every effect on input `tick`. */
  activeAt(tick: bigint): EffectSpan[] {
    return this.spans.filter((s) => s.from <= tick && (s.until === undefined || tick <= s.until));
  }

  /** The movement effects on input `tick`, undefined when none is on. */
  moveAt(tick: bigint): MoveEffects | undefined {
    let out: MoveEffects | undefined;
    for (const [key, id] of MOVE_KEYS) {
      const s = this.get(id, tick);
      if (s) (out ??= {})[key] = s.amplifier;
    }
    return out;
  }
}

const MOVE_KEYS: readonly [keyof MoveEffects, number][] = [
  ['speed', EFFECT.speed],
  ['slowness', EFFECT.slowness],
  ['jumpBoost', EFFECT.jumpBoost],
  ['levitation', EFFECT.levitation],
  ['slowFalling', EFFECT.slowFalling],
];

/** Two inputs' movement effects are the same. */
export function sameMoveEffects(a: MoveEffects | undefined, b: MoveEffects | undefined): boolean {
  for (const [key] of MOVE_KEYS) if (a?.[key] !== b?.[key]) return false;
  return true;
}

/**
 * The walking speed factor of Speed and Slowness, as the server's `minecraft:movement` attribute shows it (0.1 x this; a
 * sprint x 1.3 on top): Speed x (1 + 0.2 per level), Slowness x (1 - 0.15 per level), never below 0. Measured: Speed II
 * 0.14, Slowness II 0.07, Speed II sprinting 0.182.
 */
export function walkFactor(fx: MoveEffects | undefined): number {
  if (!fx || (fx.speed === undefined && fx.slowness === undefined)) return 1;
  const up = fx.speed === undefined ? 1 : 1 + 0.2 * (fx.speed + 1);
  const down = fx.slowness === undefined ? 1 : 1 - 0.15 * (fx.slowness + 1);
  return Math.max(0, up * down);
}
