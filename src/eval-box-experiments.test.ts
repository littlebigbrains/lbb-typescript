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
      graph: "drawings",
      fetch,
      retryDelayMs: 0,
      maxRetries: 2,
    }),
    seen,
  };
}

const SHA = "ab".repeat(32);
const EXPERIMENT = {
  id: "exp_1791967648726a1b2c3d4e5f6",
  object: "eval_experiment",
  kind: "boxes",
  created: "2026-11-28T10:00:00.000000Z",
  name: "cvc test",
  dataset: { id: "ds_1791967648726a1b2c3d4e5f6", name: "cvc test", items: 15 },
  matching: { iou: 0.3, centre_scale: 1.5, confidence: 0.5 },
  arms: [
    {
      name: "D4",
      predictions: SHA,
      format: "jsonl",
      added: "2026-11-28T10:00:00.000000Z",
    },
  ],
};

const CREATE = {
  dataset: EXPERIMENT.dataset.id,
  arms: [
    {
      name: "D4",
      predictions: SHA,
      format: "jsonl" as const,
      model: "rf-detr d4 s1",
      params: { imgsz: "1280" },
    },
  ],
  matching: { confidence: 0.25 },
};

test("box experiments map each operation to its route", async () => {
  const { client: lbb, seen } = client([
    { body: EXPERIMENT },
    { body: { ...EXPERIMENT, arms: [...EXPERIMENT.arms, EXPERIMENT.arms[0]] } },
    { body: EXPERIMENT },
    {
      body: {
        id: EXPERIMENT.id,
        object: "eval_experiment",
        deleted: true,
      },
    },
  ]);
  const boxes = lbb.evals.experiments.boxes;
  const created = await boxes.create(CREATE);
  const added = await boxes.addArm(EXPERIMENT.id, {
    name: "D7",
    predictions: SHA,
    format: "coco_results",
  });
  const read = await boxes.get(EXPERIMENT.id, { baseline: "D7" });
  const deleted = await boxes.delete(EXPERIMENT.id);

  assert.equal(created.kind, "boxes");
  assert.equal(added.arms.length, 2);
  assert.equal(read.id, EXPERIMENT.id);
  assert.equal(deleted.deleted, true);
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    [
      "POST /v1/evals/experiments/boxes",
      "POST /v1/evals/experiments/boxes/arms",
      "GET /v1/evals/experiments/boxes/get",
      "DELETE /v1/evals/experiments/boxes",
    ],
  );
  assert.deepEqual(seen[0]?.body, CREATE);
  assert.equal(seen[1]?.query.get("id"), EXPERIMENT.id);
  assert.deepEqual(seen[1]?.body, {
    name: "D7",
    predictions: SHA,
    format: "coco_results",
  });
  assert.equal(seen[2]?.query.get("id"), EXPERIMENT.id);
  assert.equal(seen[2]?.query.get("baseline"), "D7");
  assert.equal(seen[3]?.query.get("id"), EXPERIMENT.id);
  // The three writes carry an idempotency key; a read carries none.
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /^eval-box-experiments\.create:/,
  );
  assert.match(
    seen[1]?.headers["idempotency-key"] ?? "",
    /^eval-box-experiments\.add-arm:/,
  );
  assert.equal(seen[2]?.headers["idempotency-key"], undefined);
  assert.match(
    seen[3]?.headers["idempotency-key"] ?? "",
    /^eval-box-experiments\.delete:/,
  );
});

test("a read without a baseline sends none, and the caller's key is kept", async () => {
  const { client: lbb, seen } = client([
    { body: EXPERIMENT },
    { body: EXPERIMENT },
  ]);
  await lbb.evals.experiments.boxes.get(EXPERIMENT.id);
  assert.equal(seen[0]?.query.has("baseline"), false);
  await lbb.evals.experiments.boxes.create(CREATE, {
    idempotencyKey: "mine-1",
  });
  assert.equal(seen[1]?.headers["idempotency-key"], "mine-1");
});

test("box experiments page through the list envelope", async () => {
  const page = (cursor: string | null, id: string) => ({
    body: {
      object: "list",
      data: [{ ...EXPERIMENT, id }],
      has_more: cursor !== null,
      next_cursor: cursor,
    },
  });
  const { client: lbb, seen } = client([
    page("exp_1791967648726000000000002", "exp_1791967648726000000000003"),
    page(null, "exp_1791967648726000000000002"),
  ]);
  const ids: string[] = [];
  for await (const experiment of lbb.evals.experiments.boxes.all({
    dataset: EXPERIMENT.dataset.id,
    limit: 1,
  }))
    ids.push(experiment.id);
  assert.deepEqual(ids, [
    "exp_1791967648726000000000003",
    "exp_1791967648726000000000002",
  ]);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.path, "/v1/evals/experiments/boxes");
  assert.equal(seen[0]?.query.get("dataset"), EXPERIMENT.dataset.id);
  assert.equal(seen[0]?.query.get("limit"), "1");
  assert.equal(seen[0]?.query.has("cursor"), false);
  assert.equal(seen[1]?.query.get("cursor"), "exp_1791967648726000000000002");
});

test("the box experiments namespace sits beside the experiments of workflows", () => {
  const { client: lbb } = client([]);
  assert.equal(typeof lbb.evals.experiments.boxes.create, "function");
  assert.equal(typeof lbb.evals.experiments.create, "function");
  assert.notEqual(lbb.evals.experiments.boxes, lbb.evals.experiments);
});

const VERDICT = {
  experiment: EXPERIMENT.id,
  arm: "D4",
  item: "plan-1",
  file: SHA,
  n: 2,
  verdict: "right",
  label: "door",
  box: [1, 2, 11, 12],
  conf: 0.9,
  by: "key:k1",
  at: "2026-11-28T10:00:00.000000Z",
  commit_seq: 7,
  label_change: "added",
};

test("a verdict is one write, and verdicts and predictions read back", async () => {
  const { client: lbb, seen } = client([
    { body: VERDICT },
    {
      body: {
        object: "list",
        data: [VERDICT],
        has_more: true,
        next_cursor: "https://x/e/1",
      },
    },
    { body: { object: "list", data: [VERDICT], has_more: false } },
    {
      body: {
        object: "list",
        arm: "D4",
        item: "plan-1",
        file: SHA,
        data: [
          { n: 0, label: "door", box: [1, 2, 11, 12], conf: 0.9 },
          {
            n: 1,
            label: "window",
            box: [20, 0, 40, 4],
            conf: 0.4,
            verdict: "wrong",
            by: "key:k1",
            at: VERDICT.at,
          },
        ],
      },
    },
  ]);
  const written = await lbb.evals.experiments.boxes.verdict(EXPERIMENT.id, {
    arm: "D4",
    item: "plan-1",
    n: 2,
    verdict: "right",
    fix: "box",
  });
  assert.equal(written.label_change, "added");
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/experiments/boxes/verdicts");
  assert.equal(seen[0]?.query.get("id"), EXPERIMENT.id);
  assert.deepEqual(seen[0]?.body, {
    arm: "D4",
    item: "plan-1",
    n: 2,
    verdict: "right",
    fix: "box",
  });
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /^eval-box-experiments\.verdict:/,
  );
  // The pages follow the cursor, with the filters and the history.
  const found: number[] = [];
  for await (const verdict of lbb.evals.experiments.boxes.allVerdicts(
    EXPERIMENT.id,
    { arm: "D4", verdict: "right", limit: 1, asOfCommitSeq: 7 },
  ))
    found.push(verdict.n);
  assert.deepEqual(found, [2, 2]);
  assert.equal(seen[1]?.method, "GET");
  assert.equal(seen[1]?.query.get("arm"), "D4");
  assert.equal(seen[1]?.query.get("verdict"), "right");
  assert.equal(seen[1]?.query.get("limit"), "1");
  assert.equal(seen[1]?.query.get("as_of_commit_seq"), "7");
  assert.equal(seen[1]?.query.has("cursor"), false);
  assert.equal(seen[2]?.query.get("cursor"), "https://x/e/1");
  const predictions = await lbb.evals.experiments.boxes.predictions(
    EXPERIMENT.id,
    "D4",
    "plan-1",
  );
  assert.equal(predictions.data[1]?.verdict, "wrong");
  assert.equal(seen[3]?.path, "/v1/evals/experiments/boxes/predictions");
  assert.equal(seen[3]?.query.get("arm"), "D4");
  assert.equal(seen[3]?.query.get("item"), "plan-1");
});
