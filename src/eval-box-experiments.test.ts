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

const RUN_ARM = {
  name: "rf-1",
  format: "coco_results",
  added: "2026-11-29T10:00:00.000000Z",
  status: "starting",
  run: {
    model: "detector-a",
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
    quote: {
      eur_per_hour: 0.7134,
      locked_until: "2026-11-29T10:05:00.000000Z",
    },
    max_eur: 10,
    max_minutes: 120,
    reserved_eur: 1.43,
  },
};

test("GPU runs map each operation to its route", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        object: "list",
        data: [
          {
            id: "fake-gpu-24",
            name: "Fake 24 GB",
            memory_gb: 24,
            price: { eur_per_hour: 0.7134 },
            available: true,
            regions: [
              {
                id: "EU-RO-1",
                name: "Romania",
                available: true,
                stock: "high",
              },
            ],
          },
        ],
      },
    },
    {
      body: {
        object: "list",
        data: [
          {
            id: "detector-a",
            name: "Detector A",
            task: "detect",
            min_memory_gb: 16,
            contract: 1,
          },
        ],
      },
    },
    {
      body: {
        seconds: 98,
        quote: {
          eur_per_hour: 0.7134,
          locked_until: "2026-11-29T10:05:00.000000Z",
        },
        max_eur: 1.43,
      },
    },
    { body: { ...EXPERIMENT, arms: [...EXPERIMENT.arms, RUN_ARM] } },
    {
      body: {
        object: "list",
        data: [
          {
            at: "2026-11-29T10:00:01.000000Z",
            level: "info",
            source: "lbb",
            text: "the model is running",
          },
        ],
        has_more: false,
        next_cursor: "c1.0",
        status: "running",
      },
    },
    { body: { ...EXPERIMENT, arms: [...EXPERIMENT.arms, RUN_ARM] } },
  ]);
  const gpus = await lbb.compute.gpus();
  const models = await lbb.evals.runModels();
  const boxes = lbb.evals.experiments.boxes;
  const estimate = await boxes.estimate({
    dataset: EXPERIMENT.dataset.id,
    model: "detector-a",
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
  });
  const added = await boxes.addRun(EXPERIMENT.id, {
    name: "rf-1",
    run: {
      model: "detector-a",
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
      max_minutes: 60,
    },
  });
  const logs = await boxes.logs(EXPERIMENT.id, "rf-1", { cursor: "c0.0" });
  await boxes.cancelArm(EXPERIMENT.id, "rf-1");

  assert.equal(gpus.data[0]?.regions[0]?.stock, "high");
  assert.equal(models.data[0]?.contract, 1);
  assert.equal(estimate.max_eur, 1.43);
  assert.equal(added.arms[1]?.status, "starting");
  assert.equal(logs.next_cursor, "c1.0");
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    [
      "GET /v1/compute/gpus",
      "GET /v1/evals/models",
      "POST /v1/evals/experiments/boxes/estimate",
      "POST /v1/evals/experiments/boxes/arms",
      "GET /v1/evals/experiments/boxes/arms/logs",
      "POST /v1/evals/experiments/boxes/arms/cancel",
    ],
  );
  assert.deepEqual(seen[2]?.body, {
    dataset: EXPERIMENT.dataset.id,
    model: "detector-a",
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
  });
  assert.equal(seen[3]?.query.get("id"), EXPERIMENT.id);
  assert.deepEqual(seen[3]?.body, {
    name: "rf-1",
    run: {
      model: "detector-a",
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
      max_minutes: 60,
    },
  });
  assert.match(
    seen[3]?.headers["idempotency-key"] ?? "",
    /^eval-box-experiments\.add-run:/,
  );
  assert.equal(seen[4]?.query.get("arm"), "rf-1");
  assert.equal(seen[4]?.query.get("cursor"), "c0.0");
  assert.equal(seen[4]?.headers["idempotency-key"], undefined);
  assert.equal(seen[5]?.query.get("arm"), "rf-1");
  assert.match(
    seen[5]?.headers["idempotency-key"] ?? "",
    /^eval-box-experiments\.cancel-arm:/,
  );
  // The estimate is a read in effect: it carries no key.
  assert.equal(seen[2]?.headers["idempotency-key"], undefined);
});

test("a trained model is read by its id, with the state of its run", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        id: "mdl_0123456789abcdef01234567",
        object: "eval_model",
        name: "d4c-s1",
        source: "trained",
        task: "detect",
        status: "running",
        run: {
          gpu: "fake-gpu-24",
          region: "EU-RO-1",
          quote: {
            eur_per_hour: 0.7134,
            locked_until: "2026-12-09T10:05:00.000000Z",
          },
          max_eur: 5,
          max_minutes: 120,
          reserved_eur: 1.43,
          attempts: 1,
          progress: { step: 10, total_steps: 100 },
        },
        recipe: "train-a",
        base: { kind: "recipe", name: "rfdetr-large" },
        datasets: [{ id: "ds_1", role: "train", items: 4 }],
        params: { epochs: "5" },
        figures: {},
        outputs: {},
        runs_with: "detector-a",
        created: "2026-12-09T09:00:00.000000Z",
      },
    },
  ]);
  const model = await lbb.evals.getModel("mdl_0123456789abcdef01234567");
  assert.equal(model.status, "running");
  assert.equal(model.run.progress?.total_steps, 100);
  assert.equal(model.runs_with, "detector-a");
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    ["GET /v1/evals/models/get"],
  );
  assert.equal(seen[0]?.query.get("id"), "mdl_0123456789abcdef01234567");
});

test("training runs map each operation to its route", async () => {
  const model = {
    id: "mdl_0123456789abcdef01234567",
    object: "eval_model",
    name: "d4c-s1",
    source: "trained",
    task: "detect",
    status: "starting",
    run: {
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
      quote: { eur_per_hour: 0.7134, locked_until: "2026-12-09T10:05:00Z" },
      max_eur: 10,
      max_minutes: 120,
      reserved_eur: 1.43,
      attempts: 1,
    },
    recipe: "train-a",
    base: { kind: "recipe" },
    datasets: [{ id: "ds_1", role: "train", items: 4 }],
    params: {},
    figures: {},
    outputs: {},
    created: "2026-12-09T09:00:00Z",
  };
  const { client: lbb, seen } = client([
    {
      body: {
        seconds: 192,
        quote: { eur_per_hour: 0.7134, locked_until: "2026-12-09T10:05:00Z" },
        max_eur: 1.43,
      },
    },
    { body: model },
    {
      body: {
        object: "list",
        data: [],
        has_more: false,
        next_cursor: "c0.0",
        status: "starting",
      },
    },
    { body: { ...model, status: "cancelled" } },
    { body: { ...model, status: "starting" } },
  ]);
  const datasets = [{ id: "ds_1", role: "train" }];
  const estimate = await lbb.evals.estimateModel({
    recipe: "train-a",
    datasets,
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
  });
  const trained = await lbb.evals.trainModel({
    name: "d4c-s1",
    recipe: "train-a",
    datasets,
    params: {},
    run: { gpu: "fake-gpu-24", region: "EU-RO-1" },
  });
  const logs = await lbb.evals.modelLogs(model.id, { cursor: "c0.0" });
  const cancelled = await lbb.evals.cancelModel(model.id);
  const continued = await lbb.evals.continueModel(model.id, { name: "d4c-s2" });
  assert.equal(estimate.max_eur, 1.43);
  assert.equal(trained.status, "starting");
  assert.equal(logs.next_cursor, "c0.0");
  assert.equal(cancelled.status, "cancelled");
  assert.equal(continued.name, "d4c-s1");
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    [
      "POST /v1/evals/models/estimate",
      "POST /v1/evals/models",
      "GET /v1/evals/models/logs",
      "POST /v1/evals/models/cancel",
      "POST /v1/evals/models/continue",
    ],
  );
  assert.match(
    seen[1]?.headers["idempotency-key"] ?? "",
    /^evals\.train-model:/,
  );
  assert.equal(seen[2]?.query.get("id"), model.id);
  assert.equal(seen[2]?.query.get("cursor"), "c0.0");
  assert.equal(seen[3]?.query.get("id"), model.id);
  assert.deepEqual(seen[4]?.body, { name: "d4c-s2" });
});

const TRAINED = {
  id: "mdl_0123456789abcdef01234567",
  object: "eval_model",
  name: "d4c-s1",
  source: "trained",
  task: "detect",
  status: "queued",
  run: {
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
    quote: {
      eur_per_hour: 0.7134,
      per_hour: { amount: 0.7134, currency: "usd" },
      locked_until: "2026-12-12T10:05:00Z",
    },
    max_eur: 5,
    max_cost: { amount: 5, currency: "usd" },
    max_minutes: 60,
    reserved_eur: 5,
    reserved: { amount: 5, currency: "usd" },
    attempts: 1,
  },
  recipe: "train-a",
  base: { kind: "recipe" },
  datasets: [{ id: "ds_1", role: "train", items: 4 }],
  params: { epochs: "20" },
  figures: {},
  outputs: {},
  created: "2026-12-12T09:00:00Z",
};

test("trainModel sends the evaluations, the params and the limits of the run, and keeps the caller's idempotency key", async () => {
  const { client: lbb, seen } = client([{ body: TRAINED }, { body: TRAINED }]);
  const datasets = [
    { id: "ds_1", role: "train", weight: 2 },
    { id: "ds_2", role: "val" },
  ];
  const trained = await lbb.evals.trainModel(
    {
      name: "d4c-s1",
      recipe: "train-a",
      datasets,
      params: { epochs: "20" },
      evaluate: [
        { dataset: "ds_eval" },
        { dataset: "ds_eval2", experiment: "exp_1" },
      ],
      run: {
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
        max_eur: 5,
        max_minutes: 60,
      },
    },
    { idempotencyKey: "train-d4c-s1-1" },
  );
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/models");
  assert.deepEqual(seen[0]?.body, {
    name: "d4c-s1",
    recipe: "train-a",
    datasets,
    params: { epochs: "20" },
    evaluate: [
      { dataset: "ds_eval" },
      { dataset: "ds_eval2", experiment: "exp_1" },
    ],
    run: {
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
      max_eur: 5,
      max_minutes: 60,
    },
  });
  assert.equal(seen[0]?.headers["idempotency-key"], "train-d4c-s1-1");
  // The money of the run has its currency next to the old fields.
  assert.equal(trained.run.max_eur, 5);
  assert.deepEqual(trained.run.max_cost, { amount: 5, currency: "usd" });
  assert.deepEqual(trained.run.reserved, { amount: 5, currency: "usd" });
  assert.equal(trained.run.quote.per_hour?.currency, "usd");
  assert.equal(trained.run.charged, undefined);
  // Without a key the client makes one, and a body with only what it needs is sent as it is.
  await lbb.evals.trainModel({
    name: "d4c-s1",
    recipe: "train-a",
    datasets: [{ id: "ds_1", role: "train" }],
    run: { gpu: "fake-gpu-24", region: "EU-RO-1" },
  });
  assert.match(
    seen[1]?.headers["idempotency-key"] ?? "",
    /^evals\.train-model:/,
  );
  assert.deepEqual(seen[1]?.body, {
    name: "d4c-s1",
    recipe: "train-a",
    datasets: [{ id: "ds_1", role: "train" }],
    run: { gpu: "fake-gpu-24", region: "EU-RO-1" },
  });
});

test("estimateModel sends the recipe, the datasets, the params and the GPU, writes nothing and shows the money with its currency", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        seconds: 860,
        quote: TRAINED.run.quote,
        max_eur: 10,
        max_cost: { amount: 10, currency: "usd" },
      },
    },
    {
      body: {
        seconds: 192,
        quote: { eur_per_hour: 0.7134, locked_until: "2026-12-12T10:05:00Z" },
        max_eur: 1.43,
      },
    },
  ]);
  const estimate = await lbb.evals.estimateModel({
    recipe: "train-a",
    datasets: [{ id: "ds_1", role: "train" }],
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
    params: { epochs: "20" },
  });
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/models/estimate");
  assert.deepEqual(seen[0]?.body, {
    recipe: "train-a",
    datasets: [{ id: "ds_1", role: "train" }],
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
    params: { epochs: "20" },
  });
  // An estimate writes nothing: no key of its own.
  assert.equal(seen[0]?.headers["idempotency-key"], undefined);
  assert.equal(estimate.seconds, 860);
  assert.equal(estimate.max_eur, 10);
  assert.deepEqual(estimate.max_cost, { amount: 10, currency: "usd" });
  assert.equal(estimate.quote.per_hour?.amount, 0.7134);
  assert.equal(estimate.quote.locked_until, "2026-12-12T10:05:00Z");
  // A server that leaves out the twins (an older one, or a reply that could not read the currency in time) has the old fields.
  const old = await lbb.evals.estimateModel({
    recipe: "train-a",
    datasets: [{ id: "ds_1", role: "train" }],
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
  });
  assert.equal(old.max_cost, undefined);
  assert.equal(old.quote.per_hour, undefined);
  assert.equal(old.max_eur, 1.43);
  assert.equal(seen[1]?.body?.params, undefined);
});

test("continueModel sends the new name, and the run only when it changes, and cancelModel and continueModel keep the caller's key", async () => {
  const { client: lbb, seen } = client([
    { body: { ...TRAINED, name: "d4c-s2" } },
    { body: { ...TRAINED, name: "d4c-s2" } },
    { body: { ...TRAINED, status: "cancelled" } },
    { body: { ...TRAINED, status: "cancelled" } },
  ]);
  await lbb.evals.continueModel(TRAINED.id, { name: "d4c-s2" });
  assert.equal(seen[0]?.path, "/v1/evals/models/continue");
  assert.equal(seen[0]?.query.get("id"), TRAINED.id);
  assert.deepEqual(seen[0]?.body, { name: "d4c-s2" });
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /^evals\.continue-model:/,
  );
  await lbb.evals.continueModel(
    TRAINED.id,
    {
      name: "d4c-s2",
      run: {
        gpu: "fake-gpu-48",
        region: "EU-DE-1",
        max_eur: 20,
        max_minutes: 90,
      },
    },
    { idempotencyKey: "continue-1" },
  );
  assert.deepEqual(seen[1]?.body, {
    name: "d4c-s2",
    run: {
      gpu: "fake-gpu-48",
      region: "EU-DE-1",
      max_eur: 20,
      max_minutes: 90,
    },
  });
  assert.equal(seen[1]?.headers["idempotency-key"], "continue-1");
  const cancelled = await lbb.evals.cancelModel(TRAINED.id, {
    idempotencyKey: "stop-1",
  });
  assert.equal(seen[2]?.path, "/v1/evals/models/cancel");
  assert.equal(seen[2]?.query.get("id"), TRAINED.id);
  assert.equal(seen[2]?.headers["idempotency-key"], "stop-1");
  assert.equal(cancelled.status, "cancelled");
  await lbb.evals.cancelModel(TRAINED.id);
  assert.match(
    seen[3]?.headers["idempotency-key"] ?? "",
    /^evals\.cancel-model:/,
  );
});

test("modelLogs passes the cursor on and answers the cursor of the last page too", async () => {
  const line = (text: string) => ({
    at: "2026-12-12T09:00:00Z",
    level: "info",
    source: "model",
    text,
  });
  const { client: lbb, seen } = client([
    {
      body: {
        object: "list",
        data: [line("a"), line("b")],
        has_more: true,
        next_cursor: "c0.2",
        status: "running",
      },
    },
    {
      body: {
        object: "list",
        data: [line("c")],
        has_more: false,
        next_cursor: "c0.3",
        status: "done",
      },
    },
  ]);
  const first = await lbb.evals.modelLogs(TRAINED.id);
  const second = await lbb.evals.modelLogs(TRAINED.id, {
    cursor: first.next_cursor ?? undefined,
  });
  assert.equal(seen[0]?.query.get("cursor"), null);
  assert.equal(seen[1]?.query.get("cursor"), "c0.2");
  assert.equal(first.has_more, true);
  assert.equal(second.has_more, false);
  // The last page has a cursor too: a follower asks again with it.
  assert.equal(second.next_cursor, "c0.3");
  assert.equal(second.status, "done");
});

test("addRun keeps the params and the arm's model on the arm, beside the run", async () => {
  const { client: lbb, seen } = client([
    { body: { ...EXPERIMENT, arms: [...EXPERIMENT.arms, RUN_ARM] } },
  ]);
  await lbb.evals.experiments.boxes.addRun(
    EXPERIMENT.id,
    {
      name: "rf-1",
      run: {
        model: "detector-a",
        gpu: "fake-gpu-24",
        region: "EU-RO-1",
        max_eur: 5,
      },
      model: "detector-a checkpoint 3",
      params: { imgsz: "1280" },
    },
    { idempotencyKey: "arm-1" },
  );
  assert.deepEqual(seen[0]?.body, {
    name: "rf-1",
    run: {
      model: "detector-a",
      gpu: "fake-gpu-24",
      region: "EU-RO-1",
      max_eur: 5,
    },
    model: "detector-a checkpoint 3",
    params: { imgsz: "1280" },
  });
  assert.equal(seen[0]?.headers["idempotency-key"], "arm-1");
});

// A server newer than this package can write a value into an arm's status, reason
// or format that the closed unions of the types do not name. The package checks no
// value at run time, so the page comes back as it was sent.
const NEWER_ARM = {
  name: "rf-2",
  format: "yolo_txt",
  added: "2026-11-29T10:00:00.000000Z",
  status: "paused",
  reason: "preempted",
  run: {
    model: "detector-a",
    gpu: "fake-gpu-24",
    region: "EU-RO-1",
    quote: {
      eur_per_hour: 0.7134,
      locked_until: "2026-11-29T10:05:00.000000Z",
    },
    max_eur: 10,
    max_minutes: 120,
    reserved_eur: 1.43,
  },
};
const FAILED_ARM = {
  ...NEWER_ARM,
  name: "rf-0",
  format: "coco_results",
  status: "failed",
  reason: "oom",
};

test("a list and a get return an arm status, reason and format a newer server adds as they came", async () => {
  const newer = {
    ...EXPERIMENT,
    arms: [...EXPERIMENT.arms, FAILED_ARM, NEWER_ARM],
  };
  const { client: lbb } = client([
    { body: { object: "list", data: [EXPERIMENT, newer], has_more: false } },
    { body: newer },
  ]);
  const boxes = lbb.evals.experiments.boxes;
  const page = await boxes.list();
  const read = await boxes.get(EXPERIMENT.id);
  for (const arms of [page.data[1]?.arms, read.arms]) {
    assert.equal(arms?.length, 3);
    assert.equal(arms?.[1]?.status, "failed");
    assert.equal(arms?.[1]?.reason, "oom");
    const arm:
      | { status?: string | null; reason?: string | null; format: string }
      | undefined = arms?.[2];
    assert.equal(arm?.status, "paused");
    assert.equal(arm?.reason, "preempted");
    assert.equal(arm?.format, "yolo_txt");
  }
  assert.equal(page.data[0]?.arms[0]?.status, undefined);
});

test("the log of an arm in a status a newer server adds, and a model with a reason it adds, come back as they came", async () => {
  const { client: lbb } = client([
    {
      body: {
        object: "list",
        data: [
          {
            at: "2026-11-29T10:00:01.000000Z",
            level: "info",
            source: "lbb",
            text: "the model is paused",
          },
        ],
        has_more: false,
        next_cursor: "c1.0",
        status: "paused",
      },
    },
    {
      body: {
        id: "mdl_0123456789abcdef01234567",
        object: "eval_model",
        name: "d4c-s1",
        source: "trained",
        task: "detect",
        status: "failed",
        reason: "preempted",
        run: {
          gpu: "fake-gpu-24",
          region: "EU-RO-1",
          quote: {
            eur_per_hour: 0.7134,
            locked_until: "2026-12-09T10:05:00.000000Z",
          },
          max_eur: 5,
          max_minutes: 120,
          reserved_eur: 1.43,
          attempts: 1,
        },
        recipe: "train-a",
        base: { kind: "recipe" },
        datasets: [{ id: "ds_1", role: "train", items: 4 }],
        params: {},
        figures: {},
        outputs: {},
        created: "2026-12-09T09:00:00.000000Z",
      },
    },
  ]);
  const logs = await lbb.evals.experiments.boxes.logs(EXPERIMENT.id, "rf-2");
  const status: string = logs.status;
  assert.equal(status, "paused");
  assert.equal(logs.next_cursor, "c1.0");
  assert.equal(logs.data[0]?.text, "the model is paused");
  const model = await lbb.evals.getModel("mdl_0123456789abcdef01234567");
  const reason: string | null | undefined = model.reason;
  assert.equal(reason, "preempted");
});
