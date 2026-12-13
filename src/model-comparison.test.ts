import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LbbClient, type FetchLike } from "./client.js";
import { LbbCapabilityError, LbbError } from "./transport.js";
import { MODEL_COMPARISON_CAPABILITY } from "./model-comparison.js";
import {
  type EvalCompareCell,
  type EvalCompareColumn,
  type EvalCompareDelta,
  type EvalCompareModel,
  type EvalCompareScan,
  type EvalModelBest,
  type EvalModelDiff,
  type EvalModelEffects,
  type EvalModelProgressSeries,
  type EvalModelSeeds,
  type EvalModelTable,
  type ModelRankingOptions,
} from "./index.js";

// The six comparison reads of models: each call's route and query, what the client does with
// the answer (nothing: it is returned as it came), and the checks that happen before a
// request. The fixtures have the shape of `database/crates/lbb-api/src/eval_model_compare.rs`
// and are typed with the client's own types, so `tsc` checks them. Their values are
// synthetic.

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  body: string | undefined;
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
      body: typeof init?.body === "string" ? init.body : undefined,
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
      maxRetries: 0,
    }),
    seen,
  };
}

const M1 = "mdl_51f9339358200b9c4a8c04f5";
const M2 = "mdl_a3c0d9e871b24f56a7e1c308";
const SCORED_COL = "col_0b6f3c1a9d2e4f7a8c5d1e02";
const REPORTED_COL = "col_c41d9e2f7a05b3861d4e7f90";

const SCAN_COMPLETE: EvalCompareScan = {
  complete: true,
  models: { total: 2, read: 2, skipped: 0 },
  experiments: { total: 1, read: 1, skipped: 0 },
  reports: { total: 1, read: 1, skipped: 0 },
  arms: { total: 2, read: 2, skipped: 0 },
};

/** A scan that reached a bound: its figures are those of the part that was read. */
const SCAN_PARTIAL: EvalCompareScan = {
  complete: false,
  models: { total: 800, read: 500, skipped: 0 },
  experiments: { total: 9, read: 9, skipped: 0 },
  reports: { total: 2, read: 1, skipped: 1 },
  arms: { total: 11, read: 2, skipped: 9 },
  arms_not_joined: { no_evidence: 1, no_model: 8 },
  limits: [{ what: "models", limit: 500, total: 800 }],
};

const SCORED: EvalCompareColumn = {
  key: SCORED_COL,
  kind: "scored",
  metric: "f1",
  label: "all",
  task: "detect",
  test: { name: "symbols-test", dataset: "ds_7f3a", examples: 609 },
  scorer: { name: "box_f1", version: "b1", params: { iou: "0.3" } },
  models: 2,
};

const REPORTED: EvalCompareColumn = {
  key: REPORTED_COL,
  kind: "reported",
  metric: "f1_10mm_from_text",
  label: "dims",
  test: { name: "clean-set-160", reference: "v2b", examples: 160 },
  scorer: { name: "f1_10mm_from_text", version: "metrics.py@a396bdeef" },
  models: 1,
};

const MODEL_A: EvalCompareModel = {
  id: M1,
  name: "rf-detr-s1",
  source: "trained",
  status: "done",
  created: "2026-12-10T08:12:41Z",
  base: { name: "rf-detr-large" },
  seed: 1,
};
const MODEL_B: EvalCompareModel = {
  ...MODEL_A,
  id: M2,
  name: "rf-detr-s2",
  created: "2026-12-11T09:40:02Z",
  seed: 2,
  seed_group: { key: "group-1", size: 2 },
};

const SINGLE_SEED = {
  code: "single_seed",
  detail: "each side has one seed with a result on this column and no re-run",
} as const;

const SCORED_DELTA: EvalCompareDelta = {
  column: SCORED_COL,
  a: M2,
  b: M1,
  a_value: 0.975,
  b_value: 0.9798,
  value: -0.0048,
  interval: {
    low: -0.0101,
    high: 0.0004,
    method: "paired_bootstrap",
    draws: 1000,
    units: 609,
  },
  verdict: "not_distinguishable",
  warnings: [SINGLE_SEED],
};

/** A difference between two reported results: no paired interval of LBB's own. */
const REPORTED_DELTA: EvalCompareDelta = {
  column: REPORTED_COL,
  a: M2,
  b: M1,
  a_value: 0.81,
  b_value: 0.676,
  value: 0.134,
  interval_missing: "reported",
  verdict: "no_paired_interval",
  warnings: [
    { code: "reported_only", detail: "both results are stated numbers" },
    SINGLE_SEED,
  ],
};

const SCORED_CELL: EvalCompareCell = {
  column: SCORED_COL,
  model: M2,
  value: 0.975,
  figures: { precision: 0.9812, recall: 0.9689, tp: 1873, fp: 36, fn: 60 },
  overlap: 0,
  evidence: {
    basis: "same_pod_evaluation",
    experiment: "exp_0f12",
    arm: "rf-detr-s2",
    predictions: "e3b0c442",
    at: "2026-12-11T10:31:09Z",
  },
  runs: 1,
  vs_baseline: SCORED_DELTA,
};

const REPORTED_CELL: EvalCompareCell = {
  column: REPORTED_COL,
  model: M2,
  value: 0.929,
  stated_ci: [0.921, 0.937],
  evidence: {
    basis: "reported",
    at: "2026-12-10T21:04:00Z",
    by: "key:k_01",
    location: "R26 line",
  },
  runs: 1,
};

const TABLE: EvalModelTable = {
  object: "eval_model_table",
  columns: [SCORED, REPORTED],
  columns_total: 2,
  param_columns: ["lr"],
  baseline: MODEL_A,
  rows: [
    {
      model: MODEL_B,
      params: { lr: "0.0001" },
      cells: [SCORED_CELL, REPORTED_CELL],
      gaps: [{ column: "col_aaaa", reason: "predictions_deleted" }],
    },
  ],
  total: 4,
  has_more: true,
  next_cursor: "c:1781171402000000:" + M2,
  scan: SCAN_PARTIAL,
};

test("modelTable sends only what is set, as the route names it, and returns the answer unchanged", async () => {
  const { client: lbb, seen } = client([{ body: TABLE }]);
  const page = await lbb.evals.modelTable({
    source: "trained",
    status: "done",
    method: "lora",
    baseFamily: "qwen3-vl",
    tag: "window",
    decision: "none",
    group: "D",
    used: "ds_7f3a",
    createdFrom: "2026-12-01",
    createdTo: "2026-12-12T00:00:00Z",
    param: "lr=0.0001",
    baseline: "rf-detr-s1",
    column: [SCORED_COL, REPORTED_COL],
    columns: 5,
    kind: "scored",
    groupBy: "param:lr",
    sort: "name",
    limit: 2,
    cursor: "c:1:x",
  });

  assert.deepEqual(page, TABLE);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.path, "/v1/evals/models/table");
  assert.equal(seen[0]?.body, undefined);
  assert.equal(seen[0]?.query.get("graph"), "g1");
  assert.deepEqual(
    Object.fromEntries(
      [...(seen[0]?.query.entries() ?? [])].filter(([k]) => k !== "graph"),
    ),
    {
      source: "trained",
      status: "done",
      method: "lora",
      base_family: "qwen3-vl",
      tag: "window",
      decision: "none",
      group: "D",
      used: "ds_7f3a",
      created_from: "2026-12-01",
      created_to: "2026-12-12T00:00:00Z",
      param: "lr=0.0001",
      baseline: "rf-detr-s1",
      column: `${SCORED_COL},${REPORTED_COL}`,
      columns: "5",
      kind: "scored",
      group_by: "param:lr",
      sort: "name",
      limit: "2",
      cursor: "c:1:x",
    },
  );
});

test("modelTable with no options sends no filter", async () => {
  const { client: lbb, seen } = client([{ body: TABLE }]);
  await lbb.evals.modelTable();
  assert.deepEqual([...(seen[0]?.query.keys() ?? [])], ["graph"]);
});

test("modelTable keeps a scored and a reported cell apart, and the warnings, the gaps and the scan as sent", async () => {
  const { client: lbb } = client([{ body: TABLE }]);
  const page = await lbb.evals.modelTable({ baseline: M1 });
  const row = page.rows[0];
  assert.deepEqual(
    page.columns.map((c) => [c.key, c.kind]),
    [
      [SCORED_COL, "scored"],
      [REPORTED_COL, "reported"],
    ],
  );
  // The scored cell has a paired interval; the reported cell has the interval the caller stated
  // and no difference of its own.
  assert.equal(
    row?.cells[0]?.vs_baseline?.interval?.method,
    "paired_bootstrap",
  );
  assert.equal(row?.cells[1]?.vs_baseline, undefined);
  assert.deepEqual(row?.cells[1]?.stated_ci, [0.921, 0.937]);
  assert.deepEqual(row?.cells[0]?.vs_baseline?.warnings, [SINGLE_SEED]);
  assert.deepEqual(row?.gaps, [
    { column: "col_aaaa", reason: "predictions_deleted" },
  ]);
  // A read that reached a bound says so, and the client does not call it whole.
  assert.equal(page.scan.complete, false);
  assert.deepEqual(page.scan.limits, [
    { what: "models", limit: 500, total: 800 },
  ]);
  assert.deepEqual(page.scan.arms_not_joined, { no_evidence: 1, no_model: 8 });
  assert.equal(page.has_more, true);
});

test("modelTable refuses more than 50 column keys before it sends anything", async () => {
  const { client: lbb, seen } = client([]);
  const keys = Array.from({ length: 51 }, (_, i) => `col_${i}`);
  await assert.rejects(
    async () => lbb.evals.modelTable({ column: keys }),
    RangeError,
  );
  assert.equal(seen.length, 0);
  await lbb.evals.modelTable({ column: keys.slice(0, 50) });
  assert.equal(seen.length, 1);
});

test("modelTable takes a single column key as it is", async () => {
  const { client: lbb, seen } = client([{ body: TABLE }]);
  await lbb.evals.modelTable({ column: SCORED_COL });
  assert.equal(seen[0]?.query.get("column"), SCORED_COL);
});

test("modelTablePages follows next_cursor and stops at the last page, whole pages with their own scan", async () => {
  const last: EvalModelTable = {
    ...TABLE,
    has_more: false,
    next_cursor: null,
    scan: SCAN_COMPLETE,
  };
  const { client: lbb, seen } = client([{ body: TABLE }, { body: last }]);
  const pages: EvalModelTable[] = [];
  for await (const page of lbb.evals.modelTablePages({
    limit: 1,
    kind: "scored",
  }))
    pages.push(page);

  assert.equal(pages.length, 2);
  assert.equal(pages[0]?.scan.complete, false);
  assert.equal(pages[1]?.scan.complete, true);
  assert.equal(seen[0]?.query.get("cursor"), null);
  assert.equal(seen[1]?.query.get("cursor"), TABLE.next_cursor);
  // The filters go with every page.
  assert.equal(seen[1]?.query.get("kind"), "scored");
  assert.equal(seen[1]?.query.get("limit"), "1");
});

test("modelTablePages stops when a page says more but has no cursor, and starts at the cursor it is given", async () => {
  const stuck: EvalModelTable = { ...TABLE, has_more: true, next_cursor: null };
  const { client: lbb, seen } = client([{ body: stuck }]);
  const pages: EvalModelTable[] = [];
  for await (const page of lbb.evals.modelTablePages({ cursor: "c:5:y" }))
    pages.push(page);
  assert.equal(pages.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.query.get("cursor"), "c:5:y");
});

const DIFF: EvalModelDiff = {
  object: "eval_model_diff",
  a: MODEL_B,
  b: MODEL_A,
  families: [
    {
      family: "seed",
      counted: true,
      differs: true,
      changes: [{ item: "seed", a: "2", b: "1" }],
    },
    { family: "data", counted: true, differs: false, same: ["symbols-train"] },
    { family: "base", counted: true, unknown_for: [M1] },
  ],
  families_differing: ["seed"],
  declared_control: false,
  columns: [SCORED, REPORTED],
  results: [
    {
      column: SCORED_COL,
      a: SCORED_CELL,
      b: { ...SCORED_CELL, model: M1, value: 0.9798, vs_baseline: null },
      delta: SCORED_DELTA,
    },
    {
      column: REPORTED_COL,
      a: REPORTED_CELL,
      b: { ...REPORTED_CELL, model: M1, value: 0.676 },
      delta: REPORTED_DELTA,
      warnings: REPORTED_DELTA.warnings,
    },
  ],
  not_comparable: [
    {
      a: "col_x1",
      b: "col_y2",
      warnings: [
        { code: "different_scorer", detail: "the scorer versions differ" },
      ],
    },
  ],
  only_a: ["col_only_a"],
  only_b: [],
  scan: SCAN_COMPLETE,
};

test("modelDiff sends a and b by id or name, and returns the pair unchanged: a delta only where the answer has one", async () => {
  const { client: lbb, seen } = client([{ body: DIFF }]);
  const diff = await lbb.evals.modelDiff("rf-detr-s2", M1);

  assert.deepEqual(diff, DIFF);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.path, "/v1/evals/models/diff");
  assert.equal(seen[0]?.query.get("a"), "rf-detr-s2");
  assert.equal(seen[0]?.query.get("b"), M1);
  assert.equal(seen[0]?.query.get("graph"), "g1");
  // The reported pair has no paired interval and says why; the client adds none.
  const reported = diff.results[1]?.delta;
  assert.equal(reported?.interval, undefined);
  assert.equal(reported?.interval_missing, "reported");
  assert.equal(reported?.verdict, "no_paired_interval");
  // A pair that cannot share a delta stays in not_comparable with its warning.
  assert.equal(
    diff.not_comparable?.[0]?.warnings?.[0]?.code,
    "different_scorer",
  );
  assert.equal(diff.families[2]?.differs, undefined);
  assert.deepEqual(diff.families[2]?.unknown_for, [M1]);
});

test("modelDiff needs both models and sends nothing without them", async () => {
  const { client: lbb, seen } = client([]);
  await assert.rejects(async () => lbb.evals.modelDiff("", M1), TypeError);
  await assert.rejects(async () => lbb.evals.modelDiff(M1, "  "), TypeError);
  assert.equal(seen.length, 0);
});

const EFFECTS: EvalModelEffects = {
  object: "eval_model_effects",
  columns: [REPORTED],
  models: [MODEL_A, MODEL_B],
  groups: [
    {
      family: "params",
      pairs: [
        {
          basis: "one_factor",
          families: ["params"],
          a: M2,
          b: M1,
          delta: REPORTED_DELTA,
        },
      ],
    },
  ],
  pairs_total: 3,
  scan: SCAN_COMPLETE,
};

test("modelEffects names the column by selector, family and limit, and keeps the pairs, their warnings and the total", async () => {
  const { client: lbb, seen } = client([{ body: EFFECTS }]);
  const effects = await lbb.evals.modelEffects({
    metric: "f1",
    label: "window",
    test: "clean-set-160",
    kind: "reported",
    family: "params",
    limit: 10,
  });

  assert.deepEqual(effects, EFFECTS);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.path, "/v1/evals/models/effects");
  assert.deepEqual(
    Object.fromEntries(
      [...(seen[0]?.query.entries() ?? [])].filter(([k]) => k !== "graph"),
    ),
    {
      metric: "f1",
      label: "window",
      test: "clean-set-160",
      kind: "reported",
      family: "params",
      limit: "10",
    },
  );
  // More pairs matched than were listed: the count is the server's.
  assert.equal(effects.pairs_total, 3);
  assert.equal(effects.groups[0]?.pairs.length, 1);
  assert.equal(effects.groups[0]?.pairs[0]?.delta.interval, undefined);
  assert.deepEqual(
    effects.groups[0]?.pairs[0]?.delta.warnings?.map((w) => w.code),
    ["reported_only", "single_seed"],
  );
});

test("modelEffects with a column key sends that key and nothing else", async () => {
  const { client: lbb, seen } = client([{ body: EFFECTS }]);
  await lbb.evals.modelEffects({ column: REPORTED_COL });
  assert.deepEqual(
    [...(seen[0]?.query.entries() ?? [])].filter(([k]) => k !== "graph"),
    [["column", REPORTED_COL]],
  );
});

const SEEDS: EvalModelSeeds = {
  object: "eval_model_seeds",
  status: "group",
  model: MODEL_B,
  members: [MODEL_A, MODEL_B],
  columns: [SCORED],
  bands: [
    {
      column: SCORED_COL,
      seeds: { source: "seeds", n: 2, min: 0.975, max: 0.9798, spread: 0.0048 },
      values: [
        { model: M1, value: 0.9798 },
        { model: M2, value: 0.975 },
      ],
    },
  ],
  scan: SCAN_COMPLETE,
};

test("modelSeeds sends the model as id with the selector and returns the bands unchanged", async () => {
  const { client: lbb, seen } = client([{ body: SEEDS }]);
  const seeds = await lbb.evals.modelSeeds("rf-detr-s2", {
    column: SCORED_COL,
    kind: "scored",
  });

  assert.deepEqual(seeds, SEEDS);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.path, "/v1/evals/models/seeds");
  assert.equal(seen[0]?.query.get("id"), "rf-detr-s2");
  assert.equal(seen[0]?.query.get("column"), SCORED_COL);
  assert.equal(seen[0]?.query.get("kind"), "scored");
  assert.equal(seeds.bands[0]?.seeds?.spread, 0.0048);
  assert.equal(seeds.bands[0]?.reruns, undefined);
});

test("modelSeeds answers a model with no group as the server says, and needs a model", async () => {
  const single: EvalModelSeeds = {
    ...SEEDS,
    status: "unknown_factors",
    members: [MODEL_A],
    bands: [],
    warnings: [{ code: "single_seed", detail: "no band exists" }],
  };
  const { client: lbb, seen } = client([{ body: single }]);
  const seeds = await lbb.evals.modelSeeds(M1);
  assert.equal(seeds.status, "unknown_factors");
  assert.deepEqual(seeds.bands, []);
  await assert.rejects(async () => lbb.evals.modelSeeds(""), TypeError);
  assert.equal(seen.length, 1);
});

const PROGRESS: EvalModelProgressSeries = {
  object: "eval_model_progress",
  column: SCORED,
  color_by: "method",
  colors: ["fine-tune"],
  points: [
    {
      model: M1,
      name: "rf-detr-s1",
      at: "2026-12-10T08:12:41Z",
      value: 0.9798,
      color: "fine-tune",
      decision: "keep",
      best_so_far: true,
      kind: "scored",
    },
    {
      model: M2,
      name: "rf-detr-s2",
      at: "2026-12-11T09:40:02Z",
      value: 0.975,
      color: "fine-tune",
      best_so_far: false,
      kind: "scored",
    },
  ],
  scan: SCAN_COMPLETE,
};

test("modelProgress sends the selector and color_by", async () => {
  const { client: lbb, seen } = client([{ body: PROGRESS }]);
  const series = await lbb.evals.modelProgress({
    column: SCORED_COL,
    colorBy: "base_family",
  });

  assert.deepEqual(series, PROGRESS);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.path, "/v1/evals/models/progress");
  assert.equal(seen[0]?.query.get("column"), SCORED_COL);
  assert.equal(seen[0]?.query.get("color_by"), "base_family");
  assert.equal(seen[0]?.query.get("colorBy"), null);
});

test("modelProgress passes the 400 of a selector that names no column or several, with its param", async () => {
  const { client: lbb } = client([
    {
      status: 400,
      body: {
        error: {
          type: "invalid_request",
          code: "invalid_request",
          param: "column",
          message: "the selector matches 2 columns: col_a, col_b",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.modelProgress({ metric: "f1" }),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 400 &&
      error.code === "invalid_request" &&
      error.param === "column" &&
      /col_a, col_b/.test(error.message),
  );
});

const BEST: EvalModelBest = {
  object: "eval_model_best",
  columns: [SCORED],
  models: [MODEL_A, MODEL_B],
  best: [
    {
      column: SCORED_COL,
      best: { ...SCORED_CELL, model: M1, value: 0.9798, vs_baseline: null },
      candidates: 3,
      tied: [{ model: M2, value: 0.975, delta: SCORED_DELTA }],
      unresolved: [
        {
          model: "mdl_77",
          value: 0.9,
          delta: {
            ...REPORTED_DELTA,
            column: SCORED_COL,
            warnings: [{ code: "incomplete", detail: "predictions deleted" }],
          },
        },
      ],
    },
  ],
  scan: SCAN_COMPLETE,
};

test("modelBest sends the selector and keeps the ties apart from the models with no interval to the best", async () => {
  const { client: lbb, seen } = client([{ body: BEST }]);
  const best = await lbb.evals.modelBest({ metric: "f1", kind: "scored" });

  assert.deepEqual(best, BEST);
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.path, "/v1/evals/models/best");
  assert.equal(seen[0]?.query.get("metric"), "f1");
  assert.equal(seen[0]?.query.get("kind"), "scored");
  const entry = best.best[0];
  assert.equal(entry?.tied?.[0]?.delta.interval?.method, "paired_bootstrap");
  assert.equal(entry?.unresolved?.[0]?.delta.interval, undefined);
  assert.equal(entry?.unresolved?.[0]?.delta.verdict, "no_paired_interval");
});

test("an empty list of tied and unresolved models is as the server sent it", async () => {
  const bare: EvalModelBest = {
    ...BEST,
    best: [{ column: SCORED_COL, best: SCORED_CELL, candidates: 1 }],
  };
  const { client: lbb } = client([{ body: bare }]);
  const best = await lbb.evals.modelBest();
  assert.equal(best.best[0]?.tied, undefined);
  assert.equal(best.best[0]?.unresolved, undefined);
});

test("every read is a GET with no body, in the graph of the client", async () => {
  const { client: lbb, seen } = client([]);
  await lbb.evals.modelTable();
  await lbb.evals.modelDiff("a", "b");
  await lbb.evals.modelEffects();
  await lbb.evals.modelSeeds("a");
  await lbb.evals.modelProgress({ column: SCORED_COL });
  await lbb.evals.modelBest();
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.path}`),
    [
      "GET /v1/evals/models/table",
      "GET /v1/evals/models/diff",
      "GET /v1/evals/models/effects",
      "GET /v1/evals/models/seeds",
      "GET /v1/evals/models/progress",
      "GET /v1/evals/models/best",
    ],
  );
  for (const call of seen) {
    assert.equal(call.body, undefined);
    assert.equal(call.query.get("graph"), "g1");
    assert.equal(call.query.has("direction"), false);
  }
});

test("a 404 of a model the graph does not have reaches the caller as it came", async () => {
  const { client: lbb } = client([
    {
      status: 404,
      body: {
        error: {
          type: "not_found",
          code: "not_found",
          message: "model nope not found",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.modelDiff("nope", M1),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 404 &&
      /nope/.test(error.message),
  );
});

test("a 503 read timeout is thrown for the caller to retry", async () => {
  const { client: lbb, seen } = client([
    {
      status: 503,
      body: {
        error: {
          type: "api_error",
          code: "read_timeout",
          message: "the read timed out",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.modelBest(),
    (error: unknown) => error instanceof LbbError && error.status === 503,
  );
  assert.equal(seen.length, 1);
});

test("supportsModelComparison reads the capability of GET /version", async () => {
  const yes = client([
    { body: { capabilities: [MODEL_COMPARISON_CAPABILITY] } },
  ]);
  assert.equal(await yes.client.evals.supportsModelComparison(), true);
  assert.equal(yes.seen[0]?.path, "/version");
  const no = client([{ body: { capabilities: ["graph_activity_v1"] } }]);
  assert.equal(await no.client.evals.supportsModelComparison(), false);
  const none = client([{ body: {} }]);
  assert.equal(await none.client.evals.supportsModelComparison(), false);
  assert.equal(MODEL_COMPARISON_CAPABILITY, "model_comparison_reads_v1");
});

const DIRECTION = "model_comparison_direction_v1";
const VERSION = {
  body: { capabilities: [MODEL_COMPARISON_CAPABILITY, DIRECTION] },
};
const LOWER = { column: REPORTED_COL, direction: "lower" } as const;
const LOWER_PROGRESS: EvalModelProgressSeries = {
  ...PROGRESS,
  direction: "lower",
  column: REPORTED,
  points: PROGRESS.points.map((point, i) => ({
    ...point,
    kind: "reported",
    value: i ? 3 : 8,
    best_so_far: true,
  })),
};
const LOWER_EFFECTS: EvalModelEffects = {
  ...EFFECTS,
  direction: "lower",
  scan: SCAN_PARTIAL,
  groups: [
    {
      family: "params",
      pairs: [
        {
          ...EFFECTS.groups[0].pairs[0],
          delta: {
            ...REPORTED_DELTA,
            a_value: 3,
            b_value: 8,
            value: -5,
            interval_missing: null,
            interval: { low: -6, high: 0, method: "stated" },
          },
        },
      ],
    },
  ],
};
const HIGHER_BEST: EvalModelBest = {
  ...BEST,
  direction: "higher",
  columns: [REPORTED],
  best: [{ column: REPORTED_COL, best: REPORTED_CELL, candidates: 1 }],
};

test("direction checks both capabilities once, keeps graph scope and returns server ranking and signed evidence", async () => {
  const { client: lbb, seen } = client([
    VERSION,
    { body: LOWER_PROGRESS },
    { body: LOWER_EFFECTS },
    { body: HIGHER_BEST },
  ]);
  assert.equal(await lbb.evals.supportsModelComparisonDirection(), true);
  assert.deepEqual(await lbb.evals.modelProgress(LOWER), LOWER_PROGRESS);
  assert.deepEqual(
    await lbb.evals.modelEffects({ ...LOWER, family: "params", limit: 1 }),
    LOWER_EFFECTS,
  );
  assert.deepEqual(
    await lbb.evals.modelBest({
      ...LOWER,
      direction: "higher",
      kind: "reported",
    }),
    HIGHER_BEST,
  );
  assert.deepEqual(
    seen.map((s) => [s.method, s.path, s.query.get("direction")]),
    [
      ["GET", "/version", null],
      ["GET", "/v1/evals/models/progress", "lower"],
      ["GET", "/v1/evals/models/effects", "lower"],
      ["GET", "/v1/evals/models/best", "higher"],
    ],
  );
  for (const { query } of seen.slice(1)) {
    assert.equal(query.get("graph"), "g1");
    assert.deepEqual(query.getAll("column"), [REPORTED_COL]);
  }
  assert.equal(seen[2].query.get("limit"), "1");
  assert.equal(seen[3].query.get("kind"), "reported");
});

for (const method of ["modelBest", "modelEffects", "modelProgress"] as const) {
  test(`${method} gates and checks the echo against the ranking sent, even with changing getters`, async () => {
    const legacy = {
      modelBest: BEST,
      modelEffects: EFFECTS,
      modelProgress: PROGRESS,
    };
    for (const supported of [false, true]) {
      const { client: lbb, seen } = client([
        supported
          ? VERSION
          : { body: { capabilities: [MODEL_COMPARISON_CAPABILITY] } },
        { body: legacy[method] },
      ]);
      let reads = 0;
      const request = lbb.evals[method]({
        column: REPORTED_COL,
        get direction() {
          return ++reads === 1 ? LOWER.direction : undefined;
        },
      });
      if (supported) await assert.rejects(request, /direction=lower/);
      else await assert.rejects(request, LbbCapabilityError);
      assert.equal(reads, 1);
      assert.equal(seen[0].path, "/version");
      assert.equal(seen.length, supported ? 2 : 1);
      if (supported)
        assert.deepEqual(seen[1].query.getAll("direction"), ["lower"]);
    }
  });

  test(`${method} validates the first selector values, including an unexpected columns option`, async () => {
    const { client: lbb, seen } = client([]);
    for (const [field, invalid, valid] of [
      ["column", "not-a-key", REPORTED_COL],
      ["kind", "scored", "reported"],
      ["columns", 1, undefined],
    ] as const) {
      let reads = 0;
      const options = Object.defineProperty({ ...LOWER }, field, {
        enumerable: true,
        get: () => (++reads === 1 ? invalid : valid),
      });
      await assert.rejects(lbb.evals[method](options), /exact reported column/);
      assert.equal(reads, 1);
    }
    assert.equal(seen.length, 0);
  });
}

test("neither capability alone allows a ranked read", async () => {
  for (const capability of [MODEL_COMPARISON_CAPABILITY, DIRECTION]) {
    const { client: lbb, seen } = client([
      { body: { capabilities: [capability] } },
    ]);
    assert.equal(await lbb.evals.supportsModelComparisonDirection(), false);
    await assert.rejects(lbb.evals.modelBest(LOWER), LbbCapabilityError);
    assert.deepEqual(
      seen.map((s) => s.path),
      ["/version"],
    );
  }
});

test("every ranked answer needs the echo, even after success and with no pairs", async () => {
  const empty = {
    ...EFFECTS,
    groups: [],
    columns: [],
    models: [],
    pairs_total: 0,
  };
  const { client: lbb, seen } = client([
    VERSION,
    { body: { ...empty, direction: "lower" } },
    { body: empty },
    { body: HIGHER_BEST },
    { body: { ...LOWER_PROGRESS, points: [], direction: null } },
    { body: { ...BEST, direction: "lower" } },
  ]);
  assert.equal((await lbb.evals.modelEffects(LOWER)).pairs_total, 0);
  await assert.rejects(lbb.evals.modelEffects(LOWER), /direction=lower/);
  await assert.rejects(lbb.evals.modelBest(LOWER), /direction=lower/);
  await assert.rejects(lbb.evals.modelProgress(LOWER), /direction=lower/);
  await assert.rejects(lbb.evals.modelBest(LOWER), /column/);
  assert.equal(seen.length, 6);
});

test("direction rejects unsupported reads and selectors before any request", async () => {
  const { client: lbb, seen } = client([]);
  for (const options of [
    { direction: "lower", metric: "loss" },
    { ...LOWER, column: `${REPORTED_COL},` },
    { ...LOWER, column: ` ${REPORTED_COL}` },
    { ...LOWER, columns: 1 },
    { ...LOWER, kind: "scored" },
    { ...LOWER, direction: "" },
    { ...LOWER, direction: "LOWER" },
  ])
    await assert.rejects(
      lbb.evals.modelBest(options as ModelRankingOptions),
      TypeError,
    );
  assert.throws(() => lbb.evals.modelTable(LOWER), /direction/);
  assert.throws(() => lbb.evals.modelSeeds(M1, LOWER), /direction/);
  assert.throws(
    () => lbb.evals.modelDiff(M1, M2, { ...LOWER, timeoutMs: 1 }),
    /direction/,
  );
  assert.equal(seen.length, 0);
});

test("a server refusal of a stale reported key is not a request for the legacy ranking", async () => {
  const { client: lbb, seen } = client([
    VERSION,
    {
      status: 400,
      body: { error: { code: "invalid_request", param: "column" } },
    },
  ]);
  await assert.rejects(
    lbb.evals.modelBest(LOWER),
    (error: unknown) =>
      error instanceof LbbError &&
      error.status === 400 &&
      error.param === "column" &&
      error.code === "invalid_request",
  );
  assert.equal(seen.length, 2);
});

// ---- against the contract ------------------------------------------------------------------
//
// These two tests wait for the server lane: they run once `contracts/openapi.json` lists the six
// routes and their schemas, and skip before that. The first checks that every query field a read
// sends is a parameter of its route. The second checks that the answers above, which are typed
// with the client's own types, are valid against the contract's schemas: no field the contract
// lacks, every required field present, every enum value one of its values.

type Spec = {
  paths: Record<string, Record<string, { parameters?: QueryParameter[] }>>;
  components: { schemas: Record<string, Json> };
};
type QueryParameter = {
  name: string;
  in: string;
  required?: boolean;
  schema?: Json;
};
type Json = Record<string, any>;

function contract(): Spec {
  let dir = process.cwd();
  for (;;) {
    const candidate = resolve(dir, "contracts/openapi.json");
    if (existsSync(candidate))
      return JSON.parse(readFileSync(candidate, "utf8")) as Spec;
    const parent = resolve(dir, "..");
    if (parent === dir) throw new Error("contracts/openapi.json not found");
    dir = parent;
  }
}

const SPEC = contract();
const LISTED = "/v1/evals/models/table" in SPEC.paths;
const WAITS =
  "waits for the server lane: contracts/openapi.json does not list the six /v1/evals/models comparison reads yet";

function problems(schema: Json, value: unknown, at: string, out: string[]) {
  if (schema.$ref) {
    const name = String(schema.$ref).split("/").pop() as string;
    return problems(SPEC.components.schemas[name] as Json, value, at, out);
  }
  const options = (schema.oneOf ?? schema.anyOf) as Json[] | undefined;
  if (options) {
    const fits = options.some((option) => {
      const found: string[] = [];
      problems(option, value, at, found);
      return found.length === 0;
    });
    if (!fits) out.push(`${at}: fits none of the ${options.length} options`);
    return;
  }
  for (const part of (schema.allOf ?? []) as Json[])
    problems(part, value, at, out);
  const types = ([] as string[]).concat(schema.type ?? []);
  if (value === null) {
    if (types.length > 0 && !types.includes("null")) out.push(`${at}: null`);
    return;
  }
  const kind = Array.isArray(value) ? "array" : typeof value;
  const fitsType = (type: string) =>
    type === "integer"
      ? Number.isInteger(value)
      : type === "number"
        ? typeof value === "number"
        : type === kind;
  if (types.length > 0 && !types.some(fitsType))
    out.push(`${at}: ${kind} is not ${types.join(" or ")}`);
  if (schema.enum && !schema.enum.includes(value))
    out.push(`${at}: ${String(value)} is not one of ${schema.enum.join(", ")}`);
  if (Array.isArray(value))
    value.forEach((item, i) =>
      problems((schema.items ?? {}) as Json, item, `${at}[${i}]`, out),
    );
  else if (kind === "object") {
    const fields = value as Json;
    const known = (schema.properties ?? {}) as Record<string, Json>;
    for (const name of (schema.required ?? []) as string[])
      if (!(name in fields)) out.push(`${at}: ${name} is missing`);
    for (const [name, field] of Object.entries(fields)) {
      const child = (known[name] ?? schema.additionalProperties) as
        Json | boolean | undefined;
      if (child === undefined || child === false)
        out.push(`${at}: ${name} is not in the contract`);
      else if (child !== true) problems(child, field, `${at}.${name}`, out);
    }
  }
}

test(
  "the query fields of each read are parameters of its route in the contract",
  { skip: LISTED ? false : WAITS },
  async () => {
    const { client: lbb, seen } = client([]);
    await lbb.evals.modelTable({
      source: "trained",
      status: "done",
      method: "m",
      baseFamily: "f",
      tag: "t",
      decision: "keep",
      group: "g",
      used: "ds_1",
      createdFrom: "2026-12-01",
      createdTo: "2026-12-02",
      param: "k=v",
      baseline: "b",
      column: ["col_a"],
      columns: 1,
      kind: "scored",
      groupBy: "group",
      sort: "name",
      limit: 1,
      cursor: "c",
    });
    await lbb.evals.modelDiff("a", "b");
    const selector = {
      column: "col_a",
      metric: "f1",
      label: "all",
      test: "t",
      kind: "scored",
    } as const;
    await lbb.evals.modelEffects({ ...selector, family: "data", limit: 1 });
    await lbb.evals.modelSeeds("a", selector);
    await lbb.evals.modelProgress({ ...selector, colorBy: "method" });
    await lbb.evals.modelBest(selector);
    for (const call of seen) {
      const declared = new Set(
        (SPEC.paths[call.path]?.get?.parameters ?? []).map((p) => p.name),
      );
      assert.ok(declared.size > 0, `${call.path} is not in the contract`);
      const sent = [...call.query.keys()].filter((key) => key !== "graph");
      assert.deepEqual(
        sent.filter((key) => !declared.has(key)),
        [],
        `${call.path} gets a field its route does not take`,
      );
    }
  },
);

test("only the three ranking reads have an optional direction query", () => {
  const ranking = ["effects", "progress", "best"];
  for (const name of ["table", "diff", "seeds", ...ranking]) {
    const parameters =
      SPEC.paths[`/v1/evals/models/${name}`].get.parameters ?? [];
    const direction = parameters.filter(
      (p) => p.in === "query" && p.name === "direction",
    );
    assert.equal(direction.length, ranking.includes(name) ? 1 : 0, name);
    if (ranking.includes(name)) {
      assert.equal(direction[0].required ?? false, false);
      assert.equal(
        direction[0].schema?.$ref,
        "#/components/schemas/EvalCompareDirection",
      );
    }
  }
});

test(
  "the answers of these tests are valid against the schemas of the contract",
  {
    skip:
      "EvalModelTable" in SPEC.components.schemas
        ? false
        : "waits for the server lane: contracts/openapi.json has no schema EvalModelTable yet",
  },
  () => {
    const answers: [string, unknown][] = [
      ["EvalModelTable", TABLE],
      ["EvalModelDiff", DIFF],
      ["EvalModelEffects", EFFECTS],
      ["EvalModelSeeds", SEEDS],
      ["EvalModelProgressSeries", PROGRESS],
      ["EvalModelBest", BEST],
      ["EvalModelEffects", LOWER_EFFECTS],
      ["EvalModelProgressSeries", LOWER_PROGRESS],
      ["EvalModelBest", HIGHER_BEST],
    ];
    for (const [name, answer] of answers) {
      const found: string[] = [];
      problems({ $ref: `#/components/schemas/${name}` }, answer, name, found);
      assert.deepEqual(found, [], name);
    }
  },
);
