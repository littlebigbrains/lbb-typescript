import { test } from "node:test";
import assert from "node:assert/strict";
import { LbbClient, type FetchLike } from "./client.js";

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}

type Answer = { status?: number; body?: unknown };

function client(answers: Answer[]) {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    seen.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
      headers: init?.headers ?? {},
    });
    const answer = answers.shift() ?? { body: {} };
    const status = answer.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-type" ? "application/json" : null,
      },
      text: async () => JSON.stringify(answer.body ?? {}),
    };
  };
  return {
    client: new LbbClient({
      baseUrl: "http://h",
      graph: "g1",
      fetch,
      retryDelayMs: 0,
      maxRetries: 2,
    }),
    seen,
  };
}

const ID = "mdl_0123456789abcdef01234567";
const MODEL = { id: ID, name: "run-1", source: "external", status: "running" };
const SHA = "ab".repeat(32);

test("startExternalModel posts the model by name, with an idempotency key", async () => {
  const { client: lbb, seen } = client([{ body: MODEL }, { body: MODEL }]);
  const body = {
    name: "run-1",
    status: "planned" as const,
    params: { lr: "0.0001" },
    non_semantic: ["lr"],
    base: { name: "base-a", revision: "r1" },
  };
  const model = await lbb.evals.startExternalModel(body);
  await lbb.evals.startExternalModel(body, { idempotencyKey: "mine-1" });

  assert.equal(model.id, ID);
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    ["POST /v1/evals/models/external", "POST /v1/evals/models/external"],
  );
  assert.deepEqual(seen[0]?.body, body);
  assert.equal(seen[0]?.query.get("graph"), "g1");
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /^evals\.start-external-model:/,
  );
  assert.equal(seen[1]?.headers["idempotency-key"], "mine-1");
});

test("updateExternalModel posts the changes of a model by id, and an empty body is a heartbeat", async () => {
  const { client: lbb, seen } = client([{ body: MODEL }, { body: MODEL }]);
  const body = {
    params: { seed: "7" },
    tags: ["a"],
    notes: "n",
    outputs: [{ kind: "weights", sha256: SHA, uri: "s3://b/w" }],
    figures: { steps_done: 10 },
    step: 10,
  };
  await lbb.evals.updateExternalModel(ID, body);
  await lbb.evals.updateExternalModel(ID);

  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    [
      "POST /v1/evals/models/external/update",
      "POST /v1/evals/models/external/update",
    ],
  );
  assert.equal(seen[0]?.query.get("id"), ID);
  assert.deepEqual(seen[0]?.body, body);
  assert.deepEqual(seen[1]?.body, {});
  assert.equal(seen[0]?.headers["idempotency-key"], undefined);
});

test("finishExternalModel posts the status, figures, cost and outputs", async () => {
  const { client: lbb, seen } = client([
    { body: { ...MODEL, status: "done" } },
  ]);
  const body = {
    status: "done" as const,
    figures: { steps_done: 100, train_seconds: 60 },
    cost: { amount: 1.5, currency: "eur" as const, source: "reported" },
    outputs: [{ kind: "adapter", sha256: SHA }],
  };
  const model = await lbb.evals.finishExternalModel(ID, body);

  assert.equal(model.status, "done");
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/models/external/finish");
  assert.equal(seen[0]?.query.get("id"), ID);
  assert.deepEqual(seen[0]?.body, body);
});

test("logModelMetrics posts the points and returns the receipt", async () => {
  const receipt = {
    object: "eval_model_metrics",
    model: ID,
    accepted: 2,
    duplicates: 1,
    points: 5,
    names: 2,
    last_step: 9,
  };
  const { client: lbb, seen } = client([{ body: receipt }]);
  const body = {
    points: [
      { step: 8, name: "train/loss", value: 0.5, at: 1_000 },
      { step: 9, name: "val/acc", value: 0.9, context: { split: "val" } },
    ],
  };
  const answer = await lbb.evals.logModelMetrics(ID, body);

  assert.deepEqual(answer, receipt);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/models/metrics");
  assert.equal(seen[0]?.query.get("id"), ID);
  assert.deepEqual(seen[0]?.body, body);
});

test("noteModel posts the hypothesis and the decision", async () => {
  const { client: lbb, seen } = client([{ body: MODEL }]);
  const body = {
    hypothesis: "a larger rank helps",
    decision: "keep" as const,
    decision_note: "best so far",
    tags: ["rank"],
    notes: "n",
  };
  await lbb.evals.noteModel(ID, body);

  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/models/note");
  assert.equal(seen[0]?.query.get("id"), ID);
  assert.deepEqual(seen[0]?.body, body);
});

test("reportModelResults posts the results of a model by id and returns the receipt", async () => {
  const receipt = {
    object: "eval_model_results",
    model: ID,
    accepted: 1,
    updated: 1,
    unchanged: 0,
    total: 4,
  };
  const { client: lbb, seen } = client([{ body: receipt }]);
  const body = {
    results: [
      {
        test: { name: "clean-set", reference: "v2", examples: 160 },
        scorer: { name: "metrics", version: "a1" },
        label: "all",
        value: 0.81,
        ci: [0.75, 0.86],
        n_unit: "image",
        test_settings: { zoom: "2" },
        notes: "n",
      },
      {
        test: { described: { name: "public-pool-x", version: "2026-01" } },
        scorer: { name: "metrics" },
        label: "dims",
        value: 0.7,
        vs: { model: "detector-a", delta: -0.05, ci: [-0.1, 0] },
        source: { file: SHA, location: "table 2" },
      },
    ],
  };
  const answer = await lbb.evals.reportModelResults(ID, body);

  assert.deepEqual(answer, receipt);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/models/results");
  assert.equal(seen[0]?.query.get("id"), ID);
  assert.equal(seen[0]?.query.get("graph"), "g1");
  assert.deepEqual(seen[0]?.body, body);
  // A repeat is safe, so the client sends no idempotency key of its own.
  assert.equal(seen[0]?.headers["idempotency-key"], undefined);
});

test("importModels posts the import and returns the report", async () => {
  const report = {
    object: "eval_model_import",
    dry_run: true,
    applied: false,
    datasets: [
      {
        name: "public-pool-x",
        version: "2026-01",
        id: "ds_x",
        action: "create",
      },
    ],
    models: [
      {
        name: "reader-v1",
        id: "mdl_x",
        action: "create",
        known: ["base"],
        unknown: ["seed"],
      },
    ],
    results: [
      { model: "reader-v1", name: "all", create: 1, update: 0, unchanged: 0 },
    ],
    fields: { base: { known: 1, unknown: 0, conflicts: 0 } },
    issues: [],
  };
  const { client: lbb, seen } = client([{ body: report }, { body: report }]);
  const body = {
    dry_run: true,
    datasets: [{ name: "public-pool-x", version: "2026-01", rows: 1200 }],
    models: [
      {
        name: "reader-v1",
        status: "done" as const,
        base: { name: "base-a" },
        datasets: [
          {
            described: { name: "public-pool-x", version: "2026-01" },
            role: "train" as const,
          },
        ],
        unknown: ["seed"],
        field_sources: { base: "notes.md#1" },
        started: "2026-01-02",
      },
    ],
    results: [
      {
        model: "reader-v1",
        result: {
          test: { name: "clean-set" },
          scorer: { name: "metrics" },
          label: "all",
          value: 0.8,
        },
      },
    ],
  };
  const answer = await lbb.evals.importModels(body);
  await lbb.evals.importModels({ dry_run: false });

  assert.deepEqual(answer, report);
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    ["POST /v1/evals/models/import", "POST /v1/evals/models/import"],
  );
  assert.equal(seen[0]?.query.get("graph"), "g1");
  assert.equal(seen[0]?.query.get("id"), null);
  assert.deepEqual(seen[0]?.body, body);
  assert.deepEqual(seen[1]?.body, { dry_run: false });
});

test("the two calls of results and import retry a 503, as a repeat is safe", async () => {
  const unavailable = { status: 503, body: { error: { code: "busy" } } };
  const { client: lbb, seen } = client([
    unavailable,
    { body: { object: "eval_model_results", model: ID } },
    unavailable,
    { body: { object: "eval_model_import", dry_run: false } },
  ]);
  await lbb.evals.reportModelResults(ID, { results: [] });
  await lbb.evals.importModels({ dry_run: false });
  // `retry: false` turns the retry off.
  const { client: once, seen: tried } = client([unavailable, unavailable]);
  await assert.rejects(
    once.evals.reportModelResults(ID, { results: [] }, { retry: false }),
  );

  assert.deepEqual(
    seen.map((s) => s.path),
    [
      "/v1/evals/models/results",
      "/v1/evals/models/results",
      "/v1/evals/models/import",
      "/v1/evals/models/import",
    ],
  );
  assert.equal(tried.length, 1);
});

test("the four calls on a model by id retry a 503, as a repeat is safe", async () => {
  const unavailable = { status: 503, body: { error: { code: "busy" } } };
  const { client: lbb, seen } = client([
    unavailable,
    { body: MODEL },
    unavailable,
    { body: MODEL },
    unavailable,
    { body: { object: "eval_model_metrics", model: ID } },
    unavailable,
    { body: MODEL },
  ]);
  await lbb.evals.updateExternalModel(ID, { tags: ["a"] });
  await lbb.evals.finishExternalModel(ID, { status: "failed" });
  await lbb.evals.logModelMetrics(ID, { points: [] });
  await lbb.evals.noteModel(ID, { decision: "drop" });

  assert.deepEqual(
    seen.map((s) => s.path),
    [
      "/v1/evals/models/external/update",
      "/v1/evals/models/external/update",
      "/v1/evals/models/external/finish",
      "/v1/evals/models/external/finish",
      "/v1/evals/models/metrics",
      "/v1/evals/models/metrics",
      "/v1/evals/models/note",
      "/v1/evals/models/note",
    ],
  );
});

test("the refusals of a model keep their codes", async () => {
  for (const [status, code] of [
    [409, "param_conflict"],
    [409, "model_finished"],
    [409, "model_source_conflict"],
    [400, "metric_points_limit"],
  ] as const) {
    const { client: lbb, seen } = client([
      { status, body: { error: { type: "x", code, message: "no" } } },
    ]);
    await assert.rejects(
      lbb.evals.logModelMetrics(ID, { points: [] }),
      (error: { code?: string; status?: number }) =>
        error.code === code && error.status === status,
    );
    // A refusal is not retried.
    assert.equal(seen.length, 1);
  }
});

test("the refusals of a described dataset keep their codes", async () => {
  const described = {
    name: "public-pool-x",
    version: "2026-01",
  };
  for (const [status, code, call] of [
    [
      400,
      "described_dataset_not_trainable",
      (lbb: LbbClient) =>
        lbb.evals.startExternalModel({
          name: "run-1",
          datasets: [{ described, role: "train" }],
        }),
    ],
    [
      409,
      "described_dataset_conflict",
      (lbb: LbbClient) =>
        lbb.evals.importModels({ dry_run: false, datasets: [described] }),
    ],
  ] as const) {
    const { client: lbb, seen } = client([
      { status, body: { error: { type: "x", code, message: "no" } } },
    ]);
    await assert.rejects(
      call(lbb),
      (error: { code?: string; status?: number }) =>
        error.code === code && error.status === status,
    );
    assert.equal(seen.length, 1);
  }
});
