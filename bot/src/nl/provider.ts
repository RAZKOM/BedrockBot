// Natural-language front end (PLAN.md 7.18, Track Y; docs/natural-language.md): the model provider
// interface and the `nl` config block.
//
// A provider turns one request (system prompt, user text, JSON schema of the answer) into the model's
// raw answer text. It never sees the bot and never acts: the answer is parsed and validated against the
// plan schema (nl/plan.ts) and then checked against what the owner actually said (nl/executor.ts).
import { z } from 'zod';

/**
 * The system prompt in three parts, the steadiest first: `fixed` (rules, command reference, chat help,
 * examples: the same for a whole session), `settings` (setting values and waypoint names: they change on
 * a `!set` or a `!wp`), `live` (position, processes, inventory: different on every request). A provider
 * that caches a prompt prefix (anthropic.ts) caches the first two.
 */
export interface SystemParts {
  fixed: string;
  settings: string;
  live: string;
}

export interface CompletionRequest {
  /** System prompt: rules, command reference, bot state, worked examples (nl/prompt.ts). */
  system: string;
  /** The same prompt in its parts (`system` is their join); absent when a caller builds one string. */
  parts?: SystemParts;
  /** The owner's request as one user message. */
  user: string;
  /** JSON schema the answer must follow (z.toJSONSchema of the plan schema). */
  schema: Record<string, unknown>;
}

export interface NlProvider {
  /** Short label for logs and replies, e.g. `ollama qwen2.5:7b`. */
  readonly label: string;
  /** The model's answer text (JSON as a string). Rejects with NlProviderError on transport or model errors. */
  complete(request: CompletionRequest): Promise<string>;
}

export class NlProviderError extends Error {
  override name = 'NlProviderError';
  /** True: the message is a whole chat line for the player, said as it is (no `nl:` in front). */
  readonly plain: boolean;

  constructor(message: string, opts: { plain?: boolean } = {}) {
    super(message);
    this.plain = opts.plain ?? false;
  }
}

export const DEFAULT_NL_URL = 'http://127.0.0.1:11434';
export const DEFAULT_NL_MODEL = 'qwen2.5:7b';
export const DEFAULT_NL_TIMEOUT_MS = 60_000;
/** The Claude API's defaults (nl/anthropic.ts): the cheapest current model and a shorter wait than a local model's. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-haiku-5-5';
export const DEFAULT_ANTHROPIC_TIMEOUT_MS = 30_000;
/** The answer's token limit for the Claude API (a plan takes about 100; the model's short thinking counts too). */
export const DEFAULT_NL_MAX_TOKENS = 2048;

/** The `nl` block of config.json (config/config.ts). Everything optional; defaults in resolveNlConfig. */
export const NlConfigSchema = z
  .object({
    /** `ollama` = the local Ollama server; `anthropic` = the Claude API (key in env or a file); `none` (default) = off. */
    provider: z.enum(['ollama', 'anthropic', 'none']).optional(),
    /** Ollama base URL (default http://127.0.0.1:11434). The Claude API's address is fixed. */
    url: z.url({ protocol: /^https?$/ }).optional(),
    /** Model name as `ollama pull` knows it (default qwen2.5:7b), or a Claude model id (default claude-haiku-5-5). */
    model: z.string().min(1).max(200).optional(),
    /** One model call may take this long (default 60000 ms for Ollama, whose first call loads the model; 30000 for the Claude API). */
    timeoutMs: z.number().int().min(1000).max(600_000).optional(),
    /** The Claude API only: the answer's token limit (default 2048). */
    maxTokens: z.number().int().min(256).max(16_000).optional(),
  })
  .strict();

export type NlConfigInput = z.infer<typeof NlConfigSchema>;

export interface NlConfig {
  provider: 'ollama' | 'anthropic' | 'none';
  url: string;
  model: string;
  timeoutMs: number;
  maxTokens: number;
}

export function resolveNlConfig(input: NlConfigInput | undefined): NlConfig {
  const provider = input?.provider ?? 'none';
  const claude = provider === 'anthropic';
  return {
    provider,
    url: input?.url ?? DEFAULT_NL_URL,
    model: input?.model ?? (claude ? DEFAULT_ANTHROPIC_MODEL : DEFAULT_NL_MODEL),
    timeoutMs: input?.timeoutMs ?? (claude ? DEFAULT_ANTHROPIC_TIMEOUT_MS : DEFAULT_NL_TIMEOUT_MS),
    maxTokens: input?.maxTokens ?? DEFAULT_NL_MAX_TOKENS,
  };
}

/** Key in the task's CLI values (TaskContext.values) holding the resolved NlConfig (config/resolve.ts). */
export const NL_VALUE_KEY = '$nl';
/** Key in the task's CLI values holding an NlProvider instance (tests inject a FakeProvider here). */
export const NL_PROVIDER_KEY = '$nlProvider';
/** Key in the task's CLI values holding the config directory (index.ts), where anthropic-api.key is looked for; absent with --no-config. */
export const NL_CONFIG_DIR_KEY = '$nlConfigDir';

export function isNlProvider(v: unknown): v is NlProvider {
  return typeof v === 'object' && v !== null && typeof (v as { complete?: unknown }).complete === 'function';
}
