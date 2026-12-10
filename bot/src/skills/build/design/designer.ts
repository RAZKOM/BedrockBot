// One `!design` from the request to a checked design (docs/dev/design.md "Rounds", decision 0170): the call, the
// answer parsed (a preset or a new structure, and the site work), placed at the site and checked; a failed check goes
// back to the model with its errors, at most REPAIR_ROUNDS times. A refusal, an answer cut at its token limit or a
// failed call ends it at once (no repair round on a cut answer: its JSON is not whole). Every call's cost is counted as
// it comes (`spent`), whatever the end.
import { silentLogger, type Logger } from '../../../log.ts';
import { DesignApiError, type ApiMessage, type DesignCall, type DesignRequest } from './api.ts';
import { DESIGN_LIMITS, parseAnswer, placeAnswer, type DesignAnswer, type DesignLimits, type PlacedDesign } from './answer.ts';
import type { CheckResult } from './check.ts';
import { repairText } from './prompt.ts';
import type { Preset } from './presets.ts';

/** Repair rounds after the first answer at most. */
export const REPAIR_ROUNDS = 2;
/** Errors a repair round sends at most. */
const REPAIR_ERRORS = 25;

export interface DesignerDeps {
  call: (r: DesignRequest) => Promise<DesignCall>;
  /** Check a placed answer (check.ts checkDesign with the site and the bill). */
  check: (p: PlacedDesign) => CheckResult;
  /** The system block (prompt.ts designSystem: the rules, the presets, the examples). */
  system: string;
  /** The presets a structure may name. */
  presets: ReadonlyMap<string, Preset>;
  /** The site frame's world cell of x 0, y 0, z 0 (site.ts SiteSlice.origin). */
  origin: { x: number; y: number; z: number };
  /** A call's cost as it comes (the month's spend). */
  spent: (usd: number) => void;
  /** Before each repair round: false stops it (the month's budget ran out). */
  mayCall?: () => boolean;
  /** Before each call: its round (0 the first; decision 0170 addendum: the panel's progress line). */
  onRound?: (round: number) => void;
  /** How large the answer may be (decision 0170 addendum 2: a bridge's strip is longer than a site). */
  limits?: DesignLimits;
  model: string;
  effort: string;
  maxTokens: number;
  timeoutMs: number;
  log?: Logger;
}

export type DesignOutcome =
  | { kind: 'ok'; answer: DesignAnswer; placed: PlacedDesign; result: CheckResult; usd: number; estimated: boolean; calls: number; model: string; fallback?: string; repairs: number }
  | { kind: 'failed'; errors: string[]; usd: number; estimated: boolean; calls: number; model: string; fallback?: string; why?: string }
  | { kind: 'refused'; category: string | null; usd: number; estimated: boolean; calls: number; model: string; fallback?: string }
  | { kind: 'cut'; usd: number; estimated: boolean; calls: number; model: string; maxTokens: number }
  | { kind: 'error'; message: string; usd: number; estimated: boolean; calls: number; model: string };

/** Ask for a design: `materials` is the cached user block, `request` the site and the words. */
export async function runDesigner(materials: string, request: string, d: DesignerDeps): Promise<DesignOutcome> {
  const log = d.log ?? silentLogger;
  const messages: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: materials, cache_control: { type: 'ephemeral' } }, { type: 'text', text: request }] }];
  let usd = 0;
  let estimated = false;
  let calls = 0;
  let model = d.model;
  let fallback: string | undefined;
  let errors: string[] = [];
  for (let round = 0; round <= REPAIR_ROUNDS; round++) {
    if (round > 0 && d.mayCall && !d.mayCall()) return { kind: 'failed', errors, usd, estimated, calls, model, ...(fallback ? { fallback } : {}), why: "the month's design budget ran out before a repair round" };
    let c: DesignCall;
    d.onRound?.(round);
    try {
      calls++;
      c = await d.call({ model: d.model, effort: d.effort, maxTokens: d.maxTokens, timeoutMs: d.timeoutMs, system: d.system, messages });
    } catch (e) {
      const spent = e instanceof DesignApiError ? e.usd : 0;
      usd += spent;
      if (spent > 0) d.spent(spent);
      return { kind: 'error', message: e instanceof Error ? e.message : String(e), usd, estimated, calls, model };
    }
    usd += c.usd;
    estimated ||= c.estimated;
    model = c.model;
    if (c.fallback) fallback = c.fallback;
    d.spent(c.usd);
    if (c.stop === 'refusal') return { kind: 'refused', category: c.refusal?.category ?? null, usd, estimated, calls, model, ...(fallback ? { fallback } : {}) };
    if (c.stop === 'max_tokens') return { kind: 'cut', usd, estimated, calls, model, maxTokens: d.maxTokens };
    const parsed = parseAnswer(c.text, d.limits ?? DESIGN_LIMITS);
    if (parsed.ok) {
      const placed = placeAnswer(parsed.answer, d.origin, d.presets, d.limits ?? DESIGN_LIMITS);
      if (placed.ok) {
        const result = d.check(placed.placed);
        if (result.errors.length === 0) return { kind: 'ok', answer: parsed.answer, placed: placed.placed, result, usd, estimated, calls, model, ...(fallback ? { fallback } : {}), repairs: round };
        errors = result.errors;
      } else errors = placed.errors;
    } else errors = parsed.errors;
    log.info(`design: round ${round + 1}: ${errors.length} problem${errors.length === 1 ? '' : 's'}: ${errors.slice(0, 5).join(' | ')}`);
    if (round === REPAIR_ROUNDS) break;
    // (the answer back as the assistant's turn, its thinking left out: an append-only history)
    messages.push({ role: 'assistant', content: c.text.trim() || '{}' });
    messages.push({ role: 'user', content: repairText(errors.slice(0, REPAIR_ERRORS)) });
  }
  return { kind: 'failed', errors, usd, estimated, calls, model, ...(fallback ? { fallback } : {}) };
}
