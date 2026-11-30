import {
  buildRateLimitHeaders,
  checkAiRateLimit,
  type AiRateLimitScope,
  type RateLimitEntry,
  type RateLimitResult,
} from "./ai-rate-limit";

export {
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  MAX_IN_MEMORY_RATE_LIMIT_KEYS,
  MAX_RATE_LIMIT_MAX,
  MAX_RATE_LIMIT_WINDOW_MS,
  UPSTASH_RATE_LIMIT_LUA,
  UPSTASH_TIMEOUT_MS,
  buildRateLimitHeaders,
  checkAiRateLimit,
  checkInMemoryRateLimit,
  parseValidatedUpstashEndpoint,
  resolveRateLimitConfig,
  type AiRateLimitScope,
  type RateLimitConfig,
  type RateLimitEntry,
  type RateLimitResult,
} from "./ai-rate-limit";

export const GEMINI_MODEL = "gemini-2.5-flash";
export const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
export const GEMINI_TIMEOUT_MS = 15_000;

export const MAX_BODY_BYTES = 16_384;
export const MAX_COACH_MESSAGE_LENGTH = 500;
export const MAX_SUGGEST_FIELD_LENGTH = 120;
export const MAX_PROFILE_TEXT_LENGTH = 300;

export const ALLOWED_SUGGEST_TYPES = [
  "workout_plan_name",
  "workout_plan_desc",
  "session_notes",
  "food_stats",
] as const;

export type SuggestType = (typeof ALLOWED_SUGGEST_TYPES)[number];

export type ValidatedSuggestInput =
  | { type: "workout_plan_name" }
  | { type: "workout_plan_desc"; name: string }
  | { type: "session_notes"; name: string }
  | { type: "food_stats"; mealName: string };

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string };

export type FoodStats = {
  calories: number;
  protein: number;
  carbs: number;
  fats: number;
};

export const FOOD_STATS_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    calories: { type: "INTEGER" },
    protein: { type: "INTEGER" },
    carbs: { type: "INTEGER" },
    fats: { type: "INTEGER" },
  },
  required: ["calories", "protein", "carbs", "fats"],
} as const;

export type GeminiCallResult =
  | { ok: true; text: string }
  | { ok: false; status: number; error: string };

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAbortOrTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

export function sanitizeInputText(value: string): string {
  return value
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\r\n?/g, "\n")
    .trim();
}

export function escapePromptTagContent(value: string): string {
  return value.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function truncateProfileText(
  value: unknown,
  maxLen = MAX_PROFILE_TEXT_LENGTH,
): string {
  if (typeof value !== "string") {
    return "";
  }
  const clean = sanitizeInputText(value);
  const bounded = clean.length <= maxLen ? clean : clean.slice(0, maxLen);
  return escapePromptTagContent(bounded);
}

export function normalizePositiveNumber(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function hasJsonContentType(request: Request): boolean {
  const header = request.headers.get("content-type");
  if (!header) {
    return false;
  }
  const mediaType = header.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

export async function readBoundedJson(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<ValidationResult<unknown>> {
  if (!hasJsonContentType(request)) {
    return { ok: false, status: 415, error: "UNSUPPORTED_MEDIA_TYPE" };
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { ok: false, status: 413, error: "PAYLOAD_TOO_LARGE" };
    }
  }

  let rawText = "";
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return { ok: false, status: 413, error: "PAYLOAD_TOO_LARGE" };
          }
          chunks.push(value);
        }
      }
    } catch {
      await reader.cancel().catch(() => {});
      return { ok: false, status: 400, error: "INVALID_REQUEST" };
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    try {
      rawText = new TextDecoder("utf-8", { fatal: true }).decode(merged);
    } catch {
      return { ok: false, status: 400, error: "INVALID_REQUEST" };
    }
  } else {
    try {
      rawText = await request.text();
    } catch {
      return { ok: false, status: 400, error: "INVALID_REQUEST" };
    }
    if (new TextEncoder().encode(rawText).byteLength > maxBytes) {
      return { ok: false, status: 413, error: "PAYLOAD_TOO_LARGE" };
    }
  }

  if (!rawText.trim()) {
    return { ok: false, status: 400, error: "INVALID_REQUEST" };
  }

  try {
    return { ok: true, value: JSON.parse(rawText) };
  } catch {
    return { ok: false, status: 400, error: "INVALID_REQUEST" };
  }
}

function validateTextField(
  raw: unknown,
  maxLength: number,
  tooLongError: string,
): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, status: 400, error: "INVALID_REQUEST" };
  }

  const clean = sanitizeInputText(raw);
  if (!clean) {
    return { ok: false, status: 400, error: "INVALID_REQUEST" };
  }

  if (clean.length > maxLength) {
    return { ok: false, status: 400, error: tooLongError };
  }

  return { ok: true, value: clean };
}

export function validateCoachPayload(body: unknown): ValidationResult<string> {
  if (!isPlainObject(body)) {
    return { ok: false, status: 400, error: "INVALID_REQUEST" };
  }
  return validateTextField(
    body.message,
    MAX_COACH_MESSAGE_LENGTH,
    "MESSAGE_TOO_LONG",
  );
}

export function validateSuggestPayload(
  body: unknown,
): ValidationResult<ValidatedSuggestInput> {
  if (!isPlainObject(body) || typeof body.type !== "string") {
    return { ok: false, status: 400, error: "INVALID_REQUEST" };
  }

  const suggestType = body.type as SuggestType;
  if (!ALLOWED_SUGGEST_TYPES.includes(suggestType)) {
    return { ok: false, status: 400, error: "UNSUPPORTED_SUGGEST_TYPE" };
  }

  const context = body.context;
  if (suggestType === "workout_plan_name") {
    if (context !== undefined && !isPlainObject(context)) {
      return { ok: false, status: 400, error: "INVALID_REQUEST" };
    }
    return { ok: true, value: { type: "workout_plan_name" } };
  }

  if (!isPlainObject(context)) {
    return { ok: false, status: 400, error: "INVALID_REQUEST" };
  }

  if (suggestType === "workout_plan_desc" || suggestType === "session_notes") {
    const validatedName = validateTextField(
      context.name,
      MAX_SUGGEST_FIELD_LENGTH,
      "INPUT_TOO_LONG",
    );
    if (!validatedName.ok) {
      return validatedName;
    }
    return { ok: true, value: { type: suggestType, name: validatedName.value } };
  }

  const validatedMeal = validateTextField(
    context.mealName,
    MAX_SUGGEST_FIELD_LENGTH,
    "INPUT_TOO_LONG",
  );
  if (!validatedMeal.ok) {
    return validatedMeal;
  }

  return { ok: true, value: { type: "food_stats", mealName: validatedMeal.value } };
}

export function parseFoodStatsJson(
  rawText: string,
): { ok: true; stats: FoodStats; json: string } | { ok: false } {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return { ok: false };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false };
  }

  const { calories, protein, carbs, fats } = parsed;
  if (
    typeof calories !== "number" ||
    typeof protein !== "number" ||
    typeof carbs !== "number" ||
    typeof fats !== "number" ||
    !Number.isFinite(calories) ||
    !Number.isFinite(protein) ||
    !Number.isFinite(carbs) ||
    !Number.isFinite(fats)
  ) {
    return { ok: false };
  }

  if (
    calories < 0 ||
    calories > 10_000 ||
    protein < 0 ||
    protein > 1_000 ||
    carbs < 0 ||
    carbs > 1_000 ||
    fats < 0 ||
    fats > 1_000
  ) {
    return { ok: false };
  }

  const stats: FoodStats = {
    calories: Math.round(calories),
    protein: Math.round(protein),
    carbs: Math.round(carbs),
    fats: Math.round(fats),
  };

  return { ok: true, stats, json: JSON.stringify(stats) };
}

export type GuardedAiRequestResult<T> =
  | {
      ok: true;
      userId: string;
      payload: T;
      apiKey: string;
      rate: RateLimitResult;
      rateHeaders: Record<string, string>;
    }
  | {
      ok: false;
      status: number;
      body: Record<string, unknown>;
      headers?: Record<string, string>;
    };

export async function guardAiPostRequest<T>(options: {
  request: Request;
  scope: AiRateLimitScope;
  getUserId: () => Promise<string | null>;
  validate: (body: unknown) => ValidationResult<T>;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: number;
  store?: Map<string, RateLimitEntry>;
}): Promise<GuardedAiRequestResult<T>> {
  const env = options.env ?? process.env;
  const userId = await options.getUserId();
  if (!userId) {
    return { ok: false, status: 401, body: { error: "UNAUTHORIZED" } };
  }

  const parsedBody = await readBoundedJson(options.request);
  if (!parsedBody.ok) {
    return {
      ok: false,
      status: parsedBody.status,
      body: { error: parsedBody.error },
    };
  }

  const validated = options.validate(parsedBody.value);
  if (!validated.ok) {
    return {
      ok: false,
      status: validated.status,
      body: { error: validated.error },
    };
  }

  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, status: 500, body: { error: "AI_NOT_CONFIGURED" } };
  }

  const rate = await checkAiRateLimit({
    scope: options.scope,
    userId,
    env,
    fetchImpl: options.fetchImpl,
    now: options.now,
    store: options.store,
  });
  const rateHeaders = buildRateLimitHeaders(rate);
  if (!rate.allowed) {
    return {
      ok: false,
      status: 429,
      body: { error: "RATE_LIMITED", retryAfter: rate.retryAfter },
      headers: rateHeaders,
    };
  }

  return {
    ok: true,
    userId,
    payload: validated.value,
    apiKey,
    rate,
    rateHeaders,
  };
}

type GeminiPart = {
  text?: unknown;
  thought?: unknown;
};

type GeminiResponsePayload = {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
  }>;
};

export async function callGemini(options: {
  apiKey: string;
  systemInstruction: string;
  userPrompt: string;
  maxOutputTokens: number;
  responseMimeType?: string;
  responseSchema?: Record<string, unknown>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<GeminiCallResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? GEMINI_TIMEOUT_MS;

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: options.maxOutputTokens,
    thinkingConfig: { thinkingBudget: 0 },
  };
  if (options.responseMimeType) {
    generationConfig.responseMimeType = options.responseMimeType;
  }
  if (options.responseSchema) {
    generationConfig.responseSchema = options.responseSchema;
  }

  let response: Response;
  try {
    response = await fetchImpl(GEMINI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": options.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: options.systemInstruction }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: options.userPrompt }],
          },
        ],
        generationConfig,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isAbortOrTimeoutError(error)) {
      return { ok: false, status: 504, error: "AI_TIMEOUT" };
    }
    return { ok: false, status: 502, error: "AI_UPSTREAM_ERROR" };
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    console.error(`Gemini upstream HTTP ${response.status}`);
    if (response.status === 429) {
      return { ok: false, status: 429, error: "AI_UPSTREAM_RATE_LIMITED" };
    }
    return { ok: false, status: 502, error: "AI_UPSTREAM_ERROR" };
  }

  let data: GeminiResponsePayload;
  try {
    data = (await response.json()) as GeminiResponsePayload;
  } catch (error) {
    if (isAbortOrTimeoutError(error)) {
      return { ok: false, status: 504, error: "AI_TIMEOUT" };
    }
    return { ok: false, status: 502, error: "AI_UPSTREAM_ERROR" };
  }

  const parts = data?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts)
    ? parts
        .filter(
          (part): part is GeminiPart & { text: string } =>
            Boolean(part) && part.thought !== true && typeof part.text === "string",
        )
        .map((part) => part.text)
        .join("")
        .trim()
    : "";

  if (!text) {
    return { ok: false, status: 502, error: "AI_EMPTY_RESPONSE" };
  }

  return { ok: true, text };
}
