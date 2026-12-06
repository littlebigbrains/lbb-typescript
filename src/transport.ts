import type { LbbErrorPayload } from "./types.js";

export interface CallOptions {
  idempotencyKey?: string;
  /** Override the client's per-attempt timeout. Set 0 to disable it. */
  timeoutMs?: number;
  /** Override the client's retry count (secondary cap) for this request. */
  maxRetries?: number;
  /** Override the client's deadline-based retry budget (ms) for this request. */
  retryBudgetMs?: number;
  /**
   * Override the client's bound (ms) on the wait for a commit that the server
   * answered with `429 commit_in_progress`. See `LbbClientOptions.commitWaitMs`.
   */
  commitWaitMs?: number;
  /**
   * Override retry safety classification. Read-only POST namespaces set this
   * automatically. `true` retries a `429`, a `5xx` and a network failure;
   * `"rate_limited"` retries only a retryable `429`, which the server returns
   * before it runs the request.
   */
  retry?: boolean | "rate_limited";
  /** Abort the request and suppress any further retries. */
  signal?: AbortSignal;
  /** Additional request headers. Values override SDK defaults intentionally. */
  headers?: Record<string, string>;
}

export interface RequestOptions extends CallOptions {
  query?: Query;
  body?: unknown;
  /** Pre-serialized or streaming request body (e.g. NDJSON). Takes precedence over `body`. */
  rawBody?: unknown;
  /** Overrides the default `application/json` content type (used with `rawBody`). */
  contentType?: string;
  /** Set for streaming request bodies so Node's fetch accepts them. */
  duplex?: "half";
  /**
   * `bytes` returns a 2xx body as a `Uint8Array`, whatever its content type
   * (a file's content). The default parses the body as JSON.
   */
  responseType?: "json" | "bytes";
}

/** Thrown when the server responds with a non-2xx status. */
export class LbbError extends Error {
  readonly type?: string;
  readonly code?: string;
  readonly param?: string | null;
  readonly requestId?: string | null;
  readonly docUrl?: string | null;
  readonly retryable?: boolean;
  readonly retryAfterSeconds?: number;
  /**
   * When a spent monthly budget is whole again, in milliseconds since the
   * Unix epoch (`429 model_budget_exceeded` or `429 workflow_budget_exceeded`).
   * A workflow step that meets
   * it waits until then and counts no attempt.
   */
  readonly retryAtMs?: number;
  /** Actionable guidance for composite environment-endpoint routing errors. */
  readonly endpointHint?: string;
  /** Per-item reasons for a refusal, for example `conflicts` of `starter_conflict`. */
  readonly details?: Record<string, unknown>;

  constructor(
    readonly status: number,
    readonly body: string,
    readonly error?: LbbErrorPayload,
  ) {
    super(error?.message ?? `Little Big Brain ${status}: ${body}`);
    this.name = "LbbError";
    this.type = error?.type;
    this.code = error?.code;
    this.param = error?.param;
    this.requestId = error?.request_id;
    this.docUrl = error?.doc_url;
    this.retryable = error?.retryable;
    this.retryAfterSeconds = error?.retry_after_seconds;
    this.retryAtMs = error?.retry_at_ms;
    this.endpointHint = endpointMigrationHint(this.code);
    this.details = error?.details;
  }
}

const TRANSPORT_FAILURE = Symbol.for("lbb.transport_failure");

/**
 * Mark an error of a request to LBB that got no answer (the connection
 * failed, or the attempt timed out), after the client's own retries. A
 * workflow worker reads the mark: LBB was not there, so the turn waits.
 */
export function markTransportFailure<T>(error: T): T {
  if (
    error !== null &&
    typeof error === "object" &&
    Object.isExtensible(error) &&
    !Object.prototype.hasOwnProperty.call(error, TRANSPORT_FAILURE)
  )
    Object.defineProperty(error, TRANSPORT_FAILURE, { value: true });
  return error;
}

/** Whether a request to LBB failed with no answer ({@link markTransportFailure}). */
export function isTransportFailure(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    (error as Record<symbol, unknown>)[TRANSPORT_FAILURE] === true
  );
}

/** Provider-observed usage of an unusable reasoning reply. Absent metadata
 * remains unknown; never infer tokens or price from the request or error. */
export function observedActivityUsage(error: unknown):
  | {
      model: string;
      tokens_in: number;
      tokens_out: number;
      cost_micro_usd: number;
    }
  | undefined {
  if (
    !(error instanceof LbbError) ||
    error.status !== 422 ||
    error.code !== "activity_request_refused"
  )
    return undefined;
  const usage = error.details;
  if (
    !usage ||
    typeof usage.model !== "string" ||
    !usage.model.length ||
    usage.model.length > 256
  )
    return undefined;
  for (const key of ["tokens_in", "tokens_out", "cost_micro_usd"] as const)
    if (
      typeof usage[key] !== "number" ||
      !Number.isSafeInteger(usage[key]) ||
      usage[key] < 0
    )
      return undefined;
  return {
    model: usage.model,
    tokens_in: usage.tokens_in as number,
    tokens_out: usage.tokens_out as number,
    cost_micro_usd: usage.cost_micro_usd as number,
  };
}

/** Thrown when a server cannot supply a required additive capability. */
export class LbbCapabilityError extends Error {
  constructor(readonly capability: string) {
    super(
      `Little Big Brain server does not advertise ${capability}; upgrade the server before using this SDK method`,
    );
    this.name = "LbbCapabilityError";
  }
}

function endpointMigrationHint(code: string | undefined): string | undefined {
  if (
    code === "stack_endpoint_required" ||
    code === "environment_endpoint_required"
  ) {
    return "Copy endpoint_url from the environment's Connect page and use it as baseUrl.";
  }
  if (
    code === "stack_endpoint_mismatch" ||
    code === "environment_endpoint_mismatch"
  ) {
    return "Use the endpoint_url and API key from the same environment.";
  }
  return undefined;
}

export type QueryValue = string | number | boolean | undefined;
export type Query = Record<string, QueryValue>;

export function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  const timer = (
    globalThis as { setTimeout?: (callback: () => void, ms: number) => unknown }
  ).setTimeout;
  return new Promise((resolve) => {
    if (timer) {
      timer(resolve, ms);
    } else {
      resolve();
    }
  });
}

export function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function retryAllowed(method: string, idempotencyKey?: string): boolean {
  const upper = method.toUpperCase();
  return (
    upper === "GET" ||
    upper === "HEAD" ||
    upper === "OPTIONS" ||
    idempotencyKey !== undefined
  );
}

/**
 * Whether a request's retry classification covers a network failure.
 * `"rate_limited"` does not: the request may have run on the server.
 */
export function retriesNetworkFailure(
  retry: boolean | "rate_limited",
): boolean {
  return retry === true;
}

/**
 * Whether a request's retry classification covers a retryable status.
 * `"rate_limited"` covers only `429`.
 */
export function retriesStatus(
  retry: boolean | "rate_limited",
  status: number,
): boolean {
  return retry === "rate_limited" ? status === 429 : retry;
}

const MAX_RETRY_AFTER_MS = 60_000;

/** Parse a Retry-After delta-seconds or HTTP-date value, capped at one minute. */
export function parseRetryAfterMs(
  value: string | null | undefined,
  nowMs = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(value);
  if (!Number.isFinite(dateMs)) return undefined;
  return Math.min(Math.max(0, dateMs - nowMs), MAX_RETRY_AFTER_MS);
}

/**
 * Full-jitter exponential backoff: `uniform(0, base * 2**attempt)`, capped at
 * one minute. Replaces linear backoff so many clients recovering from one
 * outage do not retry in lockstep (a thundering herd that re-triggers it).
 */
export function fullJitterBackoffMs(
  baseDelayMs: number,
  attempt: number,
  rng: () => number = Math.random,
): number {
  const ceiling = Math.min(
    Math.max(0, baseDelayMs) * 2 ** attempt,
    MAX_RETRY_AFTER_MS,
  );
  return rng() * ceiling;
}

/**
 * The server's own body hint `error.retry_after_seconds` in ms (capped), or
 * `undefined` when the body is naked (a bare LB 5xx) or carries no hint. Used
 * as the backoff when the `Retry-After` *header* is absent.
 */
export function retryAfterFromBodyMs(body: string): number | undefined {
  try {
    const parsed = JSON.parse(body) as {
      error?: { retry_after_seconds?: number };
    };
    const seconds = parsed.error?.retry_after_seconds;
    if (
      typeof seconds === "number" &&
      Number.isFinite(seconds) &&
      seconds >= 0
    ) {
      return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS);
    }
  } catch {
    // Naked LB body (no error envelope) — no hint.
  }
  return undefined;
}

/**
 * The parsed error code from an error body, or `undefined` when absent/naked:
 * `error.code` of the data plane's envelope, or the top-level `code` of the
 * integrations API's `{ ok: false, error, code }`.
 */
export function errorCodeFromBody(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as {
      error?: string | { code?: string };
      code?: string;
    };
    const code =
      typeof parsed.error === "string" ? parsed.code : parsed.error?.code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True iff the server explicitly marked this error non-retryable in the body
 * (`error.retryable === false`) — a durable rejection (e.g. an exhausted quota)
 * the client must surface immediately instead of spending its retry budget.
 */
export function bodyMarksTerminal(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as { error?: { retryable?: boolean } };
    return parsed.error?.retryable === false;
  } catch {
    return false;
  }
}

/**
 * Treat a server hint as a floor and add bounded full jitter on top:
 * `uniform(hint, 2 * hint)`, never above the one-minute cap. A constant
 * `Retry-After: 1` would otherwise make every client retry in lockstep.
 */
export function jitterAboveFloorMs(
  floorMs: number,
  rng: () => number = Math.random,
): number {
  return Math.min(floorMs + rng() * floorMs, MAX_RETRY_AFTER_MS);
}

/**
 * The backoff (ms) before the next attempt: the `Retry-After` header, else the
 * server's body `retry_after_seconds` hint (both used as a floor with bounded
 * jitter above it), else full-jitter exponential backoff.
 */
export function retryDelayMs(
  baseDelayMs: number,
  attempt: number,
  opts: { retryAfterHeader?: string | null; body?: string } = {},
  rng: () => number = Math.random,
): number {
  const header = parseRetryAfterMs(opts.retryAfterHeader);
  if (header !== undefined) return jitterAboveFloorMs(header, rng);
  const bodyHint =
    opts.body !== undefined ? retryAfterFromBodyMs(opts.body) : undefined;
  if (bodyHint !== undefined) return jitterAboveFloorMs(bodyHint, rng);
  return fullJitterBackoffMs(baseDelayMs, attempt, rng);
}

/**
 * The wait (ms) before the same commit goes again after `429
 * commit_in_progress`: the `Retry-After` header, else the body's
 * `retry_after_seconds`, else two seconds, plus up to a quarter of it as
 * jitter. The server's own 2-second hint is the floor: the commit runs on, and
 * a shorter wait only asks again before it can have ended.
 */
export function commitInProgressDelayMs(
  opts: { retryAfterHeader?: string | null; body?: string } = {},
  rng: () => number = Math.random,
): number {
  const floorMs =
    parseRetryAfterMs(opts.retryAfterHeader) ??
    (opts.body !== undefined ? retryAfterFromBodyMs(opts.body) : undefined) ??
    2_000;
  return floorMs + rng() * floorMs * 0.25;
}

export function parseResponseJson<T>(
  text: string,
  status: number,
  requestId?: string,
): T {
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    const request = requestId ? ` (request ${requestId})` : "";
    throw new SyntaxError(
      `Little Big Brain returned invalid JSON with HTTP ${status}${request}`,
      { cause: error },
    );
  }
}

/**
 * The values of a JSON-lines (`application/x-ndjson`) body, one per non-empty
 * line. An empty body is an empty list.
 */
export function parseNdjson<T>(
  text: string,
  status: number,
  requestId?: string,
): T[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => parseResponseJson<T>(line, status, requestId));
}

/**
 * A `Retry-After` header in seconds, uncapped, or `undefined` when it is
 * absent or unparseable. An HTTP date counts from now.
 */
export function retryAfterHeaderSeconds(
  value: string | null | undefined,
  nowMs = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const dateMs = Date.parse(value);
  if (!Number.isFinite(dateMs)) return undefined;
  return Math.max(0, Math.ceil((dateMs - nowMs) / 1_000));
}

/**
 * The {@link LbbError} for a failed response. It reads the data plane's
 * envelope `{ error: { code, message, … } }` and the integrations API's
 * `{ ok: false, error, code, details }`. `retryAfterSeconds` comes from the
 * body's hint, else from the `Retry-After` header.
 */
export function parseLbbError(
  status: number,
  body: string,
  fallbackRequestId?: string,
  retryAfterHeader?: string | null,
): LbbError {
  const headerSeconds = retryAfterHeaderSeconds(retryAfterHeader);
  try {
    const parsed = JSON.parse(body) as {
      error?: LbbErrorPayload | string;
      code?: unknown;
      details?: unknown;
    };
    if (typeof parsed.error === "string") {
      const { code, details } = parsed;
      return new LbbError(status, body, {
        code: typeof code === "string" ? code : undefined,
        message: parsed.error,
        request_id: fallbackRequestId ?? null,
        retry_after_seconds: headerSeconds,
        details:
          details && typeof details === "object" && !Array.isArray(details)
            ? (details as Record<string, unknown>)
            : undefined,
      });
    }
    if (parsed.error) {
      return new LbbError(status, body, {
        ...(headerSeconds !== undefined
          ? { retry_after_seconds: headerSeconds }
          : {}),
        ...parsed.error,
        request_id: parsed.error.request_id ?? fallbackRequestId ?? null,
      });
    }
  } catch {
    // Fall through to an unstructured error.
  }
  return new LbbError(status, body, {
    type: "api_error",
    code: "unstructured_error",
    message: body || `Little Big Brain ${status}`,
    request_id: fallbackRequestId ?? null,
    ...(headerSeconds !== undefined
      ? { retry_after_seconds: headerSeconds }
      : {}),
  });
}
