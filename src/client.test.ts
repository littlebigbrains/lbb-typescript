import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LbbClient,
  LbbCapabilityError,
  LbbError,
  parseSparqlResults,
  type FetchLike,
  type LbbRetryEvent,
  type Schemas,
} from "./client.js";

const validStructuredPlanV2: Schemas["AskStructuredPlanV2"] = {
  v: 2,
  target_types: ["DATABASE"],
  relation_steps: [{ relation: "STORES", direction: "either" }],
  filters: [],
  hop_limit: 2,
  result_limit: 10,
  path_limit: 10,
  frontier_limit: 1000,
  execution_mode: "hybrid",
};
// @ts-expect-error malformed V2 plans are rejected by the generated SDK type.
const malformedStructuredPlanV2: Schemas["AskStructuredPlanV2"] = { v: 2 };
void validStructuredPlanV2;
void malformedStructuredPlanV2;

type FetchCall = {
  input: string;
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    duplex?: "half";
    signal?: AbortSignal;
  };
};

type FetchResponse = {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
};

function recordingFetch(
  responses: FetchResponse | FetchResponse[] = { status: 200, body: "{}" },
): { fetch: FetchLike; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const queue = Array.isArray(responses) ? [...responses] : [responses];
  const fallback = Array.isArray(responses)
    ? responses[responses.length - 1]
    : responses;
  const fetch: FetchLike = async (input, init) => {
    calls.push({ input, init: init ?? {} });
    const next = queue.shift() ?? fallback ?? {};
    const status = next.status ?? 200;
    const headers = new Map(
      Object.entries(next.headers ?? {}).map(([key, value]) => [
        key.toLowerCase(),
        value,
      ]),
    );
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name: string) => headers.get(name.toLowerCase()) ?? null,
      },
      text: async () => next.body ?? "{}",
    };
  };
  return { fetch, calls };
}

function stringBody(body: unknown): string {
  if (typeof body !== "string") {
    assert.fail("expected a string request body");
  }
  return body;
}

test("import and retract preserve graph epoch fences as exact strings", async () => {
  const { fetch, calls } = recordingFetch();
  const client = new LbbClient({
    baseUrl: "https://db.example.test",
    graph: "research",
    fetch,
  });
  const expectedGraphEpoch = "18446744073709551615";
  await client.import([], { expectedGraphEpoch });
  await client.retract({ entities: [] }, { expectedGraphEpoch });
  await client.graph("research").facts.import([], { expectedGraphEpoch });
  await client
    .graph("research")
    .retract({ entities: [] }, { expectedGraphEpoch });
  for (const call of calls) {
    const query = new URL(call.input).searchParams;
    assert.equal(query.get("expected_graph_epoch"), expectedGraphEpoch);
    assert.equal(query.get("graph"), "research");
  }
});

async function streamedBody(body: unknown): Promise<string> {
  const chunks: Uint8Array[] = [];
  const stream = body as {
    getReader?: () => {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
    };
    [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>;
  };
  if (stream.getReader) {
    const reader = stream.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value) chunks.push(next.value);
    }
  } else if (stream[Symbol.asyncIterator]) {
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
  } else {
    assert.fail("expected a streaming request body");
  }
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

function importJobStatus(
  state: Schemas["GraphImportJobState"],
): Schemas["GraphImportJobStatus"] {
  return {
    job_id: "import:job-1",
    state,
    progress: {
      upload_bytes: 42,
      bytes_processed: state === "succeeded" ? 42 : 20,
      lines_read: state === "succeeded" ? 2 : 1,
      triplets: state === "succeeded" ? 2 : 1,
      properties: 0,
      observations: 0,
      groups_committed: state === "succeeded" ? 1 : 0,
      error_count: 0,
    },
    enqueued_at_micros: 1,
    updated_at_micros: 2,
  };
}

test("submitImport capability-gates and streams NDJSON without concatenation", async () => {
  const { fetch, calls } = recordingFetch([
    {
      body: JSON.stringify({ capabilities: ["durable_import_jobs_v1"] }),
    },
    // The dry run that learns the kind of graph: a graph of records does not
    // know the probe's type.
    {
      status: 400,
      body: JSON.stringify({
        error: {
          code: "invalid_input",
          message: "unknown entity type 'Probe'",
        },
      }),
    },
    {
      status: 202,
      body: JSON.stringify({
        job_id: "import:job-1",
        state: "queued",
        idempotent_replay: false,
        upload_bytes: 42,
      }),
    },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  let produced = 0;
  async function* records() {
    produced += 1;
    yield {
      source: { type: "Service", key: "api", name: "api" },
      relation: "CALLS",
      target: { type: "Service", key: "db", name: "db" },
    };
    produced += 1;
    yield '{"type":"Service","name":"api","properties":{}}';
  }

  const accepted = await client.submitImport(records(), {
    idempotencyKey: "source-run:42",
  });

  assert.equal(accepted.job_id, "import:job-1");
  assert.equal(calls[0].input, "http://h/version?graph=main");
  assert.match(calls[1].input, /\/v1\/graph\/commit\?.*dry_run=true/);
  assert.equal(calls[2].init.duplex, "half");
  assert.equal(calls[2].init.headers?.["idempotency-key"], "source-run:42");
  assert.equal(calls[2].init.headers?.["content-type"], "application/x-ndjson");
  assert.ok(
    produced <= 1,
    "the stream may prefetch one record but must not concatenate the source",
  );
  const body = await streamedBody(calls[2].init.body);
  assert.equal(produced, 2);
  assert.equal(body.split("\n").filter(Boolean).length, 2);
});

test("submitImport never falls back when the capability is absent", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({ capabilities: [] }),
  });
  const client = new LbbClient({ baseUrl: "http://h", fetch });

  await assert.rejects(
    client.submitImport([], { idempotencyKey: "source-run:43" }),
    (error: unknown) =>
      error instanceof LbbCapabilityError &&
      error.capability === "durable_import_jobs_v1",
  );
  assert.equal(calls.length, 1);
  assert.equal(
    calls.some((call) => call.input.includes("/v1/graph/import")),
    false,
  );
});

test("submitImport rejects an empty source before posting a job", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({ capabilities: ["durable_import_jobs_v1"] }),
  });
  const client = new LbbClient({ baseUrl: "http://h", fetch });

  await assert.rejects(
    client.submitImport([], { idempotencyKey: "source-run:empty" }),
    /requires at least one NDJSON record or byte chunk/,
  );
  // The capability check and the dry run that learns the kind of graph, which
  // runs before the source is read. Nothing is posted as a job.
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.input, "http://h/version");
  assert.match(calls[1]!.input, /\/v1\/graph\/commit\?.*dry_run=true/);
});

test("waitForImportJob polls until committed ingestion succeeds", async () => {
  const { fetch, calls } = recordingFetch([
    {
      body: JSON.stringify({ capabilities: ["durable_import_jobs_v1"] }),
    },
    { body: JSON.stringify(importJobStatus("running")) },
    { body: JSON.stringify(importJobStatus("succeeded")) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", fetch });

  const status = await client.waitForImportJob("import:job-1", {
    pollIntervalMs: 0,
  });

  assert.equal(status.state, "succeeded");
  assert.equal(calls.length, 3);
  assert.match(calls[1].input, /job_id=import%3Ajob-1/);
});

test("metadata exposes only the bounded index detail option", async () => {
  const { fetch, calls } = recordingFetch();
  const client = new LbbClient({ baseUrl: "http://h", fetch });

  await client.metadata();
  assert.equal(calls[0].input, "http://h/v1/graph/metadata");

  await client.metadata({
    includeIndexes: false,
  });
  assert.match(calls[1].input, /^http:\/\/h\/v1\/graph\/metadata\?/);
  assert.match(calls[1].input, /include_indexes=false/);
  assert.equal(
    /include_objects|include_temporal_coverage/.test(calls[1].input),
    false,
  );
});

test("waitForPublished follows publication stages and returns the exact target", async () => {
  const status = (state: "building" | "current", published: number) => ({
    state,
    epoch: 1,
    head_seq: 7,
    target_seq: 7,
    published_seq: published,
    lag_commits: 7 - published,
    current_stage: state === "current" ? null : "rdf_build",
    last_progress_at_micros: 1,
    retry: {
      retry_after_ms: 0,
      eventual_read_available: published > 0,
      message: "poll",
    },
  });
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(status("building", 3)) },
    { body: JSON.stringify(status("current", 7)) },
  ]);
  const ready = await new LbbClient({
    baseUrl: "http://h",
    fetch,
  }).waitForPublished(7, { timeoutMs: 1_000, pollIntervalMs: 0 });
  assert.equal(ready.state, "current");
  assert.equal(ready.published_seq, 7);
  assert.equal(calls.length, 2);
  assert.match(calls[0].input, /\/v1\/graph\/publication-status/);
});

test("waitForPublished rejects invalid targets and polling budgets before reading", async () => {
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch: recordingFetch([]).fetch,
  });
  await assert.rejects(
    client.waitForPublished(-1),
    /non-negative safe integer/,
  );
  await assert.rejects(
    client.waitForPublished(1, { timeoutMs: Number.POSITIVE_INFINITY }),
    /timeoutMs must be a non-negative number/,
  );
  await assert.rejects(
    client.waitForPublished(1, { pollIntervalMs: -1 }),
    /pollIntervalMs must be a non-negative number/,
  );
});

test("waitForPublished surfaces a blocked publication immediately", async () => {
  const { fetch } = recordingFetch({
    body: JSON.stringify({
      state: "blocked",
      epoch: 1,
      head_seq: 7,
      target_seq: 7,
      published_seq: 3,
      lag_commits: 4,
      current_stage: "rdf_build",
      last_progress_at_micros: 1,
      retry: {
        retry_after_ms: 5_000,
        eventual_read_available: true,
        message: "operator action required",
      },
    }),
  });
  await assert.rejects(
    new LbbClient({ baseUrl: "http://h", fetch }).waitForPublished(7),
    /publication blocked at rdf_build/,
  );
});

test("waitForPublished reports the last lifecycle watermarks on timeout", async () => {
  const { fetch } = recordingFetch({
    body: JSON.stringify({
      state: "building",
      epoch: 1,
      head_seq: 9,
      target_seq: 9,
      published_seq: 7,
      lag_commits: 2,
      current_stage: "building",
      last_progress_at_micros: 1,
      retry: {
        retry_after_ms: 0,
        eventual_read_available: true,
        message: "poll",
      },
    }),
  });
  await assert.rejects(
    new LbbClient({ baseUrl: "http://h", fetch }).waitForPublished(9, {
      timeoutMs: 0,
      pollIntervalMs: 0,
    }),
    /state=building, head=9, target=9, published=7, stage=building/,
  );
});

test("graph.waitForPublished keeps publication polling in the graph scope", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      state: "current",
      epoch: 1,
      head_seq: 7,
      target_seq: 7,
      published_seq: 7,
      lag_commits: 0,
      current_stage: null,
      last_progress_at_micros: 1,
      retry: {
        retry_after_ms: 0,
        eventual_read_available: true,
        message: "current",
      },
    }),
  });
  const ready = await new LbbClient({ baseUrl: "http://h", fetch })
    .graph("perritos")
    .waitForPublished(7);
  assert.equal(ready.published_seq, 7);
  const url = new URL(calls[0].input);
  assert.equal(url.searchParams.get("graph"), "perritos");
});

test("waitForPublished returns during a continuous write burst once published_seq reaches targetSeq", async () => {
  const { fetch, calls } = recordingFetch([
    {
      body: JSON.stringify({
        state: "building",
        epoch: 1,
        head_seq: 12,
        target_seq: 12,
        published_seq: 5,
        lag_commits: 7,
        current_stage: "building",
        last_progress_at_micros: 1,
        retry: {
          retry_after_ms: 0,
          eventual_read_available: true,
          message: "poll",
        },
      }),
    },
    {
      body: JSON.stringify({
        state: "building",
        epoch: 1,
        head_seq: 16,
        target_seq: 16,
        published_seq: 8,
        lag_commits: 8,
        current_stage: "building",
        last_progress_at_micros: 2,
        retry: {
          retry_after_ms: 0,
          eventual_read_available: true,
          message: "poll",
        },
      }),
    },
  ]);
  const ready = await new LbbClient({
    baseUrl: "http://h",
    fetch,
  }).waitForPublished(7, { timeoutMs: 1_000, pollIntervalMs: 0 });
  assert.equal(ready.state, "building");
  assert.equal(ready.published_seq, 8);
  assert.equal(calls.length, 2);
});

test("waitForPublished returns if targetSeq is published even when a later commit is blocked", async () => {
  const { fetch } = recordingFetch({
    body: JSON.stringify({
      state: "blocked",
      epoch: 1,
      head_seq: 12,
      target_seq: 12,
      published_seq: 7,
      lag_commits: 5,
      current_stage: "building",
      last_progress_at_micros: 1,
      retry: {
        retry_after_ms: 5_000,
        eventual_read_available: true,
        message: "later commit blocked",
      },
    }),
  });
  const ready = await new LbbClient({
    baseUrl: "http://h",
    fetch,
  }).waitForPublished(7, { timeoutMs: 1_000, pollIntervalMs: 0 });
  assert.equal(ready.published_seq, 7);
});

test("waitForPublished(0) still waits for state === current", async () => {
  const { fetch, calls } = recordingFetch([
    {
      body: JSON.stringify({
        state: "building",
        epoch: 1,
        head_seq: 0,
        target_seq: 0,
        published_seq: 0,
        lag_commits: 0,
        current_stage: "building",
        last_progress_at_micros: 1,
        retry: {
          retry_after_ms: 0,
          eventual_read_available: false,
          message: "poll",
        },
      }),
    },
    {
      body: JSON.stringify({
        state: "current",
        epoch: 1,
        head_seq: 0,
        target_seq: 0,
        published_seq: 0,
        lag_commits: 0,
        current_stage: null,
        last_progress_at_micros: 2,
        retry: {
          retry_after_ms: 0,
          eventual_read_available: true,
          message: "current",
        },
      }),
    },
  ]);
  const ready = await new LbbClient({
    baseUrl: "http://h",
    fetch,
  }).waitForPublished(0, { timeoutMs: 1_000, pollIntervalMs: 0 });
  assert.equal(ready.state, "current");
  assert.equal(calls.length, 2);
});

test("activity reads the graph's background work in the graph scope", async () => {
  const activity: Schemas["GraphActivityResponse"] = {
    graph_id: "perritos",
    epoch: 0,
    observed_at_micros: 10,
    idle: false,
    head_seq: 3,
    published_seq: 2,
    target_seq: 3,
    lag_commits: 1,
    publication: "building",
    write_limit: {
      pending_commits: 1,
      max_pending_commits: 256,
      pending_bytes: 300,
      max_pending_bytes: 4294967296,
    },
    embeddings: [],
    items: [
      {
        id: "reconcile_rdf_graph:abc",
        kind: "publish",
        state: "running",
        stage: "building",
        subject: null,
        progress: { done: 4, total: 13, unit: "phases" },
        target_seq: 3,
        attempts: 1,
        enqueued_at_micros: 1,
        updated_at_micros: 2,
        finished_at_micros: null,
        error: null,
      },
    ],
  };
  const { fetch, calls } = recordingFetch({ body: JSON.stringify(activity) });
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const read = await client.graph("perritos").activity();
  assert.equal(read.idle, false);
  assert.equal(read.items[0]?.progress?.total, 13);
  assert.equal(calls[0].init.method, "GET");
  const url = new URL(calls[0].input);
  assert.equal(url.pathname, "/v1/graph/activity");
  assert.equal(url.searchParams.get("graph"), "perritos");
});

test("modelActivity reads one month of the stack's model activity", async () => {
  const counters = {
    calls: 2,
    items: 300,
    tokens_estimate: 9000,
    cost_micro_usd: 180,
    gpu_seconds: 0,
    errors: 0,
    last_at_ms: 1_790_000_000_000,
  };
  const model = {
    feature: "index" as const,
    provider: "openrouter",
    model: "openai/text-embedding-3-small",
  };
  const answer: Schemas["ModelActivityResponse"] = {
    month: "2026-09",
    months: ["2026-09", "2026-10"],
    managed: [{ ...model, label: "OpenAI text-embedding-3-small" }],
    totals: [{ ...model, ...counters, graphs: 1 }],
    by_day: [{ ...model, ...counters, day: "2026-09-30" }],
    by_graph: [{ ...model, ...counters, graph: "main" }],
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(answer) },
    { body: JSON.stringify({ ...answer, month: "2026-10" }) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const september = await client.modelActivity({ month: "2026-09" });
  assert.equal(september.totals[0]?.items, 300);
  assert.equal(september.by_graph[0]?.graph, "main");
  const current = await client.modelActivity();
  assert.equal(current.month, "2026-10");
  const [first, second] = calls.map((call) => new URL(call.input));
  assert.equal(calls[0].init.method, "GET");
  assert.equal(first.pathname, "/v1/models/activity");
  assert.equal(first.searchParams.get("month"), "2026-09");
  assert.equal(second.searchParams.has("month"), false);
});

test("modelBudget reads the limit, the spend and the state of a month", async () => {
  const answer: Schemas["ModelBudgetResponse"] = {
    month: "2026-11",
    months: ["2026-11"],
    recording: true,
    budget: {
      limit_micro_usd: 85_000_000,
      limit_source: "plan",
      plan: "we_pay",
      plan_allowance_micro_usd: 85_000_000,
      state: "warning",
      used_ratio: 0.9,
      warn_at_ratio: 0.8,
      resets_at: "2026-12-01T00:00:00Z",
      resets_at_ms: 1_795_000_000_000,
    },
    spent_micro_usd: 76_500_000,
    left_micro_usd: 8_500_000,
    calls: 10,
    errors: 0,
    unpriced_calls: 0,
    by_feature: [{ feature: "workflows", cost_micro_usd: 76_500_000 }],
    by_model: [
      {
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        cost_micro_usd: 76_500_000,
      },
    ],
    by_day: [{ day: "2026-11-10", cost_micro_usd: 76_500_000 }],
    complete: true,
    dropped_micro_usd: 0,
    dropped_keys: 0,
    partial: [{ dimension: "spent", reason: "training_not_in_dollars" }],
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(answer) },
    { body: JSON.stringify(answer) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const one = await client.modelBudget({ month: "2026-11" });
  assert.equal(one.budget.state, "warning");
  assert.equal(one.budget.limit_source, "plan");
  assert.equal(one.budget.plan, "we_pay");
  assert.equal(one.budget.plan_allowance_micro_usd, 85_000_000);
  assert.equal(one.left_micro_usd, 8_500_000);
  assert.equal(one.by_feature[0]?.feature, "workflows");
  await client.modelBudget();
  const [first, second] = calls.map((call) => new URL(call.input));
  assert.equal(calls[0].init.method, "GET");
  assert.equal(first.pathname, "/v1/models/budget");
  assert.equal(first.searchParams.get("month"), "2026-11");
  assert.equal(second.searchParams.has("month"), false);
});

test("dailyActivity reads the queries and the facts written per day and graph", async () => {
  const counts = {
    queries: 5,
    query_errors: 1,
    facts_added: 30,
    facts_removed: 2,
    workflow_runs: 3,
    last_at_ms: 1_790_000_000_000,
  };
  const answer: Schemas["DailyActivityResponse"] = {
    month: "2026-11",
    months: ["2026-10", "2026-11"],
    scope: "graph",
    recording: true,
    graph: "crm",
    other_graphs: false,
    totals: counts,
    by_day: [{ ...counts, day: "2026-11-10" }],
    by_graph: [{ ...counts, graph: "crm" }],
    by_day_graph: [{ ...counts, day: "2026-11-10", graph: "crm" }],
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(answer) },
    { body: JSON.stringify({ ...answer, scope: "environment" }) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const one = await client.dailyActivity({
    month: "2026-11",
    onlyGraph: "crm",
  });
  assert.equal(one.totals.queries, 5);
  assert.equal(one.totals.workflow_runs, 3);
  assert.equal(one.recording, true);
  assert.equal(one.by_day_graph[0]?.graph, "crm");
  await client.dailyActivity();
  const [first, second] = calls.map((call) => new URL(call.input));
  assert.equal(calls[0].init.method, "GET");
  assert.equal(first.pathname, "/v1/activity/daily");
  assert.equal(first.searchParams.get("month"), "2026-11");
  assert.equal(first.searchParams.get("only_graph"), "crm");
  assert.equal(second.searchParams.has("month"), false);
  assert.equal(second.searchParams.has("only_graph"), false);
  assert.equal(second.searchParams.has("only_namespace"), false);
});

test("dailyActivity reads an answer from a server that does not say whether it records", async () => {
  // A client newer than its server meets an answer from before `recording`
  // existed: absent is "not known", not an error and not `false`.
  const counts = {
    queries: 0,
    query_errors: 0,
    facts_added: 0,
    facts_removed: 0,
    last_at_ms: 0,
  };
  const answer: Schemas["DailyActivityResponse"] = {
    month: "2026-11",
    months: [],
    scope: "environment",
    other_graphs: false,
    totals: counts,
    by_day: [],
    by_graph: [],
    by_day_graph: [],
  };
  const { fetch } = recordingFetch([{ body: JSON.stringify(answer) }]);
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const one = await client.dailyActivity();
  assert.equal(one.recording, undefined);
  assert.equal(one.totals.queries, 0);
  assert.equal("recording" in one, false);
});

test("search reranks on request and reads and writes the graph's search settings", async () => {
  const settings: Schemas["SearchSettings"] = {
    rerank: true,
    rerank_available: true,
    rerank_model: { provider: "typesafe", id: "jev-latest", label: "Jev" },
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify({ hits: [] }) },
    { body: JSON.stringify(settings) },
    { body: JSON.stringify({ ...settings, rerank: false }) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  await client.embeddings.search({ text: "who handles refunds", rerank: true });
  const read = await client.embeddings.searchSettings();
  assert.equal(read.rerank_model?.label, "Jev");
  const written = await client.embeddings.setSearchSettings({ rerank: false });
  assert.equal(written.rerank, false);
  const routes = calls.map(
    (call) => `${call.init.method} ${new URL(call.input).pathname}`,
  );
  assert.deepEqual(routes, [
    "POST /v1/search",
    "GET /v1/search/settings",
    "PUT /v1/search/settings",
  ]);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    text: "who handles refunds",
    rerank: true,
  });
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), { rerank: false });
});

test("setSearchSettings sends the fields it names: a value sets, null resets", async () => {
  const settings: Schemas["SearchSettings"] = {
    rerank: true,
    rerank_depth: 60,
    probe_factor: 2,
    rerank_available: true,
  };
  const { fetch, calls } = recordingFetch({ body: JSON.stringify(settings) });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const written = await client.embeddings.setSearchSettings({
    rerank: true,
    rerank_depth: 60,
    blend: null,
    probe_factor: 2,
  });
  assert.equal(written.rerank_depth, 60);
  assert.equal(written.blend, undefined);
  await client.embeddings.setSearchSettings({ rerank_depth: undefined });
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(new URL(calls[0].input).pathname, "/v1/search/settings");
  // `null` reaches the wire as JSON null; an undefined field stays off it.
  assert.equal(
    stringBody(calls[0].init.body),
    '{"rerank":true,"rerank_depth":60,"blend":null,"probe_factor":2}',
  );
  assert.equal(stringBody(calls[1].init.body), "{}");
});

function tuningSession(
  overrides: Partial<Schemas["SearchTuningSession"]> = {},
): Schemas["SearchTuningSession"] {
  return {
    id: "t1",
    status: "queued",
    created_at_ms: 1_790_000_000_000,
    queries_choose: 0,
    queries_test: 0,
    graded_pairs: 0,
    judge_cost_micro_usd: 0,
    ...overrides,
  };
}

test("searchTuning starts, lists, reads and applies the graph's sessions", async () => {
  const done = tuningSession({
    status: "done",
    step: "test",
    queries_choose: 26,
    queries_test: 14,
    proposal: {
      variant: "r1v1",
      settings: { rerank: true, rerank_depth: 60 },
      test: {
        baseline_ndcg_at_10: 0.7,
        ndcg_at_10: 0.8,
        delta: 0.1,
        ci_low: 0.02,
        ci_high: 0.18,
        queries: 14,
      },
      latency_delta_ms: 40,
      cost_delta_micro_usd_per_search: 0,
    },
  });
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(tuningSession()) },
    { body: JSON.stringify(tuningSession({ id: "t2" })) },
    { body: JSON.stringify({ sessions: [done] }) },
    { body: JSON.stringify(done) },
    {
      body: JSON.stringify({
        ...done,
        applied_at_ms: 1_790_000_100_000,
        applied_by: "key:k1",
      }),
    },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const queued = await client.embeddings.searchTuning.start();
  assert.equal(queued.status, "queued");
  await client.embeddings.searchTuning.start({ queries: 12, rounds: 1 });
  const listed = await client.embeddings.searchTuning.list({ limit: 5 });
  assert.equal(listed.sessions[0]?.id, "t1");
  const session = await client.embeddings.searchTuning.get("t1");
  assert.equal(session.proposal?.settings.rerank_depth, 60);
  assert.equal(session.proposal?.test.ci_low, 0.02);
  const applied = await client.embeddings.searchTuning.apply("t1");
  assert.equal(applied.applied_by, "key:k1");

  const routes = calls.map((call) => {
    const url = new URL(call.input);
    return `${call.init.method} ${url.pathname}${url.search}`;
  });
  assert.deepEqual(routes, [
    "POST /v1/search/tuning?graph=main",
    "POST /v1/search/tuning?graph=main",
    "GET /v1/search/tuning?graph=main&limit=5",
    "GET /v1/search/tuning/get?graph=main&id=t1",
    "POST /v1/search/tuning/apply?graph=main&id=t1",
  ]);
  assert.equal(stringBody(calls[0].init.body), "{}");
  assert.deepEqual(JSON.parse(stringBody(calls[1].init.body)), {
    queries: 12,
    rounds: 1,
  });
  assert.equal(calls[4].init.body, undefined);
});

test("searchTuning.start spends the judge budget: no retry unless asked; apply retries", async () => {
  const busy = {
    status: 503,
    body: JSON.stringify({ error: { code: "api_error", message: "busy" } }),
  };
  const { fetch, calls } = recordingFetch([
    busy,
    busy,
    { body: JSON.stringify(tuningSession()) },
    busy,
    { body: JSON.stringify(tuningSession({ status: "done" })) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 1,
    retryDelayMs: 0,
  });
  await assert.rejects(client.embeddings.searchTuning.start(), LbbError);
  assert.equal(calls.length, 1, "a session spends the judge budget: no retry");
  await client.embeddings.searchTuning.start({}, { retry: true });
  assert.equal(calls.length, 3);
  await client.embeddings.searchTuning.apply("t1");
  assert.equal(calls.length, 5, "apply sets the same settings again");
});

function modelCheck(
  overrides: Partial<Schemas["ModelCheck"]> = {},
): Schemas["ModelCheck"] {
  const usage = {
    tokens_in: 8000,
    tokens_out: 3000,
    cache_read: 0,
    cache_write: 0,
    cost_micro_usd: 92_000,
    ms: 41_000,
  };
  return {
    v: 1,
    call: "00000001790000000000-n1-0000000001-0",
    job: "rerank",
    provider: "typesafe",
    model: "jev-latest",
    graph: "main",
    call_at_ms: 1_790_000_000_000,
    summary: "refund policy",
    judge: {
      provider: "anthropic",
      model: "claude-opus-5-5",
      effort: "xhigh",
      rubric: "relevance/1",
      verdict: "partly",
      score: 0.62,
      reason: "two of four hits answer the text",
      usage,
      at_ms: 1_790_000_050_000,
    },
    history: [],
    truth: { verdict: "partly", score: 0.62, by: "judge" },
    ...overrides,
  };
}

test("checks reads the call log and one call, and checks a call now", async () => {
  const call: Schemas["ModelCall"] = {
    id: "00000001790000000000-n1-0000000001-0",
    at_ms: 1_790_000_000_000,
    job: "rerank",
    provider: "typesafe",
    model: "jev-latest",
    graph: "main",
    origin: { route: "/v1/search" },
    input: { text: "refund policy", items: [] },
    output: { scores: [], order: [] },
    usage: {
      tokens_in: 120,
      tokens_out: 30,
      cache_read: 0,
      cache_write: 0,
      cost_micro_usd: 9,
      ms: 310,
    },
    ok: true,
    sampled: true,
  };
  const list: Schemas["ModelCallListResponse"] = {
    calls: [
      {
        id: call.id,
        at_ms: call.at_ms,
        job: "rerank",
        provider: "typesafe",
        model: "jev-latest",
        ok: true,
        sampled: true,
        summary: "refund policy",
        check: { verdict: "right", score: 0.9, by: "judge", reviewed: false },
      },
    ],
    next_after: call.id,
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(list) },
    { body: JSON.stringify({ calls: [] }) },
    { body: JSON.stringify({ call, check: modelCheck() }) },
    { body: JSON.stringify({ queued: true }) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const page = await client.checks.calls({
    job: "rerank",
    day: "2026-10-04",
    checked: false,
    limit: 20,
  });
  assert.equal(page.calls[0]?.check?.verdict, "right");
  assert.equal(page.next_after, call.id);
  await client.checks.calls({ after: call.id, checked: true });
  const detail = await client.checks.call(call.id);
  assert.equal(detail.call.origin.route, "/v1/search");
  assert.equal(detail.check?.judge.rubric, "relevance/1");
  const queued = await client.checks.checkCall(call.id);
  assert.equal(queued.queued, true);

  const [first, second, third, fourth] = calls.map(
    (entry) => new URL(entry.input),
  );
  assert.deepEqual(
    calls.map((entry) => entry.init.method),
    ["GET", "GET", "GET", "POST"],
  );
  assert.equal(first.pathname, "/v1/models/calls");
  assert.deepEqual(Object.fromEntries(first.searchParams), {
    graph: "main",
    job: "rerank",
    day: "2026-10-04",
    checked: "false",
    limit: "20",
  });
  assert.deepEqual(Object.fromEntries(second.searchParams), {
    graph: "main",
    checked: "true",
    after: call.id,
  });
  assert.equal(third.pathname, "/v1/models/calls/get");
  assert.equal(third.searchParams.get("id"), call.id);
  assert.equal(fourth.pathname, "/v1/models/calls/check");
  assert.equal(fourth.searchParams.get("id"), call.id);
  assert.equal(calls[3].init.body, undefined);
});

test("checks.checkCall spends the judge budget: no retry unless asked", async () => {
  const busy = {
    status: 503,
    body: JSON.stringify({ error: { code: "api_error", message: "busy" } }),
  };
  const { fetch, calls } = recordingFetch([
    busy,
    busy,
    { body: JSON.stringify({ queued: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 1,
    retryDelayMs: 0,
  });
  await assert.rejects(client.checks.checkCall("c1"), LbbError);
  assert.equal(calls.length, 1, "a check spends the judge budget: no retry");
  const queued = await client.checks.checkCall("c1", { retry: true });
  assert.equal(queued.queued, true);
  assert.equal(calls.length, 3);
});

test("checks lists, reviews, summarizes and exports the checks of a month", async () => {
  const summary: Schemas["ModelChecksSummary"] = {
    month: "2026-10",
    months: ["2026-09", "2026-10"],
    graph: "main",
    jobs: [
      {
        job: "rerank",
        provider: "typesafe",
        model: "jev-latest",
        checks: 4,
        score: 0.75,
        right: 2,
        partly: 1,
        wrong: 1,
        reviewed: 1,
        corrected: 1,
      },
    ],
    judge: {
      provider: "anthropic",
      model: "claude-opus-5-5",
      reviewed: 2,
      overruled: 1,
      agreement: 0.5,
    },
    budget: {
      day: "2026-10-04",
      cost_micro_usd: 92_000,
      limit_micro_usd: 2_000_000,
      checks: 1,
    },
    checker_available: true,
    calls: 40,
  };
  const corrected = modelCheck({
    review: {
      by: "key:k1",
      at_ms: 1_790_000_100_000,
      agree: false,
      verdict: "wrong",
      note: "the hits are about returns",
    },
    truth: { verdict: "wrong", score: 0, by: "person" },
  });
  const exported = [
    { call: null, check: modelCheck() },
    { call: null, check: corrected },
  ];
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify({ checks: [corrected], next_after: "c0" }) },
    {
      body: JSON.stringify(
        modelCheck({ review: { by: "key:k1", at_ms: 1, agree: true } }),
      ),
    },
    { body: JSON.stringify(corrected) },
    { body: JSON.stringify(summary) },
    {
      body: `${exported.map((line) => JSON.stringify(line)).join("\n")}\n`,
      headers: { "content-type": "application/x-ndjson" },
    },
    { body: "", headers: { "content-type": "application/x-ndjson" } },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const scoped = client.graph("crm").checks;

  const listed = await scoped.list({
    job: "rerank",
    month: "2026-10",
    verdict: "wrong",
    reviewed: true,
    limit: 10,
  });
  assert.equal(listed.checks[0]?.truth.by, "person");
  const agreed = await scoped.review(corrected.call, { agree: true });
  assert.equal(agreed.review?.agree, true);
  const reviewed = await scoped.review(corrected.call, {
    agree: false,
    verdict: "wrong",
    reference: { grades: { "https://x.test/e/a": 0 } },
    note: "the hits are about returns",
  });
  assert.equal(reviewed.truth.verdict, "wrong");
  const month = await scoped.summary({ month: "2026-10" });
  assert.equal(month.judge?.agreement, 0.5);
  assert.equal(month.jobs[0]?.corrected, 1);
  const lines = await scoped.export({ job: "rerank", month: "2026-10" });
  assert.equal(lines.length, 2);
  assert.equal(lines[0]?.call, null);
  assert.equal(lines[1]?.check.review?.verdict, "wrong");
  assert.deepEqual(await scoped.export(), [], "an empty month has no lines");

  const urls = calls.map((entry) => new URL(entry.input));
  assert.deepEqual(
    calls.map((entry, index) => `${entry.init.method} ${urls[index].pathname}`),
    [
      "GET /v1/models/checks",
      "POST /v1/models/checks/review",
      "POST /v1/models/checks/review",
      "GET /v1/models/checks/summary",
      "GET /v1/models/checks/export",
      "GET /v1/models/checks/export",
    ],
  );
  assert.deepEqual(Object.fromEntries(urls[0].searchParams), {
    graph: "crm",
    job: "rerank",
    month: "2026-10",
    verdict: "wrong",
    reviewed: "true",
    limit: "10",
  });
  assert.equal(urls[1].searchParams.get("id"), corrected.call);
  assert.equal(urls[1].searchParams.get("graph"), "crm");
  assert.deepEqual(JSON.parse(stringBody(calls[1].init.body)), { agree: true });
  assert.deepEqual(JSON.parse(stringBody(calls[2].init.body)), {
    agree: false,
    verdict: "wrong",
    reference: { grades: { "https://x.test/e/a": 0 } },
    note: "the hits are about returns",
  });
  assert.equal(urls[3].searchParams.get("month"), "2026-10");
  assert.deepEqual(Object.fromEntries(urls[4].searchParams), {
    graph: "crm",
    job: "rerank",
    month: "2026-10",
  });
  assert.equal(urls[5].search, "?graph=crm");
});

test("checks.diagnose finds why an answer was weak and diagnosis reads it back, typed", async () => {
  const diagnosis = {
    v: 2,
    call: "00000001794994178785-n58f4b7278fbf48ff-0000000003-1",
    question: "which groups work on topic X?",
    at_ms: 1_790_000_100_000,
    served_at_seq: 168,
    outcome: "broader_only",
    summary:
      'Your graph\'s closest match is "Cold fusion", which is broader than the question.',
    next_steps: [
      {
        kind: "accept_stand_in",
        text: "Correct the check.",
        iri: "https://x.test/topic/cf",
        reference: "The finest entity …",
      },
      {
        kind: "add_data",
        text: "Add finer entities.",
        iri: "https://x.test/topic/cf",
      },
    ],
    used: {
      iri: "https://x.test/topic/cf",
      label: "Cold fusion",
      probe: "reached",
      grade: 2,
      reached: true,
    },
    cause: "too_coarse",
    notes: [],
    evidence: [
      {
        iri: "https://x.test/topic/cf",
        label: "Cold fusion",
        probe: "reached",
        grade: 2,
        reached: true,
      },
    ],
    searched: ["researchtopic"],
    cost_micro_usd: 90_000,
    judge_model: "claude-opus-5-5",
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(diagnosis) },
    { body: JSON.stringify(diagnosis) },
  ]);
  const checks = new LbbClient({ baseUrl: "http://h", fetch }).graph(
    "crm",
  ).checks;
  const made = await checks.diagnose(diagnosis.call);
  const outcome: "missed" | "broader_only" | "answered_badly" | "not_in_graph" =
    made.outcome ?? "not_in_graph";
  assert.equal(outcome, "broader_only");
  assert.equal(made.next_steps?.[0]?.kind, "accept_stand_in");
  assert.equal(made.next_steps?.[0]?.reference, "The finest entity …");
  assert.equal(made.used?.label, "Cold fusion");
  assert.deepEqual(await checks.diagnosis(diagnosis.call), made);
  const urls = calls.map((entry) => new URL(entry.input));
  assert.deepEqual(
    calls.map((entry, index) => `${entry.init.method} ${urls[index].pathname}`),
    ["POST /v1/models/checks/diagnose", "GET /v1/models/checks/diagnosis"],
  );
  assert.deepEqual(Object.fromEntries(urls[0].searchParams), {
    graph: "crm",
    call: diagnosis.call,
  });
});

test("checks.answerTests starts a test of a next step, estimates it and waits for its verdict, typed", async () => {
  const call = "00000001794994178785-n58f4b7278fbf48ff-0000000003-1";
  const queued = {
    id: "atest_0123456789abcdef01234567",
    object: "answer_test",
    created: "2026-11-19T19:00:00Z",
    call,
    step: "tune_search",
    change: { kind: "ask_rerank" },
    status: "queued",
    warnings: [],
    replays: 2,
    max_cost_micro_usd: 15_000_000,
    estimate_micro_usd: 3_000_000,
    cost_micro_usd: 0,
    items: [],
  };
  const done = {
    ...queued,
    status: "done",
    verdict: "worked",
    failed: {
      items: 4,
      a: 0.25,
      b: 0.75,
      delta: 0.5,
      ci_low: 0.2,
      ci_high: 0.8,
    },
  };
  const estimate = {
    object: "answer_test_estimate",
    failed_items: 4,
    guard_items: 10,
    answers: 36,
    estimate_micro_usd: 3_000_000,
    max_cost_micro_usd: 15_000_000,
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(estimate) },
    { body: JSON.stringify(queued) },
    { body: JSON.stringify(queued) },
    { body: JSON.stringify(done) },
  ]);
  const tests = new LbbClient({ baseUrl: "http://h", fetch }).graph("crm")
    .checks.answerTests;
  const priced = await tests.estimate(call, { step: 0 });
  assert.equal(priced.answers, 36);
  const started = await tests.create(call, { step: 0 });
  assert.equal(started.change.kind, "ask_rerank");
  const ended = await tests.wait(started.id, { pollIntervalMs: 0 });
  const verdict: "worked" | "no_change" | "worse" | "too_few" | undefined =
    ended.verdict ?? undefined;
  assert.equal(verdict, "worked");
  const urls = calls.map((entry) => new URL(entry.input));
  assert.deepEqual(
    calls.map((entry, index) => `${entry.init.method} ${urls[index].pathname}`),
    [
      "POST /v1/models/checks/answer-tests/estimate",
      "POST /v1/models/checks/answer-tests",
      "GET /v1/models/checks/answer-tests/get",
      "GET /v1/models/checks/answer-tests/get",
    ],
  );
  assert.deepEqual(Object.fromEntries(urls[1].searchParams), {
    graph: "crm",
    call,
  });
  assert.equal(calls[1].init.body, JSON.stringify({ step: 0 }));
  assert.equal(urls[2].searchParams.get("id"), started.id);
});

test("trainSubmit enqueues a durable trainer job under the caller's key, trainJob polls it", async () => {
  const queued = {
    job_id: "train-7",
    status: "pending",
    graph: { tenant_id: "acme", graph_id: "main", branch_id: "main" },
    kind: "train_model",
    attempts: 0,
    enqueued_at_micros: 1,
    updated_at_micros: 1,
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(queued) },
    { body: JSON.stringify({ ...queued, status: "running", attempts: 1 }) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  const accepted = await client.trainSubmit(
    { kind: "retrieval_fusion" } as never,
    { idempotencyKey: "nightly-2026-10-03" }, // gitleaks:allow (a test idempotency key)
  );
  const running = await client.trainJob(accepted.job_id);

  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].input, "http://h/v1/models/train-jobs?graph=main");
  assert.equal(
    calls[0].init.headers?.["idempotency-key"],
    "nightly-2026-10-03",
  );
  assert.deepEqual(JSON.parse(stringBody(calls[0].init.body)), {
    kind: "retrieval_fusion",
  });
  assert.equal(calls[1].init.method, "GET");
  assert.equal(
    calls[1].input,
    "http://h/v1/models/train-jobs?graph=main&job_id=train-7",
  );
  assert.equal(running.status, "running");
  await assert.rejects(
    () => client.trainSubmit({} as never, { idempotencyKey: " " }),
    TypeError,
  );
  assert.equal(calls.length, 2);
});

test("entityDetail pins a commit and sends no valid-time selector", async () => {
  const { fetch, calls } = recordingFetch({ body: "{}" });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  await client.entityDetail({
    type: "Ticket",
    key: "4821",
    edges: 50,
    evidence: 3,
    asOfCommitSeq: 12,
  });

  const url = new URL(calls[0].input);
  assert.equal(url.pathname, "/v1/graph/entity");
  assert.equal(url.searchParams.get("evidence"), "3");
  assert.equal(url.searchParams.get("as_of_commit_seq"), "12");
  assert.equal(url.searchParams.get("key"), "4821");
  assert.equal(url.searchParams.has("as_of"), false);
});

test("entities.retrieve preserves exact RDF terms and sends versioned snapshot and schema selectors", async () => {
  const record = {
    object: "record",
    version: "records/1",
    complete: true,
    id: "https://example.org/people/alice",
    properties: [
      {
        subject: { "@id": "https://example.org/people/alice" },
        predicate: "https://example.org/id",
        object: {
          "@value": "9007199254740993",
          "@type": "http://www.w3.org/2001/XMLSchema#integer",
        },
      },
    ],
  };
  const { fetch, calls } = recordingFetch({ body: JSON.stringify(record) });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "people",
    fetch,
    defaultConsistency: "strong",
  });
  const result = await client.entities.retrieve({
    iri: record.id,
    asOfCommitSeq: 7,
    limits: { assertions: 20 },
  });
  assert.deepEqual(result, record);
  const first = new URL(calls[0].input);
  assert.equal(first.pathname, "/v1/graph/entity");
  assert.equal(first.searchParams.get("version"), "records/1");
  assert.equal(first.searchParams.get("iri"), record.id);
  assert.equal(first.searchParams.get("consistency"), "strong");
  assert.equal(first.searchParams.get("as_of_commit_seq"), "7");
  assert.equal(first.searchParams.get("max_assertions"), "20");
  await client.entities.retrieve({
    type: "Person",
    key: " a/é ",
    schemaRevision: "schema-v1:checked",
  });
  const keyed = new URL(calls[1].input);
  assert.equal(keyed.searchParams.get("key"), " a/é ");
  assert.equal(keyed.searchParams.get("schema_revision"), "schema-v1:checked");
});

test("namespace facts.create injects auth, scope, version, and idempotency", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      graph_created: false,
      idempotency_key: "ik_test_1",
      commit: {
        commit_seq: 1,
        visibility_token: "snap:1",
        observation_ids: [],
        entity_ids: [],
        edge_event_ids: [],
        indexed: false,
        idempotent_replay: false,
        no_op: true,
        skipped_edges: [],
      },
    }),
  });
  const client = new LbbClient({
    baseUrl: "http://h:7400/",
    apiKey: "lbb_sk_test_client",
    fetch,
  });

  const result = await client
    .graph("main")
    .facts.create({ triplets: [] }, { idempotencyKey: "ik_test_1" });
  assert.equal(result.commit.commit_seq, 1);
  assert.equal(result.commit.no_op, true);
  assert.deepEqual(result.commit.skipped_edges, []);

  const [call] = calls;
  assert.equal(call.input, "http://h:7400/v1/graph/commit?graph=main");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers?.authorization, "Bearer lbb_sk_test_client");
  assert.equal(call.init.headers?.["content-type"], "application/json");
  assert.equal(call.init.headers?.["lbb-version"], "2026-10-27");
  assert.equal(call.init.headers?.["idempotency-key"], "ik_test_1");
  assert.deepEqual(JSON.parse(stringBody(call.init.body)), { triplets: [] });
});

test("facts.create accepts flat and verbose entity properties and sends them unchanged", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({ commit: { commit_seq: 1 } }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const ticket = { type: "Ticket", key: "4821", name: "login fails after 3.1" };
  // The flat `{ field: value }` map the docs use must type-check as written.
  const flat: Schemas["TripletCommitFile"] = {
    entity_properties: [
      {
        ...ticket,
        properties: {
          description: "Sent back to the login screen.",
          priority: 2,
          score: 0.5,
          open: true,
          labels: ["auth", "3.1"],
          builds: [310, 311],
        },
      },
      {
        ...ticket,
        properties: [{ field: "priority", value: { i64: 2 } }],
      },
    ],
  };
  const invalid: Schemas["TripletCommitFile"] = {
    entity_properties: [
      {
        ...ticket,
        // @ts-expect-error a flat value is a scalar or an array, never a typed object
        properties: { priority: { i64: 2 } },
      },
    ],
  };
  void invalid;

  await client.graph("main").facts.create(flat, { idempotencyKey: "ik_flat" });

  assert.deepEqual(JSON.parse(stringBody(calls[0].init.body)), flat);
});

test("sparqlText sends row paging fields and exposes row_page", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      results: JSON.stringify({
        head: { vars: ["s"] },
        results: { bindings: [] },
      }),
      row_page: {
        returned: 50,
        total: 611,
        offset: 100,
        limit: 50,
        has_more: true,
        next_offset: 150,
      },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  const result = await client.sparqlText({
    query: "SELECT ?s WHERE { ?s ?p ?o }",
    limit: 50,
    offset: 100,
  });

  assert.equal(calls[0].input, "http://h/v1/query/sparql-text?graph=main");
  assert.deepEqual(JSON.parse(stringBody(calls[0].init.body)), {
    query: "SELECT ?s WHERE { ?s ?p ?o }",
    limit: 50,
    offset: 100,
  });
  assert.equal(result.row_page.returned, 50);
  assert.equal(result.row_page.total, 611);
  assert.equal(result.row_page.next_offset, 150);
});

test("sparqlText preserves snapshot-bound cursor continuation", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      results: "{}",
      next_cursor: "opaque-next",
      snapshot: { commit_seq: 7, compacted_seq: 7, served_at_seq: 7 },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const query =
    "SELECT ?s ?o { ?s <urn:title> ?o } ORDER BY LCASE(STR(?o)) STR(?s) LIMIT 25";
  const first = await client.sparqlText({ query, cursor: "" });
  await client.sparqlText({ query, cursor: first.next_cursor });
  assert.deepEqual(JSON.parse(stringBody(calls[0].init.body)), {
    query,
    cursor: "",
  });
  assert.deepEqual(JSON.parse(stringBody(calls[1].init.body)), {
    query,
    cursor: "opaque-next",
  });
  assert.equal(first.snapshot?.served_at_seq, 7);
});

test("commitDryRun sends dry_run=true and no idempotency key", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      dry_run: true,
      op_count: 2,
      triplets: 1,
      entity_properties: 0,
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  const result = await client.commitDryRun({ triplets: [] });

  assert.match(calls[0].input, /dry_run=true/);
  assert.equal(
    (calls[0].init.headers as Record<string, string>)["idempotency-key"],
    undefined,
  );
  assert.equal(result.dry_run, true);
  assert.equal(result.op_count, 2);
});

test("Base-family read methods are removed with their routes", () => {
  const { fetch } = recordingFetch({ body: "{}" });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const removed = [
    "entityNeighborhood",
    "entityTypeSample",
    "entityMetadata",
    "currentState",
    "history",
    "transitions",
    "why",
  ];
  for (const name of removed) {
    assert.equal(name in client, false, `${name} must be gone`);
  }
  assert.equal("sample" in client.entities, false);
  assert.equal("get" in client.entities, false);
});

test("entities.filterByAttributes builds structured SPARQL property filters", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      vars: ["svc"],
      solutions: [],
      groups: [],
      snapshot: {},
      row_page: {
        returned: 0,
        total: 0,
        offset: 0,
        limit: 50,
        has_more: false,
      },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  await client.entities.filterByAttributes({
    patterns: [
      {
        subject: { var: "svc" },
        predicate: "WRITES_TO",
        object: { var: "db" },
      },
    ],
    where: [
      { field: "slo", op: "ge", value: 0.99 },
      { var: "db", field: "tier", value: "prod" },
    ],
    select: ["svc"],
    limit: 25,
  });

  assert.equal(calls[0].input, "http://h/v1/query/sparql?graph=main");
  assert.deepEqual(JSON.parse(stringBody(calls[0].init.body)), {
    patterns: [
      {
        subject: { var: "svc" },
        predicate: "WRITES_TO",
        object: { var: "db" },
      },
    ],
    filters: [
      {
        compare: {
          op: "ge",
          left: { property: { var: "svc", field: "slo" } },
          right: { value: { f64: 0.99 } },
        },
      },
      {
        compare: {
          op: "eq",
          left: { property: { var: "db", field: "tier" } },
          right: { value: { str: "prod" } },
        },
      },
    ],
    select: ["svc"],
    limit: 25,
  });
});

test("ontologyView opts into per-relation counts only when asked", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({ relation_defs: [] }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  await client.ontologyView();
  await client.ontologyView({ counts: true });

  assert.equal(calls[0].input, "http://h/v1/ontology?graph=main");
  assert.match(calls[1].input, /^http:\/\/h\/v1\/ontology\?/);
  assert.match(calls[1].input, /counts=true/);
});

test("sparqlRows parses SELECT bindings into typed terms and flat rows", async () => {
  const { fetch } = recordingFetch({
    body: JSON.stringify({
      results: JSON.stringify({
        head: { vars: ["s", "o"] },
        results: {
          bindings: [
            {
              s: { type: "uri", value: "https://littlebigbrain.com/e/a" },
              o: { type: "literal", value: "Acme" },
            },
            // Sparse row: `o` unbound and omitted, per the spec.
            { s: { type: "uri", value: "https://littlebigbrain.com/e/b" } },
          ],
        },
      }),
      row_page: {
        returned: 2,
        total: 2,
        offset: 0,
        limit: 50,
        has_more: false,
      },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  const result = await client.sparqlRows({
    query: "SELECT ?s ?o WHERE { ?s ?p ?o }",
  });
  assert.deepEqual(result.vars, ["s", "o"]);
  assert.equal(result.boolean, null);
  assert.equal(result.bindings.length, 2);
  assert.equal(result.bindings[0].s.type, "uri");
  assert.deepEqual(result.rows, [
    { s: "https://littlebigbrain.com/e/a", o: "Acme" },
    { s: "https://littlebigbrain.com/e/b" },
  ]);
  // A plain strong read carries no snapshot block.
  assert.equal(result.snapshot, null);
});

const oneRowSparqlResults = JSON.stringify({
  head: { vars: ["s"] },
  results: { bindings: [{ s: { type: "uri", value: "x" } }] },
});

test("sparqlRows pins as_of_commit_seq and returns the served snapshot", async () => {
  const snapshot = {
    commit_seq: 9,
    compacted_seq: 9,
    as_of_commit_seq: 4,
    served_at_seq: 4,
  };
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({ results: oneRowSparqlResults, snapshot }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  const result = await client.sparqlRows({
    query: "SELECT ?s WHERE { ?s ?p ?o }",
    as_of_commit_seq: 4,
  });

  assert.deepEqual(JSON.parse(stringBody(calls[0].init.body)), {
    query: "SELECT ?s WHERE { ?s ?p ?o }",
    as_of_commit_seq: 4,
  });
  assert.deepEqual(result.rows, [{ s: "x" }]);
  assert.deepEqual(result.snapshot, snapshot);
});

test("sparqlText retries read_your_writes_pending until the floor is served", async () => {
  // A read right after a write: publication does not cover the floor yet, so
  // the server answers 429 with a Retry-After. The query is read-only, so the
  // client waits and asks again.
  const { fetch, calls } = recordingFetch([
    {
      status: 429,
      headers: { "retry-after": "0" },
      body: JSON.stringify({
        error: { code: "read_your_writes_pending", retryable: true },
      }),
    },
    {
      body: JSON.stringify({
        results: oneRowSparqlResults,
        snapshot: { commit_seq: 12, compacted_seq: 12, served_at_seq: 12 },
      }),
    },
  ]);
  const events: LbbRetryEvent[] = [];
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "main",
    fetch,
    retryDelayMs: 0,
    onRetry: (event) => events.push(event),
  });

  const result = await client.sparqlRows(
    { query: "SELECT ?s WHERE { ?s ?p ?o }" },
    { consistency: "eventual", minIndexedSeq: 12 },
  );

  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].input,
    "http://h/v1/query/sparql-text?graph=main&consistency=eventual&min_indexed_seq=12",
  );
  assert.deepEqual(
    events.map((event) => event.errorCode),
    ["read_your_writes_pending"],
  );
  assert.equal(result.snapshot?.served_at_seq, 12);
});

test("sparqlText does not retry a server error or a network failure", async () => {
  // Only a 429 is retried: the server refused the query before it ran. A
  // query that timed out (503) or a lost connection would run again.
  const { fetch, calls } = recordingFetch([
    {
      status: 503,
      body: JSON.stringify({ error: { code: "query_deadline_exceeded" } }),
    },
    { body: JSON.stringify({ results: oneRowSparqlResults }) },
  ]);
  const client = new LbbClient({ baseUrl: "http://h", fetch, retryDelayMs: 0 });
  await assert.rejects(
    () => client.sparqlText({ query: "SELECT ?s WHERE { ?s ?p ?o }" }),
    (error: unknown) =>
      error instanceof LbbError && error.code === "query_deadline_exceeded",
  );
  assert.equal(calls.length, 1);

  let attempts = 0;
  const refusing = new LbbClient({
    baseUrl: "http://h",
    retryDelayMs: 0,
    fetch: async () => {
      attempts += 1;
      throw new Error("connection reset");
    },
  });
  await assert.rejects(
    () => refusing.sparqlText({ query: "SELECT ?s WHERE { ?s ?p ?o }" }),
    /connection reset/,
  );
  assert.equal(attempts, 1);
});

test("parseSparqlResults surfaces the ASK boolean", () => {
  const parsed = parseSparqlResults({
    results: JSON.stringify({ head: {}, boolean: true }),
    row_page: { returned: 0, total: 0, offset: 0, limit: 0, has_more: false },
  });
  assert.equal(parsed.boolean, true);
  assert.deepEqual(parsed.rows, []);
});

test("search.feedback posts labels with idempotency", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      accepted: 1,
      commit_seq: 2,
      visibility_token: "acme:main:main:0:2",
      feedback_graph: {
        tenant_id: "acme",
        graph_id: "__lbb_feedback",
        branch_id: "main",
      },
      idempotent_replay: false,
    }),
  });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "crm",
    fetch,
  });
  await client.search.feedback(
    {
      query: "identity records",
      labels: [
        {
          target: {
            kind: "entity",
            entity: { entity_type: "ACCOUNT", name: "Acme" },
          },
          grade: 3,
        },
      ],
    },
    { idempotencyKey: "fb_1" },
  );

  const [call] = calls;
  assert.equal(call.input, "http://h/v1/search/feedback?graph=crm");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers?.["idempotency-key"], "fb_1");
  assert.deepEqual(JSON.parse(stringBody(call.init.body)), {
    query: "identity records",
    labels: [
      {
        target: {
          kind: "entity",
          entity: { entity_type: "ACCOUNT", name: "Acme" },
        },
        grade: 3,
      },
    ],
  });
});

test("typed suggestion adoption posts a replay-safe trainable signal", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      accepted: 1,
      receipt_id: "signal-receipt:r1",
      event_id: "signal-event:r1:0",
      replayed: false,
      accepted_count: 1,
      trainable_count: 1,
      excluded_count: 0,
      exclusions: {},
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const ack = await client.suggestionAdopted(
    {
      v: 1,
      suggestion_id: "s-1",
      candidate_id: "c-1",
      prefix: "sto",
      text: "STORES",
      rank: 0,
    },
    { idempotencyKey: "suggestion-retry-1" },
  );
  assert.equal(ack.trainable_count, 1);
  assert.equal(
    calls[0].init.headers?.["idempotency-key"],
    "suggestion-retry-1",
  );
  assert.equal(calls[0].input, "http://h/v1/signals");
});

test("search.feedbackExport reads scoped feedback rows", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      rows: [],
      counts: {},
      graph: {},
      feedback_graph: {},
    }),
  });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "crm",
    fetch,
  });
  await client.search.feedbackExport();
  assert.equal(calls[0].input, "http://h/v1/search/feedback/export?graph=crm");
  assert.equal(calls[0].init.method, "GET");
});

test("search.feedbackSummary reads scoped feedback administration counts", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      raw_events: 0,
      deduped_events: 0,
      grades: {},
      splits: {},
      graph: {},
      feedback_graph: {},
    }),
  });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "crm",
    fetch,
  });
  await client.search.feedbackSummary();
  assert.equal(calls[0].input, "http://h/v1/search/feedback/summary?graph=crm");
  assert.equal(calls[0].init.method, "GET");
});

test("entities namespace encodes detail lookups", async () => {
  const entity = { id: "01", type: "SERVICE", name: "billing-api" };
  const snapshot = { commit_seq: 3, indexed_seq: 0 };
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({
      snapshot,
      entity,
      attributes: { status: "synced" },
      metadata: {
        snapshot,
        entity,
        last_commit: 3,
        object_hash: "blake3:test",
        object_key: "wal/test.graphwal.zst",
        object_kind: "wal",
      },
      current_state: [],
      outgoing: [],
      incoming: [],
      history: [],
      observations: [],
    }),
  });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "main",
    fetch,
  });
  const detail = await client.entities.detail({
    type: "SERVICE",
    name: "billing-api",
    key: "service/billing",
    consistency: "strong",
    edges: 20,
    asOfCommitSeq: 3,
  });

  const input = calls[0].input;
  assert.match(input, /^http:\/\/h\/v1\/graph\/entity\?/);
  assert.match(input, /graph=main/);
  assert.match(input, /type=SERVICE/);
  assert.match(input, /name=billing-api/);
  assert.match(input, /key=service%2Fbilling/);
  assert.match(input, /consistency=strong/);
  assert.match(input, /edges=20/);
  assert.match(input, /as_of_commit_seq=3/);
  assert.equal(detail.attributes?.status, "synced");
});

test("ontology conformance passes the result window", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({ conforms: true, result_count: 0 }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  await client.ontology.conformance({ consistency: "eventual", limit: 2000 });
  await client.ontology.conformance({ consistency: "eventual" });

  assert.equal(
    calls[0].input,
    "http://h/v1/ontology/conformance?graph=main&consistency=eventual&limit=2000",
  );
  assert.equal(
    calls[1].input,
    "http://h/v1/ontology/conformance?graph=main&consistency=eventual",
  );
});

test("schema namespace reads metadata and publishes without request-time audit", async () => {
  const { fetch, calls } = recordingFetch({
    body: JSON.stringify({ activated: true }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  await client.schema.view();
  await client.schema.publish({
    desired_mode: "warn",
    shapes: { source: "@prefix sh: <http://www.w3.org/ns/shacl#> ." },
  });

  assert.equal(calls[0].input, "http://h/v1/schema?graph=main");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[1].input, "http://h/v1/schema/publish?graph=main");
  assert.equal(calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(stringBody(calls[1].init.body)), {
    desired_mode: "warn",
    shapes: { source: "@prefix sh: <http://www.w3.org/ns/shacl#> ." },
  });
});

test("model dataset routes remain public", async () => {
  const { fetch, calls } = recordingFetch({ body: "{}" });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });

  await client.shadowEval({ queries: [], challenger: {} });
  await client.suggestDataset({ limit: 12, splitSeq: 9 });
  await client.extractorDataset({ limit: 13, splitSeq: 10 });

  assert.deepEqual(
    calls.map((call) => call.input),
    [
      "http://h/v1/models/shadow-eval?graph=main",
      "http://h/v1/models/suggest-dataset?graph=main&limit=12&split_seq=9",
      "http://h/v1/models/extractor-dataset?graph=main&limit=13&split_seq=10",
    ],
  );
  for (const removed of [
    "plannerDataset",
    "plannerPreferenceDataset",
    "promotePlanner",
  ]) {
    assert.equal(
      removed in client,
      false,
      `LbbClient must not expose ${removed}`,
    );
  }
});

test("creates a graph with a scoped v1 URL", async () => {
  const { fetch, calls } = recordingFetch();
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "research",
    fetch,
  });

  await client.createGraph();

  assert.equal(calls[0].input, "http://h/v1/graph/create?graph=research");
  assert.equal(calls[0].init.method, "POST");
});

test("uses the whole-graph delete route", async () => {
  const { fetch, calls } = recordingFetch({ body: "{}" });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "research",
    fetch,
  });

  await client.deleteGraph({ confirm: "research" });

  assert.equal(
    calls[0].input,
    "http://h/v1/graph/delete?graph=research&confirm=research",
  );
  assert.equal(calls[0].init.method, "POST");
});

test("rawRequest returns request metadata", async () => {
  const { fetch } = recordingFetch({
    body: JSON.stringify({ ok: true }),
    headers: { "x-request-id": "req_123", "lbb-version": "2026-07-23" },
  });
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  const response = await client.rawRequest<{ ok: boolean }>(
    "GET",
    "/v1/status",
  );

  assert.deepEqual(response.data, { ok: true });
  assert.equal(response.status, 200);
  assert.equal(response.requestId, "req_123");
  assert.equal(response.version, "2026-07-23");
});

test("retries retryable failures", async () => {
  const { fetch, calls } = recordingFetch([
    {
      status: 503,
      body: JSON.stringify({ error: { message: "retry", code: "api_error" } }),
    },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 1,
    retryDelayMs: 0,
  });

  await client.status();
  assert.equal(calls.length, 2);
});

test("retries network failures for safe reads", async () => {
  let attempts = 0;
  const fetch: FetchLike = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("connection reset");
    return { ok: true, status: 200, text: async () => '{"ok":true}' };
  };
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 1,
    retryDelayMs: 0,
  });

  await client.status();
  assert.equal(attempts, 2);
});

test("aborts requests at the configured per-attempt timeout", async () => {
  const fetch: FetchLike = async (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(new Error("aborted")),
        {
          once: true,
        },
      );
    });
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 0,
    timeoutMs: 5,
  });

  await assert.rejects(
    () => client.status(),
    (error: unknown) => error instanceof Error && error.name === "TimeoutError",
  );
});

test("invalid success JSON includes response context", async () => {
  const { fetch } = recordingFetch({
    status: 200,
    body: "not-json",
    headers: { "x-request-id": "req_bad_json" },
  });
  const client = new LbbClient({ baseUrl: "http://h", fetch });

  await assert.rejects(
    () => client.status(),
    (error: unknown) =>
      error instanceof SyntaxError &&
      error.message.includes("HTTP 200") &&
      error.message.includes("req_bad_json"),
  );
});

test("does not retry unsafe writes without an idempotency key", async () => {
  const { fetch, calls } = recordingFetch([
    {
      status: 503,
      body: JSON.stringify({ error: { message: "retry", code: "api_error" } }),
    },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 1,
    retryDelayMs: 0,
  });

  await assert.rejects(() => client.graph("main").create());
  assert.equal(calls.length, 1);
});

test("retries idempotency-keyed writes", async () => {
  const { fetch, calls } = recordingFetch([
    {
      status: 503,
      body: JSON.stringify({ error: { message: "retry", code: "api_error" } }),
    },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 1,
    retryDelayMs: 0,
  });

  await client
    .graph("main")
    .facts.create({ triplets: [] }, { idempotencyKey: "retry-safe" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers?.["idempotency-key"], "retry-safe");
  assert.equal(calls[1].init.headers?.["idempotency-key"], "retry-safe");
});

test("retryable:false body short-circuits retries", async () => {
  // A 429 the server marks terminal (`retryable: false`, e.g. a durable quota
  // rejection) is surfaced at once, not retried to the budget.
  const { fetch, calls } = recordingFetch([
    {
      status: 429,
      body: JSON.stringify({
        error: { code: "training_budget_exceeded", retryable: false },
      }),
    },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 5,
    retryDelayMs: 0,
  });
  await assert.rejects(
    () => client.status(),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 429 &&
      error.retryable === false,
  );
  assert.equal(calls.length, 1); // terminal body ⇒ no retry
});

test("deadline budget binds before the retry count", async () => {
  // retryBudgetMs 0 under a 5s advertised Retry-After ⇒ surface the first 429
  // instead of burning any of the five allowed retries.
  const { fetch, calls } = recordingFetch([
    {
      status: 429,
      headers: { "retry-after": "5" },
      body: JSON.stringify({ error: { code: "ingest_busy" } }),
    },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 5,
    retryDelayMs: 0,
    retryBudgetMs: 0,
  });
  await assert.rejects(
    () => client.status(),
    (error: unknown) => error instanceof LbbError && error.status === 429,
  );
  assert.equal(calls.length, 1);
});

const COMMIT_IN_PROGRESS = {
  status: 429,
  headers: { "retry-after": "0" },
  body: JSON.stringify({
    error: {
      type: "api_error",
      code: "commit_in_progress",
      message:
        "Your commit is still running. Send the same request with the same Idempotency-Key.",
      retryable: true,
      retry_after_seconds: 2,
    },
  }),
};

test("429 commit_in_progress sends the same key and body again and spends no retry", async () => {
  const { fetch, calls } = recordingFetch([
    COMMIT_IN_PROGRESS,
    COMMIT_IN_PROGRESS,
    COMMIT_IN_PROGRESS,
    { status: 200, body: JSON.stringify({ replayed: true, commit_seq: 7 }) },
  ]);
  const events: LbbRetryEvent[] = [];
  // No retry and no retry budget: only the commit's own wait is left.
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "main",
    fetch,
    maxRetries: 0,
    retryBudgetMs: 0,
    retryDelayMs: 0,
    onRetry: (event) => events.push(event),
  });
  const body = { triplets: [] };
  const result = await client.request<{
    replayed: boolean;
    commit_seq: number;
  }>("POST", "/v1/graph/commit", { body, idempotencyKey: "commit-1" });
  assert.equal(result.replayed, true);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.init.body, calls[0].init.body);
    assert.equal(
      (call.init.headers as Record<string, string>)["idempotency-key"],
      "commit-1",
    );
  }
  assert.deepEqual(
    events.map((event) => [event.status, event.errorCode]),
    [
      [429, "commit_in_progress"],
      [429, "commit_in_progress"],
      [429, "commit_in_progress"],
    ],
  );
});

test("commit waits for 429 commit_in_progress and returns the replay", async () => {
  const { fetch, calls } = recordingFetch([
    COMMIT_IN_PROGRESS,
    { status: 200, body: JSON.stringify({ replayed: true, commit_seq: 9 }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "main",
    fetch,
    maxRetries: 0,
    retryBudgetMs: 0,
    retryDelayMs: 0,
  });
  const result = await client.commit(
    {
      triplets: [],
      replace_owned: { subjects: [], relations: [], properties: [] },
    },
    { idempotencyKey: "commit-2" },
  );
  assert.equal(result.replayed, true);
  assert.equal(result.commitSeq, 9);
  assert.equal(calls.length, 2);
});

test("commit_in_progress past commitWaitMs throws the retryable error", async () => {
  const { fetch, calls } = recordingFetch({
    status: 429,
    headers: { "retry-after": "1" },
    body: COMMIT_IN_PROGRESS.body,
  });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "main",
    fetch,
    maxRetries: 6,
    retryDelayMs: 0,
    // The 1-second wait does not fit the bound: the answer is thrown at once.
    commitWaitMs: 500,
  });
  await assert.rejects(
    () =>
      client.request("POST", "/v1/graph/commit", {
        body: { triplets: [] },
        idempotencyKey: "commit-3",
      }),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 429 &&
      error.code === "commit_in_progress" &&
      error.retryable === true &&
      error.retryAfterSeconds === 2,
  );
  // The six retries of the client were not spent either.
  assert.equal(calls.length, 1);
});

test("commit_in_progress is not waited for when the request takes no retry", async () => {
  const { fetch, calls } = recordingFetch(COMMIT_IN_PROGRESS);
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "main",
    fetch,
    retryDelayMs: 0,
  });
  await assert.rejects(
    () =>
      client.request("POST", "/v1/graph/commit", {
        body: { triplets: [] },
        idempotencyKey: "commit-4",
        retry: false,
      }),
    (error: unknown) =>
      error instanceof LbbError && error.code === "commit_in_progress",
  );
  assert.equal(calls.length, 1);
});

test("naked LB 5xx (no envelope) is retried with backoff", async () => {
  const { fetch, calls } = recordingFetch([
    { status: 502, body: "<html>502 Bad Gateway</html>" },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 3,
    retryDelayMs: 0,
  });
  await client.status();
  assert.equal(calls.length, 2);
});

test("onRetry surfaces each absorbed retry", async () => {
  const events: LbbRetryEvent[] = [];
  const { fetch } = recordingFetch([
    { status: 429, body: JSON.stringify({ error: { code: "ingest_busy" } }) },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const client = new LbbClient({
    baseUrl: "http://h",
    fetch,
    maxRetries: 3,
    retryDelayMs: 0,
    onRetry: (event) => events.push(event),
  });
  await client.status();
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 429);
  assert.equal(events[0].errorCode, "ingest_busy");
  assert.equal(events[0].attempt, 1);
  assert.ok(events[0].delayMs >= 0);
});

test("throws typed LbbError on structured errors", async () => {
  const { fetch } = recordingFetch({
    status: 401,
    body: JSON.stringify({
      error: {
        type: "auth_error",
        code: "unauthorized",
        message: "missing bearer",
        param: null,
        request_id: "req_body",
        doc_url: "https://littlebigbrain.com/errors/unauthorized",
        retryable: true,
        retry_after_seconds: 2,
      },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  await assert.rejects(
    () => client.status(),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 401 &&
      error.code === "unauthorized" &&
      error.type === "auth_error" &&
      error.requestId === "req_body" &&
      error.retryable === true &&
      error.retryAfterSeconds === 2 &&
      error.message === "missing bearer",
  );
});

test("requires an explicit non-empty baseUrl", () => {
  assert.throws(() => new LbbClient({ baseUrl: "" }), /copy endpoint_url/);
});

test("preserves composite endpoint error codes with migration guidance", async () => {
  const { fetch } = recordingFetch({
    status: 421,
    body: JSON.stringify({
      error: {
        type: "routing_error",
        code: "stack_endpoint_required",
        message: "use the composite stack endpoint",
      },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  await assert.rejects(
    () => client.status(),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 421 &&
      error.code === "stack_endpoint_required" &&
      error.endpointHint?.includes("endpoint_url") === true,
  );
});

test("composite-endpoint 421/403 are terminal — the hint is never masked by retries", async () => {
  // Misdirection (421) and authorization (403) are not retryable by status
  // (only 429/5xx are). A retry would waste the budget and delay the actionable
  // endpoint hint, so a generous retry budget must be spent on exactly ONE
  // attempt. This pins that contract against a future retry-classification drift.
  for (const { status, code } of [
    { status: 421, code: "stack_endpoint_required" },
    { status: 403, code: "stack_endpoint_mismatch" },
    { status: 421, code: "environment_endpoint_required" },
    { status: 403, code: "environment_endpoint_mismatch" },
  ]) {
    const { fetch, calls } = recordingFetch({
      status,
      body: JSON.stringify({
        error: { type: "routing_error", code, message: "misrouted" },
      }),
    });
    const client = new LbbClient({
      baseUrl: "http://h",
      fetch,
      maxRetries: 5,
      retryDelayMs: 0,
    });
    await assert.rejects(
      () => client.status(),
      (error: unknown) =>
        error instanceof LbbError &&
        error.status === status &&
        error.code === code &&
        error.endpointHint !== undefined,
    );
    assert.equal(calls.length, 1);
  }
});

test("facts.import serializes lines to NDJSON with batch/strict params", async () => {
  const { fetch, calls } = recordingFetch({
    status: 200,
    body: JSON.stringify({
      graph_created: false,
      lines_read: 2,
      triplets: 1,
      properties: 1,
      batches: 1,
      error_count: 0,
      published_generation: {
        job_id: "job-publish-1",
        disposition: "queued",
        status: "pending",
        due_seq: 7,
      },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const result = await client.graph("main").facts.import(
    [
      {
        source: { type: "Author", name: "Ada", key: "orcid:1" },
        relation: "AFFILIATED_WITH",
        target: { type: "University", name: "Cambridge", key: "ror:1" },
      },
      {
        type: "Author",
        name: "Ada",
        key: "orcid:1",
        properties: { h_index: 52 },
      },
    ],
    { batch: 500, strict: true },
  );
  assert.equal(result.triplets, 1);
  const call = calls[0];
  assert.match(call.input, /\/v1\/graph\/import\?/);
  assert.match(call.input, /batch=500/);
  assert.match(call.input, /strict=true/);
  assert.equal(result.published_generation?.due_seq, 7);
  assert.equal(call.init.headers?.["content-type"], "application/x-ndjson");
  assert.match(call.init.headers?.["idempotency-key"] ?? "", /^import:/);
  // Body is newline-delimited JSON, one object per line.
  const lines = stringBody(call.init.body).split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).relation, "AFFILIATED_WITH");
  assert.equal(JSON.parse(lines[1]).properties.h_index, 52);
});

test("facts.importRdf posts N-Triples through the native RDF endpoint", async () => {
  const { fetch, calls } = recordingFetch({
    status: 200,
    body: JSON.stringify({
      graph_created: false,
      lines_read: 1,
      triples_read: 1,
      resource_triples: 1,
      literal_triples: 0,
      duplicate_resource_triples: 0,
      duplicate_literal_triples: 0,
      imported_triplets: 1,
      batches: 1,
      predicate_count: 1,
      predicates: [],
      error_count: 0,
      published_generation: {
        job_id: "job-publish-rdf-1",
        disposition: "coalesced",
        status: "pending",
        due_seq: 8,
      },
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const body = "<http://ex/s> <http://ex/p> <http://ex/o> .\n";
  const result = await client.graph("main").facts.importRdf(body, {
    batch: 500,
    strict: true,
    blankNodeScope: "document-42",
    resourceType: "RdfResource",
    edgeIdempotency: "append",
  });
  assert.equal(result.imported_triplets, 1);
  const call = calls[0];
  assert.match(call.input, /\/v1\/graph\/import\/rdf\?/);
  assert.match(call.input, /batch=500/);
  assert.match(call.input, /strict=true/);
  assert.match(call.input, /blank_node_scope=document-42/);
  assert.match(call.input, /format=ntriples/);
  assert.match(call.input, /resource_type=RdfResource/);
  assert.match(call.init.headers?.["idempotency-key"] ?? "", /^import-rdf:/);
  assert.match(call.input, /edge_idempotency=append/);
  assert.equal(result.published_generation?.due_seq, 8);
  assert.equal(call.init.headers?.["content-type"], "application/n-triples");
  assert.equal(call.init.body, body);
});

test("facts.importRdf selects Turtle and forwards its base IRI", async () => {
  const { fetch, calls } = recordingFetch({
    status: 200,
    body: JSON.stringify({ imported_triplets: 1 }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const body = "@prefix ex: <http://ex/> . ex:s ex:p ex:o .";
  const result = await client.graph("main").facts.importRdf(body, {
    format: "turtle",
    baseIri: "http://base/",
    graphUri: "http://ex/graph",
  });
  assert.equal(result.imported_triplets, 1);
  const call = calls[0];
  assert.match(call.input, /format=turtle/);
  assert.match(call.input, /base_iri=http%3A%2F%2Fbase%2F/);
  assert.match(call.input, /graph_uri=http%3A%2F%2Fex%2Fgraph/);
  assert.equal(call.init.headers?.["content-type"], "text/turtle");
  assert.equal(call.init.body, body);
});

test("facts.importRdfMany defers intermediates and publishes only the final document", async () => {
  const response = (seq: number, final: boolean) => ({
    batches: 1,
    committed_commit_seq: seq,
    duplicate_literal_triples: 0,
    duplicate_resource_triples: 0,
    error_count: 0,
    graph_created: false,
    imported_triplets: 1,
    lines_read: 1,
    literal_triples: 0,
    predicate_count: 1,
    resource_triples: 1,
    triples_read: 1,
    published_generation: final
      ? {
          job_id: "publication",
          disposition: "queued",
          status: "pending",
          due_seq: seq,
        }
      : null,
  });
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(response(1, false)) },
    { body: JSON.stringify(response(2, false)) },
    { body: JSON.stringify(response(3, true)) },
  ]);
  const result = await new LbbClient({ baseUrl: "http://h", fetch })
    .graph("main")
    .facts.importRdfMany(
      [
        { rdf: "<a> <p> <b> .", options: { format: "turtle" } },
        { rdf: "<b> <p> <c> .", options: { format: "turtle" } },
        { rdf: "<c> <p> <d> .", options: { format: "turtle" } },
      ],
      { idempotencyKey: "perritos" },
    );
  assert.equal(result.finalSequence, 3);
  assert.equal(result.publication?.due_seq, 3);
  assert.match(calls[0].input, /build=false/);
  assert.match(calls[1].input, /build=false/);
  assert.match(calls[2].input, /build=true/);
  assert.equal(calls[0].init.headers?.["idempotency-key"], "perritos:1");
  assert.equal(calls[2].init.headers?.["idempotency-key"], "perritos:3");
});

test("facts.importRdfMany rejects an empty document list before importing", async () => {
  const { fetch, calls } = recordingFetch([]);
  await assert.rejects(
    new LbbClient({ baseUrl: "http://h", fetch })
      .graph("main")
      .facts.importRdfMany([]),
    /requires at least one document/,
  );
  assert.equal(calls.length, 0);
});

test("graph.retract posts edge/entity retractions", async () => {
  const { fetch, calls } = recordingFetch({
    status: 200,
    body: JSON.stringify({
      commit_seq: 4,
      visibility_token: "tok",
      retracted_edges: 1,
      retracted_entities: 0,
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const result = await client.graph("main").retract({
    edges: [
      {
        source: { type: "Author", name: "Ada" },
        relation: "AFFILIATED_WITH",
        target: { type: "University", name: "Cambridge" },
      },
    ],
  });
  assert.equal(result.retracted_edges, 1);
  assert.match(calls[0].input, /\/v1\/graph\/retract\?graph=main/);
  assert.equal(calls[0].init.method, "POST");
  assert.ok(
    calls[0].init.headers?.["idempotency-key"],
    "retract gets an idempotency key",
  );
});

test("forkGraph enqueues a copy with confirm pinned to the destination", async () => {
  const { fetch, calls } = recordingFetch({
    status: 200,
    body: JSON.stringify({
      ok: true,
      queued: true,
      src_graph_id: "research",
      dst_graph_id: "research-copy",
      job_id: "graph_fork:abc",
      poll: "GET /v1/graph/metadata?graph=research-copy",
    }),
  });
  const client = new LbbClient({
    baseUrl: "http://h",
    graph: "research",
    fetch,
  });
  const result = await client.forkGraph({
    src: "research",
    dst: "research-copy",
  });
  assert.equal(result.dst_graph_id, "research-copy");
  const call = calls[0];
  assert.equal(call.init.method, "POST");
  assert.match(call.input, /\/v1\/graph\/fork\?/);
  assert.match(call.input, /src=research/);
  assert.match(call.input, /dst=research-copy/);
  // confirm must equal the destination graph id to authorize the fork.
  assert.match(call.input, /confirm=research-copy/);
});

test("reload posts NDJSON with confirm/dry_run and a rollback anchor", async () => {
  const { fetch, calls } = recordingFetch({
    status: 200,
    body: JSON.stringify({
      dry_run: true,
      lines_read: 2,
      entities_added: 1,
      entities_changed: 0,
      entities_removed: 1,
      edges_added: 1,
      edges_changed: 0,
      edges_removed: 0,
      error_count: 0,
      idempotency_key: "reload:xyz",
      new_commit_seq: 8,
      new_snapshot_token: "snap-new",
      prior_commit_seq: 7,
      prior_snapshot_token: "snap-old",
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const result = await client.reload(
    [
      {
        source: { type: "Author", name: "Ada", key: "orcid:1" },
        relation: "AFFILIATED_WITH",
        target: { type: "University", name: "Cambridge", key: "ror:1" },
      },
      {
        type: "Author",
        name: "Ada",
        key: "orcid:1",
        properties: { h_index: 52 },
      },
    ],
    {
      confirm: "main",
      dryRun: true,
      strict: true,
      observedAt: "2026-07-20T00:00:00Z",
    },
  );
  assert.equal(result.dry_run, true);
  // prior_* is the rollback anchor.
  assert.equal(result.prior_commit_seq, 7);
  assert.equal(result.prior_snapshot_token, "snap-old");
  const call = calls[0];
  assert.equal(call.init.method, "POST");
  assert.match(call.input, /\/v1\/graph\/reload\?/);
  assert.match(call.input, /confirm=main/);
  assert.match(call.input, /dry_run=true/);
  assert.match(call.input, /strict=true/);
  assert.match(call.input, /observed_at=2026-07-20T00%3A00%3A00Z/);
  assert.equal(call.init.headers?.["content-type"], "application/x-ndjson");
  assert.match(call.init.headers?.["idempotency-key"] ?? "", /^reload:/);
  const lines = stringBody(call.init.body).split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).relation, "AFFILIATED_WITH");
  assert.equal(JSON.parse(lines[1]).properties.h_index, 52);
});

test("reload accepts a pre-built NDJSON string unchanged", async () => {
  const { fetch, calls } = recordingFetch({
    status: 200,
    body: JSON.stringify({
      dry_run: false,
      lines_read: 1,
      entities_added: 0,
      entities_changed: 0,
      entities_removed: 0,
      edges_added: 0,
      edges_changed: 1,
      edges_removed: 0,
      error_count: 0,
      idempotency_key: "reload:custom",
      new_commit_seq: 2,
      new_snapshot_token: "snap",
      prior_commit_seq: 1,
      prior_snapshot_token: "snap0",
    }),
  });
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const ndjson =
    '{"type":"Author","name":"Ada","key":"orcid:1","properties":{}}';
  await client.reload(ndjson, {
    confirm: "main",
    idempotencyKey: "reload:custom",
  });
  const call = calls[0];
  assert.equal(call.init.body, ndjson);
  assert.equal(call.init.headers?.["idempotency-key"], "reload:custom");
  // Unset flags are omitted from the query string.
  assert.doesNotMatch(call.input, /dry_run=/);
  assert.doesNotMatch(call.input, /strict=/);
  assert.doesNotMatch(call.input, /observed_at=/);
});

test("environment and legacy stack options preserve scope and wire compatibility", async () => {
  const { fetch, calls } = recordingFetch({ body: "{}" });
  const client = new LbbClient({
    baseUrl: "http://h",
    apiKey: "session",
    graph: "main",
    environment: "production",
    stack: "production",
    fetch,
  });
  await client.request("GET", "/v1/ontology");
  await client.withScope({ graph: "second" }).request("GET", "/v1/ontology");
  await client
    .withScope({ environment: "preview" })
    .request("GET", "/v1/ontology");
  await client.withScope({ stack: "legacy" }).request("GET", "/v1/ontology");
  await client.graph("third", { environment: "test" }).facts.importRdf("", {});
  await client.graph("fourth", { stack: "old" }).facts.importRdf("", {});
  await client.graph("fifth").facts.importRdf("", {});
  await client.request("GET", "/v1/ontology");
  assert.deepEqual(
    calls.map(({ input }) => {
      const url = new URL(input);
      assert.equal(url.searchParams.has("environment"), false);
      assert.equal(url.searchParams.getAll("stack").length, 1);
      return [url.searchParams.get("graph"), url.searchParams.get("stack")];
    }),
    [
      ["main", "production"],
      ["second", "production"],
      ["main", "preview"],
      ["main", "legacy"],
      ["third", "test"],
      ["fourth", "old"],
      ["fifth", "production"],
      ["main", "production"],
    ],
  );
  for (const call of calls)
    assert.equal(call.init.headers?.authorization, "Bearer session");

  const old = new LbbClient({ baseUrl: "http://h", stack: "legacy", fetch });
  await old.request("GET", "/v1/ontology");
  assert.equal(
    new URL(calls.at(-1)!.input).searchParams.get("stack"),
    "legacy",
  );
});

test("conflicting environment aliases fail before sending a request", () => {
  const { fetch, calls } = recordingFetch({ body: "{}" });
  const conflict = { environment: "production", stack: "preview" };
  assert.throws(
    () => new LbbClient({ baseUrl: "http://h", fetch, ...conflict }),
    /same environment/,
  );
  const client = new LbbClient({ baseUrl: "http://h", fetch });
  assert.throws(() => client.withScope(conflict), /same environment/);
  assert.throws(() => client.graph("main", conflict), /same environment/);
  assert.equal(calls.length, 0);
});

test("a scoped graph incarnation pins all requests and cannot be overridden", async () => {
  const { fetch, calls } = recordingFetch({ body: "{}" });
  const base = new LbbClient({ baseUrl: "http://h", graph: "customer", fetch });
  const pinned = base.withScope({ expectedGraphEpoch: "18446744073709551615" });
  await pinned.request("GET", "/v1/ontology");
  await pinned.request("POST", "/v1/ontology/evolve", { body: {} });
  for (const call of calls) {
    const url = new URL(call.input);
    assert.equal(url.searchParams.get("graph"), "customer");
    assert.deepEqual(url.searchParams.getAll("expected_graph_epoch"), [
      "18446744073709551615",
    ]);
  }
  await assert.rejects(
    pinned.request("POST", "/v1/graph/retract", {
      body: {},
      query: { expected_graph_epoch: "1" },
    }),
    /cannot change/,
  );
  await base.request("GET", "/v1/ontology");
  assert.equal(
    new URL(calls.at(-1)!.input).searchParams.has("expected_graph_epoch"),
    false,
  );
});

test("entity retrieve refuses a legacy or incomplete success response", async () => {
  for (const payload of [
    { entity: { id: "native-id" } },
    { object: "record", version: "records/1", complete: false },
  ]) {
    const fetch: FetchLike = async () =>
      new Response(JSON.stringify(payload), { status: 200 });
    const client = new LbbClient({ baseUrl: "http://h", fetch });
    await assert.rejects(
      client.entities.retrieve({ id: "native-id" }),
      LbbCapabilityError,
    );
  }
});

test("instructions: make, try a draft in ask, publish, bind and resolve, typed", async () => {
  const made = {
    id: "ins_0123456789abcdef01234567",
    object: "instructions",
    use: "ask",
    name: "topics",
    created_at: "2026-11-19T10:00:00.000Z",
    version: "b1cb9dd7c3275c16033a21c0",
    text: "Topic questions: search the topic class by meaning.",
    examples: [],
    versions: [
      {
        version: "b1cb9dd7c3275c16033a21c0",
        state: "draft",
        source: "person",
        created_at: "2026-11-19T10:00:00.000Z",
        created_by: "token",
      },
    ],
    bindings: [],
  };
  const binding = {
    use: "ask",
    scope: "environment",
    id: made.id,
    version: made.version,
    since: "2026-11-19T10:01:00.000Z",
    by: "token",
  };
  const { fetch, calls } = recordingFetch([
    { body: JSON.stringify(made) },
    { body: JSON.stringify({ ...made, published_version: made.version }) },
    { body: JSON.stringify(binding) },
    {
      body: JSON.stringify({
        use: "ask",
        from: "environment",
        instructions: { id: made.id, version: made.version },
        text: made.text,
        examples: [],
      }),
    },
  ]);
  const instructions = new LbbClient({ baseUrl: "http://h", fetch }).graph(
    "crm",
  ).instructions;
  const created = await instructions.create({
    use: "ask",
    name: "topics",
    text: made.text,
  });
  const state: "draft" | "published" = created.versions[0]?.state ?? "draft";
  assert.equal(state, "draft");
  const published = await instructions.publish({
    id: created.id,
    version: created.version,
  });
  assert.equal(published.published_version, made.version);
  const bound = await instructions.bind({
    use: "ask",
    scope: "environment",
    id: created.id,
    version: created.version,
    expected_version: "",
  });
  assert.equal(bound.scope, "environment");
  const resolved = await instructions.resolve();
  assert.equal(resolved.from, "environment");
  const urls = calls.map((entry) => new URL(entry.input));
  assert.deepEqual(
    calls.map((entry, index) => `${entry.init.method} ${urls[index].pathname}`),
    [
      "POST /v1/instructions",
      "POST /v1/instructions/publish",
      "PUT /v1/instructions/bindings",
      "GET /v1/instructions/resolve",
    ],
  );
  assert.equal(urls[0].searchParams.get("graph"), "crm");
  assert.ok(
    new Headers(calls[0].init.headers).get("idempotency-key"),
    "create sends an idempotency key",
  );
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), {
    use: "ask",
    scope: "environment",
    id: made.id,
    version: made.version,
    expected_version: "",
  });
  assert.equal(urls[3].searchParams.get("use"), "ask");
});
