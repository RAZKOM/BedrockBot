// The `design` block of config.json (docs/build.md "Design", decision 0170): the model each design job asks, its
// effort, how long a call may take, the answer's token limit and the month's budget. Everything optional; the defaults
// below. config/resolve.ts puts the resolved block into the task's values under DESIGN_VALUE_KEY.
import { z } from 'zod';
import { DESIGN_MODELS, type DesignModel } from './api.ts';

/**
 * The jobs a design call does (decision 0170 addendum 3), each with its own model:
 *   draw    a new design from the owner's words (`!design <words>`)
 *   fit     a preset placed into the real ground and changed as asked (`!design from <preset>`)
 *   bridge  the words on a bridge the bot drew (`!design bridge ... <words>`)
 *   change  the next version of a design (`!design change`)
 *   repair  a round after the checks refused an answer (any job's second and third rounds)
 */
export const DESIGN_JOBS = ['draw', 'fit', 'bridge', 'change', 'repair'] as const;
export type DesignJob = (typeof DESIGN_JOBS)[number];

/**
 * The model of each job when the config names none (docs/dev/design.md "Measured", decision 0170 addendum 3): `draw`
 * stays on Fable 5.2 for the look, by the owner's word; the others are the cheapest model measured to pass the checks
 * with answers as good as Fable's.
 */
export const DESIGN_JOB_MODELS: Readonly<Record<DesignJob, DesignModel>> = {
  draw: 'claude-fable-5-2',
  fit: 'claude-sonnet-5-5',
  bridge: 'claude-opus-5-5',
  change: 'claude-opus-5-5',
  repair: 'claude-sonnet-5-5',
};
/** Its thinking effort (output_config.effort): high is Fable's own default; xhigh only once measured better. */
export const DESIGN_EFFORT = 'high';
/**
 * decision 0170 addendum 5: the effort of a call on a large site (over 64 across: a castle, a cathedral, a town). At
 * high, Fable 5.2 thought a castle's whole 64 000 tokens away (693 s, $2.78) and wrote no answer; at medium it drew
 * one in 268 s.
 */
export const DESIGN_LARGE_EFFORT = 'medium';
/** One design call (the stream from the first byte to the last) may take this long. */
export const DESIGN_TIMEOUT_MS = 600_000;
/** The answer's token limit (thinking and text together). */
export const DESIGN_MAX_TOKENS = 64_000;
/** The month's design budget in US dollars (every call counted, refused or not; `!do` is not). */
export const DESIGN_MONTHLY_USD = 40;

const ModelSchema = z.enum(DESIGN_MODELS);

export const DesignConfigSchema = z
  .object({
    /** The model of every job `models` does not name (default: each job's measured model, DESIGN_JOB_MODELS). */
    model: ModelSchema.optional(),
    /** A model per job: { "draw": "claude-fable-5-2", "fit": "claude-sonnet-5-5", ... }. */
    models: z
      .object({ draw: ModelSchema.optional(), fit: ModelSchema.optional(), bridge: ModelSchema.optional(), change: ModelSchema.optional(), repair: ModelSchema.optional() })
      .strict()
      .optional(),
    /** output_config.effort (default high). */
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    /** output_config.effort of a call on a large site, over 64 across (default medium). */
    largeEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    /** One call may take this long, ms (default 600000). */
    timeoutMs: z.number().int().min(10_000).max(1_800_000).optional(),
    /** The answer's token limit (default 64000). */
    maxTokens: z.number().int().min(4096).max(128_000).optional(),
    /** The month's budget in US dollars (default 40; 0: no design at all). */
    monthlyUsd: z.number().min(0).max(10_000).optional(),
  })
  .strict();

export type DesignConfigInput = z.infer<typeof DesignConfigSchema>;

export interface DesignConfig {
  /** The model of each job: `models.<job>`, else `model`, else the job's measured default. */
  models: Record<DesignJob, DesignModel>;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** decision 0170 addendum 5: the effort on a large site (site.ts FULL_TEXT_SIDE). */
  largeEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  timeoutMs: number;
  maxTokens: number;
  monthlyUsd: number;
}

export function resolveDesignConfig(input: DesignConfigInput | undefined): DesignConfig {
  const pick = (j: DesignJob): DesignModel => input?.models?.[j] ?? input?.model ?? DESIGN_JOB_MODELS[j];
  return {
    models: { draw: pick('draw'), fit: pick('fit'), bridge: pick('bridge'), change: pick('change'), repair: pick('repair') },
    effort: input?.effort ?? DESIGN_EFFORT,
    largeEffort: input?.largeEffort ?? DESIGN_LARGE_EFFORT,
    timeoutMs: input?.timeoutMs ?? DESIGN_TIMEOUT_MS,
    maxTokens: input?.maxTokens ?? DESIGN_MAX_TOKENS,
    monthlyUsd: input?.monthlyUsd ?? DESIGN_MONTHLY_USD,
  };
}

/** Key in the task's CLI values holding the resolved DesignConfig (config/resolve.ts). */
export const DESIGN_VALUE_KEY = '$design';
/** Key in the task's CLI values holding a fetch stand-in for the design calls (tests: recorded answers). */
export const DESIGN_FETCH_KEY = '$designFetch';
/** CLI / test value: the folder designs are kept in (default `<config dir>/build/designs`). */
export const DESIGN_DIR_VALUE = 'designs';
