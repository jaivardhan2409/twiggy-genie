const env = process.env;
const num = (key: string, fallback: number) => {
  const v = Number(env[key]);
  return env[key] !== undefined && env[key] !== '' && Number.isFinite(v) ? v : fallback;
};

/** Mutable on purpose: tests and the eval runner override fields before building the app. */
export const config = {
  port: num('PORT', 8787),
  databaseUrl: env.DATABASE_URL ?? '',
  dataDir: env.PGLITE_DIR ?? '.data/pg',
  poolMax: num('PG_POOL_MAX', 10),
  production: env.NODE_ENV === 'production',
  trustProxy: num('TRUST_PROXY', 0),

  /** POST /api/eval/token is required by the brief; set EVAL_TOKENS=off for a real launch. */
  evalTokens: env.EVAL_TOKENS !== 'off',
  rateLimits: env.RATE_LIMITS !== 'off',

  confirmationTtlMs: num('CONFIRMATION_TTL_SECONDS', 600) * 1000,
  highValueThreshold: 2000,

  /** Real seconds that pass per simulated minute of cooking or riding. */
  simSecondsPerMinute: num('SIM_SECONDS_PER_MINUTE', 2),
  /** Real seconds an order spends in PLACED and in ACCEPTED. */
  simStageSeconds: num('SIM_STAGE_SECONDS', 8),

  llm: {
    baseUrl: (env.LLM_BASE_URL ?? '').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY ?? '',
    model: env.LLM_MODEL ?? '',
    mode: env.LLM_MODE ?? 'agent',
    timeoutMs: num('LLM_TIMEOUT_MS', 90_000),
    /** Retries when the provider is busy or rate limits us. Kept short for chat; the eval runner waits longer. */
    maxRetries: 4,
    /** USD per million tokens. Used for the cost column in evals. */
    priceIn: num('LLM_PRICE_IN', 0),
    priceOut: num('LLM_PRICE_OUT', 0),
  },
};

export const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url);
/** A hosted provider needs a key. A local one such as Ollama does not. */
export const llmConfigured = () => Boolean(config.llm.model && config.llm.baseUrl && (config.llm.apiKey || isLocal(config.llm.baseUrl)));
