import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LbbCapabilityError,
  LbbClient,
  LbbError,
  type FetchLike,
} from "./client.js";
import type {
  EvalExamplesRouteComparisonEstimateRequest,
  EvalExamplesRouteComparisonRequest,
  EvalRouteComparisonOptions,
} from "./index.js";

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}

type Answer = { status?: number; body?: unknown };

function client(answers: (Answer | Error)[]) {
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
    if (answer instanceof Error) throw answer;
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
      graph: "plans",
      fetch,
      retryDelayMs: 0,
      maxRetries: 0,
    }),
    seen,
  };
}

const DS = "ds_1765263000000a1b2c3d4e5f6";
const EX = "ex_0123456789abcdef01234567";

test("a dataset of kind examples is created from a template, with an idempotency key", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        id: DS,
        object: "eval_dataset",
        created: "2026-12-09T10:00:00Z",
        name: "plans",
        kind: "examples",
        item_count: 0,
        storage: "graph",
        profile_rev: 1,
        origin: { kind: "upload" },
        counts: { examples: 0, by_status: {}, by_split: {} },
      },
    },
  ]);
  const made = await lbb.evals.datasets.create({
    name: "plans",
    kind: "examples",
    template: "vision.measure",
    origin: { kind: "upload" },
  });
  assert.equal(made.kind, "examples");
  assert.equal(made.profile_rev, 1);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/datasets");
  assert.deepEqual(seen[0]?.body, {
    name: "plans",
    kind: "examples",
    template: "vision.measure",
    origin: { kind: "upload" },
  });
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /eval-datasets\.create/,
  );
});

test("the profile is replaced against the revision read, and the report is one read", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        id: DS,
        object: "eval_dataset",
        created: "2026-12-09T10:00:00Z",
        name: "plans",
        kind: "examples",
        item_count: 0,
        profile_rev: 2,
      },
    },
    {
      body: {
        object: "examples_report",
        dataset: DS,
        profile_rev: 2,
        counts: { examples: 3, by_status: { done: 3 }, by_split: {} },
        queues: { todo: 0, disagree: 1, uncertain: 0, audit: 3, proposals: 0 },
        agreement: {
          examples_judged: 3,
          items: 4,
          with_majority: 3,
          examples_all_items_with_majority: 2,
          judgments: 8,
          abstain: 0,
          tie: 0,
        },
        labels: [{ code: 1, name: "Flow", selectors: ["polyline"] }],
      },
    },
  ]);
  const updated = await lbb.evals.datasets.updateProfile(
    DS,
    { v: 1, slots: [], labels: [] },
    1,
  );
  assert.equal(updated.profile_rev, 2);
  assert.equal(seen[0]?.path, "/v1/evals/datasets/profile");
  assert.deepEqual(seen[0]?.body, {
    id: DS,
    profile: { v: 1, slots: [], labels: [] },
    expected_rev: 1,
  });
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /eval-datasets\.profile/,
  );
  const report = await lbb.evals.datasets.report(DS);
  assert.equal(report.queues.disagree, 1);
  assert.equal(report.labels[0]?.name, "Flow");
  assert.equal(seen[1]?.method, "GET");
  assert.equal(seen[1]?.path, "/v1/evals/datasets/report");
  assert.equal(seen[1]?.query.get("id"), DS);
});

test("examples are saved with an idempotency key and read back", async () => {
  const saved = {
    object: "example_save",
    dataset: DS,
    commit_seq: 12,
    results: [
      {
        key: "plan-01",
        id: EX,
        outcome: "created",
        rev: "rv_aaaaaaaaaaaaaaaaaaaaaaaa",
        annotation_ids: ["a1"],
      },
    ],
  };
  const { client: lbb, seen } = client([
    { body: saved },
    {
      body: {
        object: "example",
        dataset: DS,
        id: EX,
        rev: "rv_aaaaaaaaaaaaaaaaaaaaaaaa",
        commit_seq: 12,
        example: { key: "plan-01", status: "todo" },
        files: [{ sha256: "a".repeat(64), name: "p.png", bytes: 3 }],
      },
    },
  ]);
  const result = await lbb.evals.examples.save({
    dataset: DS,
    via: "mcp",
    examples: [
      {
        key: "plan-01",
        status: "todo",
        slots: [{ name: "image", file: "a".repeat(64) }],
        annotations: [
          {
            id: "a1",
            body: { kind: "label", label: "Flow" },
            selector: {
              t: "polyline",
              v: [
                [0, 0],
                [10, 10],
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(result.results[0]?.id, EX);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/examples");
  assert.equal(seen[0]?.body?.via, "mcp");
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /eval-examples\.save/,
  );
  const read = await lbb.evals.examples.get(DS, "plan-01", {
    asOfCommitSeq: 11,
  });
  assert.equal(read.rev, "rv_aaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(seen[1]?.path, "/v1/evals/examples/get");
  assert.equal(seen[1]?.query.get("dataset"), DS);
  assert.equal(seen[1]?.query.get("example"), "plan-01");
  assert.equal(seen[1]?.query.get("as_of_commit_seq"), "11");
});

test("a list sends its filters and all follows the cursor", async () => {
  const summary = (key: string) => ({
    id: EX,
    key,
    status: "done",
    position: 0,
    annotations: 2,
    judgments: 0,
    uncertain: false,
  });
  const { client: lbb, seen } = client([
    {
      body: {
        object: "example_list",
        dataset: DS,
        data: [summary("a")],
        has_more: true,
        next_cursor: "c1",
      },
    },
    {
      body: {
        object: "example_list",
        dataset: DS,
        data: [summary("b")],
        has_more: false,
      },
    },
  ]);
  const keys: string[] = [];
  for await (const row of lbb.evals.examples.all(DS, {
    queue: "disagree",
    resolved: false,
    split: "unassigned",
    label: "Flow",
    status: "done",
    limit: 1,
  }))
    keys.push(row.key);
  assert.deepEqual(keys, ["a", "b"]);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.path, "/v1/evals/examples");
  assert.equal(seen[0]?.query.get("queue"), "disagree");
  assert.equal(seen[0]?.query.get("resolved"), "false");
  assert.equal(seen[0]?.query.get("split"), "unassigned");
  assert.equal(seen[0]?.query.get("label"), "Flow");
  assert.equal(seen[0]?.query.get("status"), "done");
  assert.equal(seen[0]?.query.get("limit"), "1");
  assert.equal(seen[1]?.query.get("cursor"), "c1");
});

test("history, delete, judge and adjudicate use their routes", async () => {
  const adjudication = {
    mode: "majority",
    raters: 2,
    items: [{ result: "decisive", judgments: ["j1", "j2"], gold: "g1" }],
    resolved: false,
  };
  const { client: lbb, seen } = client([
    {
      body: {
        object: "example_history",
        dataset: DS,
        id: EX,
        commits: [
          { seq: 12, at: "2026-12-09T10:00:00Z", added: 5, removed: 0 },
        ],
        has_more: false,
      },
    },
    { body: { id: EX, object: "example", deleted: true, commit_seq: 13 } },
    {
      body: {
        object: "example",
        dataset: DS,
        id: EX,
        rater: "account:42",
        annotation_ids: ["j1"],
        commit_seq: 14,
        adjudication,
      },
    },
    { body: { object: "example", dataset: DS, id: EX, adjudication } },
  ]);
  const history = await lbb.evals.examples.history(DS, "plan-01", { limit: 5 });
  assert.equal(history.commits[0]?.seq, 12);
  assert.equal(seen[0]?.path, "/v1/evals/examples/history");
  assert.equal(seen[0]?.query.get("limit"), "5");
  const deleted = await lbb.evals.examples.delete(DS, "plan-01");
  assert.equal(deleted.deleted, true);
  assert.equal(seen[1]?.method, "DELETE");
  assert.equal(seen[1]?.query.get("dataset"), DS);
  assert.match(
    seen[1]?.headers["idempotency-key"] ?? "",
    /eval-examples\.delete/,
  );
  const judged = await lbb.evals.examples.judge({
    dataset: DS,
    example: "plan-01",
    rater: "alice",
    via: "mcp",
    annotations: [{ body: { kind: "abstain" } }],
  });
  assert.equal(judged.rater, "account:42");
  assert.equal(seen[2]?.path, "/v1/evals/examples/judgments");
  assert.equal(seen[2]?.body?.rater, "alice");
  const adjudicated = await lbb.evals.examples.adjudicate({
    dataset: DS,
    example: "plan-01",
    pick: ["j1"],
  });
  assert.equal(adjudicated.adjudication.items[0]?.gold, "g1");
  assert.equal(seen[3]?.path, "/v1/evals/examples/adjudicate");
  assert.deepEqual(seen[3]?.body?.pick, ["j1"]);
});

test("a refused save keeps the code and the reasons of the server", async () => {
  const { client: lbb } = client([
    {
      status: 400,
      body: {
        error: {
          type: "invalid_request_error",
          code: "example_invalid",
          message: "the example breaks 1 rule",
          param: null,
          request_id: "req_1",
          details: [
            {
              example: "plan-01",
              annotation: "a1",
              path: "selector",
              message: "polyline not allowed for Valve",
              code: "selector_not_allowed",
            },
          ],
        },
      },
    },
    {
      status: 409,
      body: {
        error: {
          type: "conflict_error",
          code: "examples_not_enabled",
          message: "off",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.examples.save({ dataset: DS, examples: [] }),
    (error: unknown) => {
      assert.ok(error instanceof LbbError);
      assert.equal(error.status, 400);
      assert.equal(error.code, "example_invalid");
      const details = error.details as unknown as { code: string }[];
      assert.equal(details[0]?.code, "selector_not_allowed");
      return true;
    },
  );
  await assert.rejects(lbb.evals.examples.list(DS), (error: unknown) => {
    assert.ok(error instanceof LbbError);
    assert.equal(error.code, "examples_not_enabled");
    return true;
  });
});

const CAPABLE = { body: { capabilities: ["evals_measurements_v1"] } };

test("classificationReport keeps graph scope and decimal pins, never retries a refusal as an empty result", async () => {
  const options = {
    release: "rel_" + "a".repeat(24),
    rootDigest: "blake3:" + "a".repeat(64),
    graphEpoch: "18446744073709551615",
    task: "route",
    baselineSha256: "a".repeat(64),
    candidateSha256: "b".repeat(64),
  };
  const { client: lbb, seen } = client([
    { body: { capabilities: ["examples_classification_report_v1"] } },
    {
      body: {
        ci_low: null,
        attribution: "unverified",
        promotion_eligible: false,
      },
    },
    { status: 403, body: { error: { code: "forbidden", message: "denied" } } },
  ]);
  const report = await lbb.evals.examples.classificationReport(DS, options);
  assert.equal(report.promotion_eligible, false);
  assert.equal(report.ci_low, null);
  assert.equal(seen[1]?.method, "GET");
  assert.equal(seen[1]?.path, "/v1/evals/examples/classification-report");
  assert.equal(seen[1]?.body, undefined);
  assert.deepEqual(Object.fromEntries(seen[1]!.query), {
    graph: "plans",
    dataset: DS,
    release: options.release,
    root_digest: options.rootDigest,
    graph_epoch: options.graphEpoch,
    task: options.task,
    baseline_sha256: options.baselineSha256,
    candidate_sha256: options.candidateSha256,
  });
  await assert.rejects(
    lbb.evals.examples.classificationReport(DS, options),
    (e: unknown) => e instanceof LbbError && e.status === 403,
  );
  const old = client([CAPABLE]);
  await assert.rejects(
    old.client.evals.examples.classificationReport(DS, options),
    /examples_classification_report_v1/,
  );
  assert.equal(old.seen.length, 1);
});

const ROUTE_CAPABILITY = "examples_route_comparison_v1";
const ROUTE_CAPABLE = { body: { capabilities: [ROUTE_CAPABILITY] } };
const frozenSplit = {
  dataset: DS,
  release: "rel_" + "a".repeat(24),
  root_digest: "blake3:" + "a".repeat(64),
  graph_epoch: "18446744073709551615",
};
const estimateRequest: EvalExamplesRouteComparisonEstimateRequest = {
  ...frozenSplit,
  model: "local-route",
};
const paidRequest: EvalExamplesRouteComparisonRequest = {
  ...frozenSplit,
  expected_estimate_digest: "b".repeat(64),
  expected_jev: { provider: "typesafe", model: "jev-latest" },
  pins: {
    model: estimateRequest.model,
    adapter_sha256: "c".repeat(64),
    base_sha256: "d".repeat(64),
    config_sha256: "e".repeat(64),
  },
  stop_micro_usd: 1000,
};

// JavaScript callers (or casts) can supply options excluded from the TS API.
const unsafePaidOptions = {
  expectedGraphEpoch: frozenSplit.graph_epoch,
  idempotencyKey: "must-not-be-sent",
  headers: { "Idempotency-Key": "also-not-sent", "x-trace-id": "trace" },
  retry: true,
  maxRetries: 3,
} as EvalRouteComparisonOptions;

test("route comparison estimate and paid dispatch send exact frozen pins without an idempotency key", async () => {
  const estimate = { estimate_digest: paidRequest.expected_estimate_digest };
  const report = { spend: { actual_micro_usd: 721 }, diagnostic_only: true };
  const { client: lbb, seen } = client([
    ROUTE_CAPABLE,
    { body: estimate },
    { body: report },
  ]);
  assert.deepEqual(
    await lbb.evals.examples.routeComparisonEstimate(
      estimateRequest,
      unsafePaidOptions,
    ),
    estimate,
  );
  assert.deepEqual(
    await lbb.evals.examples.routeComparison(paidRequest, unsafePaidOptions),
    report,
  );
  assert.deepEqual(
    seen.map(({ method, path }) => [method, path]),
    [
      ["GET", "/version"],
      ["POST", "/v1/evals/examples/route-comparison/estimate"],
      ["POST", "/v1/evals/examples/route-comparison"],
    ],
  );
  assert.deepEqual(seen[1]?.body, estimateRequest);
  assert.deepEqual(seen[2]?.body, paidRequest);
  for (const { query, headers } of seen.slice(1)) {
    assert.deepEqual(Object.fromEntries(query), {
      graph: "plans",
      expected_graph_epoch: frozenSplit.graph_epoch,
    });
    assert.ok(
      !Object.keys(headers).some(
        (name) => name.toLowerCase() === "idempotency-key",
      ),
    );
    assert.equal(headers["x-trace-id"], "trace");
  }
});

test("both frozen comparison calls require examples_route_comparison_v1 before dispatch", async () => {
  const { client: lbb, seen } = client([CAPABLE]);
  const missingCapability = (error: unknown) =>
    error instanceof LbbCapabilityError &&
    error.capability === ROUTE_CAPABILITY;
  await assert.rejects(
    lbb.evals.examples.routeComparisonEstimate(estimateRequest),
    missingCapability,
  );
  await assert.rejects(
    lbb.evals.examples.routeComparison(paidRequest),
    missingCapability,
  );
  assert.deepEqual(
    seen.map(({ path }) => path),
    ["/version"],
  );
});

test("a conflicting route comparison epoch is rejected before any HTTP request", async () => {
  const { client: lbb, seen } = client([ROUTE_CAPABLE]);
  const options = { expectedGraphEpoch: "2" };
  const mismatch = {
    name: "TypeError",
    message: /expectedGraphEpoch.*graph_epoch/,
  };
  await assert.rejects(
    lbb.evals.examples.routeComparisonEstimate(estimateRequest, options),
    mismatch,
  );
  await assert.rejects(
    lbb.evals.examples.routeComparison(paidRequest, options),
    mismatch,
  );
  assert.equal(seen.length, 0);
});

test("routeComparison never retries paid dispatch after a 503 or a lost response", async () => {
  const { client: lbb, seen } = client([
    ROUTE_CAPABLE,
    {
      status: 503,
      body: { error: { code: "unavailable", message: "unavailable" } },
    },
    new Error("connection reset"),
  ]);
  await assert.rejects(
    lbb.evals.examples.routeComparison(paidRequest, unsafePaidOptions),
    (e: unknown) => e instanceof LbbError && e.status === 503,
  );
  assert.equal(seen.length, 2);
  await assert.rejects(
    lbb.evals.examples.routeComparison(paidRequest, unsafePaidOptions),
    /connection reset/,
  );
  assert.equal(seen.length, 3);
});

test("routeComparison preserves the server's 409 when the estimate changes", async () => {
  const { client: lbb, seen } = client([
    ROUTE_CAPABLE,
    {
      status: 409,
      body: {
        error: {
          code: "route_comparison_estimate_changed",
          message: "estimate changed",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.examples.routeComparison(paidRequest),
    (e: unknown) =>
      e instanceof LbbError &&
      e.status === 409 &&
      e.code === "route_comparison_estimate_changed",
  );
  assert.equal(seen.length, 2);
  assert.equal(seen[1]?.query.has("expected_graph_epoch"), false);
});

function measurementPage(over: Record<string, unknown> = {}) {
  return {
    object: "measurements",
    dataset: DS,
    profile_rev: 1,
    measurement: "length",
    quantity: "length",
    group_by: ["group", "label"],
    labels: ["Line"],
    unit: "m",
    scaled: true,
    commit_seq: 21,
    complete: false,
    account: {
      examples: 5,
      measured: 3,
      not_done: { todo: 1, in_progress: 0, skipped: 1 },
      saving: 0,
      invalid: 0,
      uncalibrated: 2,
      uncalibrated_examples: 1,
      left_out: [{ example: "plan-03", reason: "uncalibrated" }],
    },
    total_groups: 1,
    groups: [
      {
        key: { group: "Level 0", label: "Line" },
        value: 7,
        examples: 2,
        annotations: 3,
      },
    ],
    has_more: false,
    ...over,
  };
}

test("a measurement checks the capability once, then reads one page with its account", async () => {
  const { client: lbb, seen } = client([
    CAPABLE,
    { body: measurementPage() },
    { body: measurementPage() },
  ]);
  const page = await lbb.evals.examples.measurements(DS, {
    measurement: "length",
    limit: 50,
  });
  assert.equal(seen[0]?.path, "/version");
  assert.equal(seen[1]?.method, "GET");
  assert.equal(seen[1]?.path, "/v1/evals/measurements");
  assert.equal(seen[1]?.query.get("dataset"), DS);
  assert.equal(seen[1]?.query.get("measurement"), "length");
  assert.equal(seen[1]?.query.get("limit"), "50");
  assert.equal(seen[1]?.query.has("version"), false);
  assert.equal(seen[1]?.query.has("format"), false);
  assert.equal(page.unit, "m");
  assert.equal(page.scaled, true);
  assert.equal(page.complete, false);
  assert.equal(page.account.uncalibrated, 2);
  assert.deepEqual(page.account.left_out, [
    { example: "plan-03", reason: "uncalibrated" },
  ]);
  assert.equal(page.groups[0]?.examples, 2);
  assert.equal(page.groups[0]?.annotations, 3);
  // The capability is read once for the client.
  await lbb.evals.examples.measurements(DS);
  assert.equal(seen.filter((call) => call.path === "/version").length, 1);
});

test("a server without the capability fails with a capability error and a 404 is never read as no data", async () => {
  const none = client([{ body: { capabilities: [] } }]);
  await assert.rejects(
    none.client.evals.examples.measurements(DS),
    (error: unknown) => {
      assert.ok(error instanceof LbbCapabilityError);
      assert.equal(error.capability, "evals_measurements_v1");
      return true;
    },
  );
  assert.deepEqual(
    none.seen.map((call) => call.path),
    ["/version"],
  );
  // With the capability, a 404 is the server's answer and stays an error.
  const missing = client([
    CAPABLE,
    {
      status: 404,
      body: {
        error: { type: "not_found_error", code: "not_found", message: "no" },
      },
    },
  ]);
  await assert.rejects(
    missing.client.evals.examples.measurements(DS),
    (error: unknown) => {
      assert.ok(error instanceof LbbError);
      assert.equal(error.status, 404);
      return true;
    },
  );
});

test("a measurement keeps the server's refusals: flag off and mixed units", async () => {
  const { client: lbb } = client([
    CAPABLE,
    {
      status: 409,
      body: {
        error: {
          type: "conflict_error",
          code: "examples_not_enabled",
          message: "off",
        },
      },
    },
    {
      status: 400,
      body: {
        error: {
          type: "invalid_request_error",
          code: "measurement_units_mixed",
          message: "EUR, USD",
          param: "measurement",
        },
      },
    },
  ]);
  await assert.rejects(
    lbb.evals.examples.measurements(DS),
    (error: unknown) =>
      error instanceof LbbError && error.code === "examples_not_enabled",
  );
  await assert.rejects(
    lbb.evals.examples.measurements(DS, { measurement: "cost_total" }),
    (error: unknown) =>
      error instanceof LbbError &&
      error.code === "measurement_units_mixed" &&
      error.status === 400,
  );
});

test("measurementsAll follows the cursor at one commit and answers every group once", async () => {
  const group = (name: string) => ({
    key: { group: name },
    value: 1,
    examples: 1,
    annotations: 1,
  });
  const { client: lbb, seen } = client([
    CAPABLE,
    {
      body: measurementPage({
        groups: [group("A"), group("B")],
        total_groups: 3,
        has_more: true,
        next_cursor: "m1.abc",
      }),
    },
    { body: measurementPage({ groups: [group("C")], total_groups: 3 }) },
  ]);
  const all = await lbb.evals.examples.measurementsAll(DS, {
    measurement: "spots",
    limit: 2,
  });
  assert.deepEqual(
    all.groups.map((g) => g.key.group),
    ["A", "B", "C"],
  );
  assert.equal(all.has_more, false);
  assert.equal(all.next_cursor, undefined);
  assert.equal(all.total_groups, 3);
  assert.equal(all.account.measured, 3);
  assert.equal(seen[2]?.query.get("cursor"), "m1.abc");
  assert.equal(seen[2]?.query.get("limit"), "2");
  assert.equal(seen[1]?.query.has("cursor"), false);
});

test("measurementsCsv asks for the export and returns the text with the account", async () => {
  const csv =
    "group,label,value,unit,examples,annotations,complete\r\n'=1+1,Line,1,m,1,1,false\r\n";
  const { client: lbb, seen } = client([
    CAPABLE,
    { body: measurementPage({ groups: [], csv }) },
    { body: measurementPage({ groups: [] }) },
  ]);
  const exported = await lbb.evals.examples.measurementsCsv(DS, {
    measurement: "length",
  });
  assert.equal(exported.csv, csv);
  assert.equal(exported.complete, false);
  assert.equal(seen[1]?.query.get("format"), "measurements_csv");
  assert.equal(seen[1]?.query.has("limit"), false);
  assert.equal(seen[1]?.query.has("cursor"), false);
  // A server that answers no csv is an error, never an empty file.
  await assert.rejects(
    lbb.evals.examples.measurementsCsv(DS, { measurement: "length" }),
    TypeError,
  );
});
