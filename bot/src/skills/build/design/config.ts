// The `design` block of config.json (docs/build.md "Design", decision 0170): the model `!design` asks, its effort,
// how long a call may take, the answer's token limit and the month's budget. Everything optional; the defaults below.
// config/resolve.ts puts the resolved block into the task's values under DESIGN_VALUE_KEY.
import { z } from 'zod';

/** The model a design is asked of. */
export const DESIGN_MODEL = 'claude-fable-5-2';
/** Its thinking effort (output_config.effort): high is the model's own default; xhigh only once measured better. */
export const DESIGN_EFFORT = 'high';
/** One design call (the stream from the first byte to the last) may take this long. */
export const DESIGN_TIMEOUT_MS = 600_000;
/** The answer's token limit (thinking and text together). */
export const DESIGN_MAX_TOKENS = 64_000;
/** The month's design budget in US dollars (every call counted, refused or not; `!do` is not). */
export const DESIGN_MONTHLY_USD = 40;

export const DesignConfigSchema = z
  .object({
    /** A Claude model id (default claude-fable-5-2). */
    model: z.string().min(1).max(200).optional(),
    /** output_config.effort (default high). */
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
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
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  timeoutMs: number;
  maxTokens: number;
  monthlyUsd: number;
}

export function resolveDesignConfig(input: DesignConfigInput | undefined): DesignConfig {
  return {
    model: input?.model ?? DESIGN_MODEL,
    effort: input?.effort ?? DESIGN_EFFORT,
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
