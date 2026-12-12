import assert from "node:assert/strict";
import test from "node:test";
import { LbbClient } from "./client.js";
import type { ComputeRun } from "./compute.js";

const ARM = {
  task: "detect",
  id: "run_0123456789abcdef01234567",
  name: "rf-1",
  graph_id: "plans",
  status: "running",
  model: "detector-a",
  experiment: "exp_1",
  dataset: "ds_1",
  gpu: "gpu-24",
  region: "EU-RO-1",
  created: "2026-12-10T10:00:00.000000Z",
  max_eur: 5,
  reserved_eur: 1.43,
  progress: { done: 2, total: 8, unit: "images" },
};
const MODEL = {
  task: "train",
  id: "mdl_0123456789abcdef01234567",
  name: "d4c",
  graph_id: "drawings",
  status: "failed",
  reason: "bad_output",
  error: "no weights",
  recipe: "train-a",
  evaluations: [{ dataset: "ds_eval", experiment: "exp_eval" }],
  gpu: "gpu-24",
  region: "EU-RO-1",
  created: "2026-12-10T09:00:00.000000Z",
  max_eur: 3,
  reserved_eur: 3,
  charged_eur: 0.12,
  progress: { done: 10, total: 100, unit: "steps" },
};

function clientWith(seen: URL[]): LbbClient {
  return new LbbClient({
    baseUrl: "http://localhost:7400",
    graph: "main",
    maxRetries: 0,
    fetch: async (input) => {
      const url = new URL(input);
      seen.push(url);
      const second = url.searchParams.get("cursor") === "drawings/1/mdl_x";
      return new Response(
        JSON.stringify(
          second
            ? { object: "list", data: [MODEL], has_more: false, incomplete: [] }
            : {
                object: "list",
                data: [ARM],
                has_more: true,
                next_cursor: "drawings/1/mdl_x",
                incomplete: [{ graph_id: "stuck", reason: "timeout" }],
              },
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
}

test("runs reads a page of the environment's GPU runs with the filters", async () => {
  const seen: URL[] = [];
  const page = await clientWith(seen).compute.runs({
    task: "detect",
    status: "live",
    graphId: "plans",
    since: "2026-12-10T00:00:00Z",
    limit: 50,
  });
  assert.equal(seen[0]?.pathname, "/v1/compute/runs");
  assert.equal(seen[0]?.searchParams.get("task"), "detect");
  assert.equal(seen[0]?.searchParams.get("status"), "live");
  assert.equal(seen[0]?.searchParams.get("graph_id"), "plans");
  assert.equal(seen[0]?.searchParams.get("since"), "2026-12-10T00:00:00Z");
  assert.equal(seen[0]?.searchParams.get("limit"), "50");
  assert.equal(seen[0]?.searchParams.get("cursor"), null);
  assert.equal(page.has_more, true);
  assert.equal(page.next_cursor, "drawings/1/mdl_x");
  assert.equal(page.incomplete[0]?.reason, "timeout");
  assert.equal(page.data[0]?.progress?.unit, "images");
});

test("eachRun follows next_cursor and yields every run", async () => {
  const seen: URL[] = [];
  const rows: ComputeRun[] = [];
  for await (const run of clientWith(seen).compute.eachRun({ limit: 1 })) {
    rows.push(run);
  }
  assert.deepEqual(
    rows.map((run) => run.id),
    [ARM.id, MODEL.id],
  );
  assert.deepEqual(
    seen.map((url) => url.searchParams.get("cursor")),
    [null, "drawings/1/mdl_x"],
  );
  assert.equal(rows[1]?.error, "no weights");
  assert.equal(rows[1]?.evaluations?.[0]?.experiment, "exp_eval");
});

test("a row names the currency of its money, and a row of an older server has no such field", async () => {
  const usd = {
    ...ARM,
    charged_eur: 0.12,
    max_cost: { amount: 5, currency: "usd" },
    reserved: { amount: 1.43, currency: "usd" },
    charged: { amount: 0.12, currency: "usd" },
  };
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    graph: "main",
    maxRetries: 0,
    fetch: async () =>
      new Response(
        JSON.stringify({
          object: "list",
          data: [usd, ARM],
          has_more: false,
          incomplete: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  const page = await client.compute.runs();
  const [row, bare] = page.data;
  // `max_eur` keeps its number; on a USD account it is a dollar amount, and `max_cost` says so.
  assert.equal(row?.max_eur, 5);
  assert.deepEqual(row?.max_cost, { amount: 5, currency: "usd" });
  assert.equal(row?.reserved?.currency, "usd");
  assert.equal(row?.charged?.amount, 0.12);
  assert.equal(bare?.max_cost, undefined);
});
