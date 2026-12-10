// One `!design` from the request to a checked design (docs/dev/design.md "Rounds", decision 0170): the call, the
// answer parsed (a preset or a new structure, and the site work), placed at the site and checked; a failed check goes
// back to the model with its errors, at most REPAIR_ROUNDS times. A refusal, an answer cut at its token limit or a
// failed call ends it at once (no repair round on a cut answer: its JSON is not whole). Every call's cost is counted as
// it comes (`spent`), whatever the end. The first round asks the job's model, a repair round the repair model
// (decision 0170 addendum 3: `design.models.repair`).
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
  /** A call's cost as it comes (the month's spend), with the model that answered it. */
  spent: (usd: number, model: string) => void;
  /** Before each repair round: false stops it (the month's budget ran out). */
  mayCall?: () => boolean;
  /** Before each call: its round (0 the first; decision 0170 addendum: the panel's progress line). */
  onRound?: (round: number) => void;
  /** How large the answer may be (decision 0170 addendum 2: a bridge's strip is longer than a site). */
  limits?: DesignLimits;
  /** The first round's model (the job's). */
  model: string;
  /** A repair round's model (default: `model`). */
  repairModel?: string;
  effort: string;
  maxTokens: number;
  timeoutMs: number;
  log?: Logger;
}

/** What every outcome carries: the cost, the calls, and the model of each call (the one that answered it). */
interface Spent {
  usd: number;
  estimated: boolean;
  calls: number;
  /** The model that answered (the last call's), for the saved file. */
  model: string;
  /** Each call's model in order (a fallback's served-by model when one ran). */
  models: string[];
}

export type DesignOutcome =
  | ({ kind: 'ok'; answer: DesignAnswer; placed: PlacedDesign; result: CheckResult; fallback?: string; repairs: number } & Spent)
  | ({ kind: 'failed'; errors: string[]; fallback?: string; why?: string } & Spent)
  | ({ kind: 'refused'; category: string | null; fallback?: string } & Spent)
  | ({ kind: 'cut'; maxTokens: number } & Spent)
  | ({ kind: 'error'; message: string } & Spent);

/** Ask for a design: `materials` is the cached user block, `request` the site and the words. */
export async function runDesigner(materials: string, request: string, d: DesignerDeps): Promise<DesignOutcome> {
  const log = d.log ?? silentLogger;
  const messages: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: materials, cache_control: { type: 'ephemeral' } }, { type: 'text', text: request }] }];
  let usd = 0;
  let estimated = false;
  let model = d.model;
  const models: string[] = [];
  let fallback: string | undefined;
  let errors: string[] = [];
  const spent = (): Spent => ({ usd, estimated, calls: models.length, model, models: [...models] });
  for (let round = 0; round <= REPAIR_ROUNDS; round++) {
    if (round > 0 && d.mayCall && !d.mayCall()) return { kind: 'failed', errors, ...spent(), ...(fallback ? { fallback } : {}), why: "the month's design budget ran out before a repair round" };
    const asked = round > 0 ? (d.repairModel ?? d.model) : d.model;
    let c: DesignCall;
    d.onRound?.(round);
    try {
      models.push(asked);
      c = await d.call({ model: asked, effort: d.effort, maxTokens: d.maxTokens, timeoutMs: d.timeoutMs, system: d.system, messages });
    } catch (e) {
      const cost = e instanceof DesignApiError ? e.usd : 0;
      usd += cost;
      if (cost > 0) d.spent(cost, asked);
      return { kind: 'error', message: e instanceof Error ? e.message : String(e), ...spent(), model: asked };
    }
    usd += c.usd;
    estimated ||= c.estimated;
    model = c.fallback ?? c.model;
    models[models.length - 1] = model;
    if (c.fallback) fallback = c.fallback;
    d.spent(c.usd, model);
    if (c.stop === 'refusal') return { kind: 'refused', category: c.refusal?.category ?? null, ...spent(), ...(fallback ? { fallback } : {}) };
    if (c.stop === 'max_tokens') return { kind: 'cut', ...spent(), maxTokens: d.maxTokens };
    const parsed = parseAnswer(c.text, d.limits ?? DESIGN_LIMITS);
    if (parsed.ok) {
      const placed = placeAnswer(parsed.answer, d.origin, d.presets, d.limits ?? DESIGN_LIMITS);
      if (placed.ok) {
        const result = d.check(placed.placed);
        if (result.errors.length === 0) return { kind: 'ok', answer: parsed.answer, placed: placed.placed, result, ...spent(), ...(fallback ? { fallback } : {}), repairs: round };
        errors = result.errors;
      } else errors = placed.errors;
    } else errors = parsed.errors;
    log.info(`design: round ${round + 1} (${model}): ${errors.length} problem${errors.length === 1 ? '' : 's'}: ${errors.slice(0, 5).join(' | ')}`);
    if (round === REPAIR_ROUNDS) break;
    // (the answer back as the assistant's turn, its thinking left out: an append-only history; any model reads it)
    messages.push({ role: 'assistant', content: c.text.trim() || '{}' });
    messages.push({ role: 'user', content: repairText(errors.slice(0, REPAIR_ERRORS)) });
  }
  return { kind: 'failed', errors, ...spent(), ...(fallback ? { fallback } : {}) };
}
