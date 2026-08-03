// Types for the handful of client.js exports the TypeScript side (the vendored
// OSIRIS tree) imports.
//
// client.js is plain JS and stays that way — it is the single permitted importer
// of the Agent SDK and rewriting it is not worth the churn. But TS's inference
// from the JS source treats destructured-with-default params as REQUIRED, so
// callers that legitimately omit `model` were failing to typecheck. Declaring
// the surface explicitly is the honest fix.
//
// Only the exports TS actually consumes are declared here; the rest of the
// module's exports are used exclusively from JS and need no types.

export interface OneShotOptions {
  /** The user-side prompt. */
  prompt: string;
  /** System prompt. Callers pass their own analyst persona. */
  system: string;
  /** Tag recorded against the call in os_llm_calls. */
  sessionTag?: string;
  /** Grouping label shown in /os/usage. Defaults to 'osiris'. */
  purpose?: string;
  /** Overrides [agent] model for this call only. */
  model?: string | null;
}

/** One prompt -> text completion with every tool disabled. See client.js. */
export function runOneShot(options: OneShotOptions): Promise<string>;

/** True when ANY model can be reached: Claude (subscription login or API key)
 *  or a configured [llm.fallback] provider. */
export function llmConfigured(): boolean;

/** 'subscription' | 'api' — HQ is always the former. */
export function billingMode(): string;

export class LlmUnavailableError extends Error {}
