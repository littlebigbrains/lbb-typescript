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
