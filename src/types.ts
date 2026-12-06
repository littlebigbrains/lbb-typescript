import type { components } from "./schema.js";

/** Request/response types, generated from the committed OpenAPI spec. */
export type Schemas = components["schemas"];

// Friendly aliases for the types developers reach for most often. The complete
// generated contract remains available through `Schemas` for less common APIs.
export type Entity = Schemas["EntityExplorerRow"];
export type EntitySelector = Schemas["EntitySelector"];
export type GraphSummary = Schemas["GraphSummaryResponse"];
export type GraphMetadata = Schemas["GraphMetadataResponse"];
export type Snapshot = Schemas["SnapshotView"];
export type CommitRequest = Schemas["TripletCommitFile"];
export type CommitResponse = Schemas["GraphCommitResponse"];
export type SchemaView = Schemas["SchemaBundleView"];
export type ModelJob = Schemas["ModelJob"];
export type ModelTrial = Schemas["ModelTrial"];
export type ModelTrialModel = Schemas["ModelTrialModel"];
export type ModelTrialReport = Schemas["ModelTrialReport"];
export type ModelSwitch = Schemas["ModelSwitch"];

/**
 * The list envelope: one page of a list, whether more follow, and the
 * cursor of the next page (pass it as `cursor`). `client.listAll` pages
 * through any list of this shape.
 */
export interface ListPage<T> {
  object?: string;
  data: T[];
  has_more: boolean;
  next_cursor?: string | null;
}

/**
 * The list envelope of a graph collection read, with the snapshot it read
 * and the count of every row.
 */
export interface ListResponse<T> extends ListPage<T> {
  object: "list";
  next_cursor: string | null;
  snapshot: Schemas["SnapshotView"];
  total_count: number;
}

/**
 * A flat `{ field: value }` property map. Values are coerced to each field's
 * declared type server-side, so a string like `"2026-06-26"` lands in a
 * `date_time` field and `"52"` in an `i64` field. The verbose
 * `Schemas["PropertyInput"][]` form is also accepted.
 */
export type FlatProperties = Record<string, string | number | boolean>;

/** A single entity-properties record for commit/import, with flat or verbose properties. */
export type EntityPropertiesLine = {
  type: string;
  name: string;
  /** Optional stable external key; identity becomes `(type, key)`. */
  key?: string;
  properties: FlatProperties | Schemas["PropertyInput"][];
};

/** One bulk-import line: a triplet, or an entity-properties record. */
export type ImportLine = Schemas["TripletInput"] | EntityPropertiesLine;

/** One streamed durable-import item. Strings are treated as complete NDJSON lines. */
export type DurableImportLine = ImportLine | string | Uint8Array;

/** Sync or async source consumed one record/chunk at a time by `submitImport`. */
export type DurableImportSource =
  string | Iterable<DurableImportLine> | AsyncIterable<DurableImportLine>;

export interface RdfImportOptions {
  format?: "ntriples" | "turtle" | "nquads" | "trig";
  baseIri?: string;
  graphUri?: string;
  /** Stable document scope for blank labels across chunks. */
  blankNodeScope?: string;
  batch?: number;
  strict?: boolean;
  observedAt?: string;
  resourceType?: string;
  edgeIdempotency?: "append" | "skip_unchanged";
  /**
   * Set `false` on intermediate chunks to suppress the publication enqueue.
   * Every request still commits durable truth and an exact per-commit F3 delta;
   * omit `build: false` on the last chunk to advance one final coalesced fence.
   * Defaults to `true`.
   */
  build?: boolean;
  idempotencyKey?: string;
}

export interface RdfImportDocument {
  rdf: string;
  options?: RdfImportOptions;
}

export interface RdfImportManyResult {
  imports: Schemas["GraphRdfImportResponse"][];
  finalSequence?: number;
  publication?: Schemas["GraphImportPublishedGenerationOutcome"] | null;
}

export type AttributeFilterOp = "eq" | "ne" | "lt" | "le" | "gt" | "ge";

export type AttributeFilterValue =
  | string
  | number
  | boolean
  | { dateTime: string }
  | { entity: Schemas["EntitySelector"] };

export interface AttributeFilter {
  /** Query variable whose typed property should be compared. Defaults to the first bound pattern variable. */
  var?: string;
  /** Ontology property field name, e.g. `status`, `score`, or `committed_at`. */
  field: string;
  /** Comparison operator. Defaults to `eq`. */
  op?: AttributeFilterOp;
  value: AttributeFilterValue;
}

export interface EntityAttributeFilterOptions {
  /** Relation patterns that bind the entity variable(s) before attribute filters run. */
  patterns: Schemas["AnalyticTriplePattern"][];
  /** One or more typed-property comparisons. */
  where: AttributeFilter | AttributeFilter[];
  /** Additional raw structured-SPARQL filters to AND with `where`. */
  filters?: Schemas["SparqlFilter"][];
  select?: string[];
  limit?: number;
  offset?: number;
  orderBy?: Schemas["SparqlOrderBy"][];
  reason?: boolean;
  maxSolutions?: number;
  maxObjectReads?: number;
  maxFetchedBytes?: number;
}

/**
 * Minimal structural shape of `fetch`, so the client depends on neither the DOM
 * lib nor a specific runtime. Native `fetch` (Node 18+, browsers, workers)
 * satisfies it; tests can pass a fake.
 */
export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
  /**
   * The body as bytes. A request with `responseType: "bytes"` reads it when
   * it is there, else it reads `text()` and encodes it as UTF-8.
   */
  arrayBuffer?(): Promise<ArrayBuffer>;
  /**
   * The body as a stream (`ReadableStream` or an async iterable of bytes).
   * `query.askStream` reads it as events arrive; without it, the stream
   * is read whole with `text()`.
   */
  body?: unknown;
}>;

/** One term in a SPARQL result binding (the standard results-JSON term object). */
export interface SparqlTerm {
  type: "uri" | "literal" | "bnode" | "typed-literal";
  value: string;
  datatype?: string;
  "xml:lang"?: string;
}

/** The standard SPARQL 1.1 Query Results JSON document. */
export interface SparqlResultsJson {
  head: { vars?: string[]; link?: string[] };
  results?: { bindings: Record<string, SparqlTerm>[] };
  boolean?: boolean;
}

/** Parsed SPARQL results: the head vars, the ASK boolean (or null), the raw
 * typed bindings, the bindings flattened to `{ variable: lexicalValue }`, and
 * the served snapshot (or null). */
export interface SparqlResults {
  vars: string[];
  boolean: boolean | null;
  bindings: Record<string, SparqlTerm>[];
  rows: Record<string, string>[];
  /**
   * The snapshot the rows were read from, for an eventual or pinned
   * (`as_of_commit_seq`) read: `served_at_seq` is that commit. `null` for a
   * plain strong read.
   */
  snapshot: Schemas["SnapshotView"] | null;
  /**
   * What the server measured for the request: timings, reads, plan counters
   * and the join order with estimates. Present only when the request set
   * `profile: true`.
   */
  profile?: Schemas["SparqlQueryProfile"];
  /**
   * How the search by meaning in the query ran: the plan (`nearest`,
   * `filter_first` or `search_first`), the hits asked for and bound,
   * `complete`, and how far the vectors trail the read. Present only when the
   * query holds a `search:similarTo` triple.
   */
  search?: Schemas["SparqlSearchReport"];
  /**
   * The eval trace the server recorded for the query. Present only when the
   * request carried `request`, the user's words. Label the rows with
   * `evals.label(traceId, …)`.
   */
  traceId?: string;
  /** The server's row window: `returned`, `total`, `has_more` and the offsets. */
  rowPage?: Schemas["RowPage"];
  /**
   * The cursor of the next page on the same commit, when the request asked for
   * cursor pages (`cursor: ""`) and more rows exist.
   */
  nextCursor?: string;
}

/**
 * Parse a {@link Schemas.SparqlTextResponse} (whose `results` field carries the
 * SPARQL Results document as a JSON *string*) into typed bindings plus flat
 * `{ variable: lexicalValue }` rows — the form most callers want, so they never
 * have to `JSON.parse` and zip `head.vars` with binding values by hand.
 */
/**
 * Send `profile` only when it is `true`. An answer without the field is the
 * default, and a server that predates `profile` refuses unknown body fields.
 */
export function profileBody<B extends { profile?: boolean }>(
  body: B,
  profile?: boolean,
): B {
  const { profile: bodyProfile, ...rest } = body;
  return (bodyProfile ?? profile) === true
    ? ({ ...rest, profile: true } as B)
    : (rest as B);
}

export function parseSparqlResults(
  response: Schemas["SparqlTextResponse"],
): SparqlResults {
  const doc = JSON.parse(response.results) as SparqlResultsJson;
  const vars = doc.head?.vars ?? [];
  const snapshot = response.snapshot ?? null;
  // Fields the server sends only for some requests stay absent otherwise.
  const extras = {
    ...(response.profile ? { profile: response.profile } : {}),
    ...(response.search ? { search: response.search } : {}),
    ...(response.trace_id ? { traceId: response.trace_id } : {}),
    ...(response.row_page ? { rowPage: response.row_page } : {}),
    ...(response.next_cursor ? { nextCursor: response.next_cursor } : {}),
  };
  if (typeof doc.boolean === "boolean") {
    return {
      vars,
      boolean: doc.boolean,
      bindings: [],
      rows: [],
      snapshot,
      ...extras,
    };
  }
  const bindings = doc.results?.bindings ?? [];
  const rows = bindings.map((binding) =>
    Object.fromEntries(
      Object.entries(binding).map(([name, term]) => [name, term.value]),
    ),
  );
  return { vars, boolean: null, bindings, rows, snapshot, ...extras };
}

export function firstPatternVariable(
  patterns: Schemas["AnalyticTriplePattern"][],
): string {
  for (const pattern of patterns) {
    if ("var" in pattern.subject) return pattern.subject.var;
    if ("var" in pattern.object) return pattern.object.var;
  }
  return "entity";
}

function attributeFilterValue(
  value: AttributeFilterValue,
): Schemas["SparqlValue"] {
  if (typeof value === "boolean") return { bool: value };
  if (typeof value === "number")
    return Number.isInteger(value) ? { i64: value } : { f64: value };
  if (typeof value === "string") return { str: value };
  if ("dateTime" in value) return { date_time: value.dateTime };
  return { entity: value.entity };
}

export function attributeFilter(
  filter: AttributeFilter,
  defaultVar: string,
): Schemas["SparqlFilter"] {
  return {
    compare: {
      op: filter.op ?? "eq",
      left: {
        property: { var: filter.var ?? defaultVar, field: filter.field },
      },
      right: { value: attributeFilterValue(filter.value) },
    },
  };
}

export interface LbbClientOptions {
  /** Hosted environment endpoint, e.g. `https://7k3m9q2x--production.db.eu.littlebigbrain.com`. */
  baseUrl: string;
  /**
   * The integrations API that `client.integrations` calls. Defaults to
   * `https://api.littlebigbrain.com`. It takes the same `apiKey`.
   */
  integrationsUrl?: string;
  /** Environment API key (`lbb_sk_test_…` / `lbb_sk_live_…`) or single-mode token. */
  apiKey?: string;
  /** Graph name (sent as `?graph=`; server default is `main`). */
  graph?: string;
  /** Pin synchronous graph/workflow requests to one graph incarnation (decimal u64). */
  expectedGraphEpoch?: string;
  /**
   * Environment slug. Needed only with an account-scoped session token
   * (`lbb_ses_…`); an environment API key already fixes the environment.
   * Uses the compatible `?stack=` wire parameter. Does not change the endpoint
   * or expand the credential's access. Conflicting `stack` and `environment`
   * values throw before sending a request.
   */
  environment?: string;
  /** @deprecated Use `environment`. Retained as a compatibility alias. */
  stack?: string;
  /** Override the fetch implementation (defaults to the global `fetch`). */
  fetch?: FetchLike;
  /**
   * The `Lbb-Version` header sent on every request. Defaults to
   * `2026-10-27`, the prepared current diagnostic-default contract. The
   * workflow list-envelope threshold remains `2026-10-21`.
   */
  apiVersion?: string;
  /**
   * Secondary safety cap on retries for 429/5xx responses and network failures.
   * The binding limit is `retryBudgetMs`. Defaults to 6.
   */
  maxRetries?: number;
  /** Base delay between retries. Defaults to 100ms. Tests can set 0. */
  retryDelayMs?: number;
  /**
   * Deadline-based retry budget (ms): keep retrying a retryable request until
   * this much wall-clock has elapsed, so a server's advertised `Retry-After`
   * window is honored rather than truncated by `maxRetries`. Defaults to 60000.
   */
  retryBudgetMs?: number;
  /**
   * How long (ms) a request waits for a commit that the server answered with
   * `429 commit_in_progress`. That answer means the commit runs on. The SDK
   * sends the same request with the same `Idempotency-Key` after `Retry-After`
   * plus a little jitter, until the commit answers. These waits count against
   * neither `maxRetries` nor `retryBudgetMs`. At the bound the call throws the
   * {@link LbbError} with code `commit_in_progress` (retryable). Defaults to
   * 600000 (10 minutes); 0 never waits.
   */
  commitWaitMs?: number;
  /** Per-attempt timeout, including response-body reads. Defaults to 120 seconds; 0 disables it. */
  timeoutMs?: number;
  /** Called immediately before each network attempt. Bodies and credentials are never included. */
  onRequest?: (event: LbbRequestEvent) => void;
  /** Called once after the final HTTP response. Bodies and credentials are never included. */
  onResponse?: (event: LbbResponseEvent) => void;
  /** Called before each backoff sleep, so absorbed retries are observable. Bodies and credentials are never included. */
  onRetry?: (event: LbbRetryEvent) => void;
  /**
   * A5 default read consistency, applied when a read call omits its own
   * `consistency`. Since A5 the server default is `eventual`; set `"strong"`
   * here to keep every read head-exact by default (carried across `withScope`).
   * A per-call `consistency` always wins.
   */
  defaultConsistency?: SearchConsistency;
}

/** A5 read consistency level. Since A5 the server default is `eventual`. */
export type SearchConsistency = "strong" | "eventual";

/**
 * A5 read-consistency options shared by the query / search / summary surfaces.
 * Merged into the request as `consistency` / `min_indexed_seq`; a per-call value
 * wins over the client's `defaultConsistency`.
 */
export interface ReadConsistencyOptions {
  /** Read consistency. Omit to use the client's `defaultConsistency`, else the
   * server default (`eventual`). */
  consistency?: SearchConsistency;
  /**
   * Read-your-writes floor: require the read to be served from state whose
   * watermark ≥ this `commit_seq` (the committed sequence a write returned).
   * Under eventual, a floor not yet covered yields a retryable
   * `read_your_writes_pending` `429` — poll until the write lands.
   */
  minIndexedSeq?: number;
}

export interface LbbRequestEvent {
  method: string;
  url: string;
  attempt: number;
  maxAttempts: number;
  idempotencyKey?: string;
}

export interface LbbResponseEvent {
  method: string;
  url: string;
  status: number;
  requestId?: string;
  attempts: number;
  retryCount: number;
  elapsedMs: number;
}

export interface LbbRetryEvent {
  method: string;
  url: string;
  /** 1-based number of the attempt that just failed and triggered this retry. */
  attempt: number;
  /** HTTP status of the failed attempt, or `undefined` for a network error. */
  status?: number;
  /** Parsed `error.code` of the failed attempt, when the body carried one. */
  errorCode?: string;
  /** The backoff (ms) about to be slept — header, body hint, or jittered backoff. */
  delayMs: number;
  /** Inclusive wall-clock elapsed (ms) across attempts and waits so far. */
  elapsedMs: number;
}

export interface LbbErrorPayload {
  type?: string;
  code?: string;
  message?: string;
  param?: string | null;
  request_id?: string | null;
  doc_url?: string | null;
  retryable?: boolean;
  retry_after_seconds?: number;
  /**
   * When a spent monthly budget is whole again (`429 model_budget_exceeded`
   * or `429 workflow_budget_exceeded`): RFC 3339, and in milliseconds.
   */
  retry_at?: string;
  retry_at_ms?: number;
  /** Per-item reasons for a refusal, for example `conflicts` of `starter_conflict`. */
  details?: Record<string, unknown>;
}

export interface RawLbbResponse<T> {
  data: T;
  status: number;
  requestId?: string;
  version?: string;
  headers?: { get(name: string): string | null };
  /** Total HTTP attempts, including the successful/final attempt. */
  attempts: number;
  /** Convenience alias for `attempts - 1`. */
  retryCount: number;
  /** Total wall-clock duration across attempts and retry delays. */
  elapsedMs: number;
}
