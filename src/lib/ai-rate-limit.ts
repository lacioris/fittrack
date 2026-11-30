export const UPSTASH_TIMEOUT_MS = 2_500;

export const DEFAULT_RATE_LIMIT_MAX = 20;
export const MAX_RATE_LIMIT_MAX = 10_000;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
export const MAX_RATE_LIMIT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_IN_MEMORY_RATE_LIMIT_KEYS = 5_000;

export type AiRateLimitScope = "coach" | "suggest";

export type RateLimitConfig = {
  max: number;
  windowMs: number;
};

export type RateLimitEntry = {
  count: number;
  resetAt: number;
};

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfter: number;
};

type RateLimitStoreState = {
  store: Map<string, RateLimitEntry>;
  warnedInMemoryProd?: boolean;
  warnedPartialUpstash?: boolean;
};

type GlobalWithRateLimit = typeof globalThis & {
  __fittrackRateLimit?: RateLimitStoreState;
};

export function resolveRateLimitConfig(
  env: Record<string, string | undefined> = process.env,
): RateLimitConfig {
  const rawMax = Number(env.AI_RATE_LIMIT_MAX);
  const rawWindow = Number(env.AI_RATE_LIMIT_WINDOW_MS);

  const max =
    Number.isSafeInteger(rawMax) && rawMax >= 1 && rawMax <= MAX_RATE_LIMIT_MAX
      ? rawMax
      : DEFAULT_RATE_LIMIT_MAX;

  const windowMs =
    Number.isSafeInteger(rawWindow) &&
    rawWindow >= 1_000 &&
    rawWindow <= MAX_RATE_LIMIT_WINDOW_MS
      ? rawWindow
      : DEFAULT_RATE_LIMIT_WINDOW_MS;

  return { max, windowMs };
}

function getRateLimitStoreState(): RateLimitStoreState {
  const g = globalThis as GlobalWithRateLimit;
  if (!g.__fittrackRateLimit) {
    g.__fittrackRateLimit = { store: new Map() };
  }
  return g.__fittrackRateLimit;
}

function evictOneEntry(store: Map<string, RateLimitEntry>, now: number): void {
  for (const [k, v] of store.entries()) {
    if (now >= v.resetAt) {
      store.delete(k);
    }
  }
}

function evictSoonestExpiring(store: Map<string, RateLimitEntry>): void {
  let victimKey: string | undefined;
  let minResetAt = Infinity;
  for (const [k, v] of store.entries()) {
    if (v.resetAt < minResetAt) {
      minResetAt = v.resetAt;
      victimKey = k;
    }
  }
  if (victimKey !== undefined) {
    store.delete(victimKey);
  }
}

export function checkInMemoryRateLimit(options: {
  key: string;
  config: RateLimitConfig;
  now?: number;
  store?: Map<string, RateLimitEntry>;
  maxKeys?: number;
}): RateLimitResult {
  const {
    key,
    config,
    now = Date.now(),
    store = getRateLimitStoreState().store,
    maxKeys = MAX_IN_MEMORY_RATE_LIMIT_KEYS,
  } = options;

  const existing = store.get(key);

  if (!existing || now >= existing.resetAt) {
    if (existing) {
      store.delete(key);
    } else if (store.size >= maxKeys) {
      evictOneEntry(store, now);
      if (store.size >= maxKeys) {
        evictSoonestExpiring(store);
      }
    }

    const resetAt = now + config.windowMs;
    store.set(key, { count: 1, resetAt });
    return {
      allowed: true,
      limit: config.max,
      remaining: Math.max(0, config.max - 1),
      resetAt,
      retryAfter: 0,
    };
  }

  if (existing.count >= config.max) {
    const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return {
      allowed: false,
      limit: config.max,
      remaining: 0,
      resetAt: existing.resetAt,
      retryAfter,
    };
  }

  existing.count += 1;
  store.set(key, existing);
  return {
    allowed: true,
    limit: config.max,
    remaining: Math.max(0, config.max - existing.count),
    resetAt: existing.resetAt,
    retryAfter: 0,
  };
}

export const UPSTASH_RATE_LIMIT_LUA =
  "local c = redis.call('INCR', KEYS[1]); " +
  "if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); end; " +
  "local ttl = redis.call('PTTL', KEYS[1]); " +
  "if ttl <= 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]); end; " +
  "return {c, ttl}";

export function parseValidatedUpstashEndpoint(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("UPSTASH_URL_INVALID");
  }

  if (
    parsed.protocol !== "https:" ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("UPSTASH_URL_INVALID");
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${normalizedPath}`;
}

async function checkUpstashRateLimit(options: {
  key: string;
  config: RateLimitConfig;
  upstashUrl: string;
  upstashToken: string;
  fetchImpl: typeof fetch;
  now: number;
}): Promise<RateLimitResult> {
  const { key, config, upstashUrl, upstashToken, fetchImpl, now } = options;
  const endpoint = parseValidatedUpstashEndpoint(upstashUrl);

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${upstashToken}`,
    },
    body: JSON.stringify([
      "EVAL",
      UPSTASH_RATE_LIMIT_LUA,
      1,
      key,
      String(config.windowMs),
    ]),
    signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`UPSTASH_HTTP_${response.status}`);
  }

  const payload = (await response.json()) as { result?: unknown };
  if (!Array.isArray(payload.result) || payload.result.length < 2) {
    throw new Error("UPSTASH_INVALID_RESULT");
  }

  const count = Number(payload.result[0]);
  const ttlMs = Number(payload.result[1]);
  if (!Number.isFinite(count) || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error("UPSTASH_INVALID_NUMBERS");
  }

  const resetAt = now + ttlMs;
  const allowed = count <= config.max;
  return {
    allowed,
    limit: config.max,
    remaining: Math.max(0, config.max - count),
    resetAt,
    retryAfter: allowed ? 0 : Math.max(1, Math.ceil(ttlMs / 1000)),
  };
}

export async function checkAiRateLimit(options: {
  scope: AiRateLimitScope;
  userId: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: number;
  store?: Map<string, RateLimitEntry>;
}): Promise<RateLimitResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const config = resolveRateLimitConfig(env);
  const key = `fittrack:ratelimit:${options.scope}:${options.userId}`;

  const upstashUrl = env.UPSTASH_REDIS_REST_URL?.trim();
  const upstashToken = env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (upstashUrl && upstashToken) {
    try {
      return await checkUpstashRateLimit({
        key,
        config,
        upstashUrl,
        upstashToken,
        fetchImpl,
        now,
      });
    } catch (error) {
      const code =
        error instanceof Error && error.message.startsWith("UPSTASH_")
          ? error.message
          : error instanceof Error
            ? error.name
            : "UnknownError";
      console.error(`Upstash rate limit fallback (${code}); using memory store`);
    }
  } else if (upstashUrl || upstashToken) {
    const state = getRateLimitStoreState();
    if (!state.warnedPartialUpstash) {
      state.warnedPartialUpstash = true;
      console.warn(
        "Partial Upstash configuration detected (both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required); using memory store.",
      );
    }
  } else if (env.NODE_ENV === "production") {
    const state = getRateLimitStoreState();
    if (!state.warnedInMemoryProd) {
      state.warnedInMemoryProd = true;
      console.warn(
        "AI rate limiter running in-memory (configure UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN for multi-instance persistence).",
      );
    }
  }

  return checkInMemoryRateLimit({
    key,
    config,
    now,
    store: options.store,
  });
}

export function buildRateLimitHeaders(
  rate: RateLimitResult,
): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(rate.limit),
    "X-RateLimit-Remaining": String(rate.remaining),
    "X-RateLimit-Reset": String(Math.ceil(rate.resetAt / 1000)),
  };
  if (!rate.allowed) {
    headers["Retry-After"] = String(rate.retryAfter);
  }
  return headers;
}
