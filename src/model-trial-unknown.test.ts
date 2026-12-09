import { test } from "node:test";
import assert from "node:assert/strict";
import { LbbClient, type FetchLike } from "./client.js";

// A server newer than this SDK can write a model with a field the types do
// not list, or a task they do not list. A response row then holds it, and the
// SDK hands the row back as it came: one newer model never fails a page.

function client(answers: unknown[]) {
  const fetch: FetchLike = async () => {
    const body = answers.shift() ?? {};
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-type" ? "application/json" : null,
      },
      text: async () => JSON.stringify(body),
    };
  };
  return new LbbClient({
    baseUrl: "http://h",
    graph: "crm",
    fetch,
    retryDelayMs: 0,
  });
}

const NEWER = {
  provider: "anthropic",
  model: "claude-haiku-5-5",
  effort: "low",
  region: "eu",
  thinking: { budget: 2048 },
};

const REPORT = {
  calls: 24,
  current: {
    right: 0.8,
    score: 0.8,
    cost_micro_usd_per_call: 700,
    ms_p50: 4000,
    failed: 0,
  },
  candidate: {
    right: 0.9,
    score: 0.9,
    cost_micro_usd_per_call: 700,
    ms_p50: 4000,
    failed: 0,
  },
  delta: 0.1,
  ci_low: 0,
  ci_high: 0.2,
  outcome: "same",
  qualifies: true,
  cost_ratio: 0.5,
};

function trial(job: string) {
  return {
    id: "00000001791454313946-18f056c7",
    job,
    candidate: NEWER,
    current: NEWER,
    status: "running",
    created_at_ms: 1,
    by: "token",
    target: 40,
    until_ms: 2,
    budget_micro_usd: 3_000_000,
    candidate_cost_micro_usd: 20_000,
    judge_cost_micro_usd: 300_000,
    report: REPORT,
  };
}

test("a trial, a switch and the options keep the model field a newer server adds", async () => {
  const switched = {
    job: "ask",
    model: NEWER,
    previous: NEWER,
    trial: "00000001791454313946-18f056c7",
    report: REPORT,
    by: "token",
    at_ms: 3,
  };
  const lbb = client([
    { trials: [trial("ask")] },
    trial("ask"),
    { switches: [switched] },
    {
      jobs: [
        {
          job: "ask",
          checked: 24,
          candidates: [],
          current: NEWER,
          default: NEWER,
          switched,
        },
      ],
      available: true,
      budget_micro_usd: 3_000_000,
      target_default: 40,
      target_max: 100,
    },
  ]);

  const listed = await lbb.models.trials.list();
  assert.deepEqual(listed.trials[0].candidate, NEWER);
  const got = await lbb.models.trials.get("00000001791454313946-18f056c7");
  assert.deepEqual(got.current, NEWER);
  const switches = await lbb.models.switches.list();
  assert.deepEqual(switches.switches[0].model, NEWER);
  assert.deepEqual(switches.switches[0].previous, NEWER);
  const options = await lbb.models.trials.options();
  assert.deepEqual(options.jobs[0].current, NEWER);
  assert.deepEqual(options.jobs[0].switched?.model, NEWER);
});

test("a trial of a task a newer server adds comes back as sent", async () => {
  const lbb = client([{ trials: [trial("ask"), trial("annotate")] }]);
  const listed = await lbb.models.trials.list();
  assert.deepEqual(
    listed.trials.map((row) => row.job),
    ["ask", "annotate"],
  );
});

test("a workflow test keeps the model field a newer server adds", async () => {
  const lbb = client([
    {
      id: "wtest_1791967648726a1b2c3d4e5f6",
      object: "workflow_test",
      status: "done",
      models: {
        extract: NEWER,
        decide: { provider: "typesafe", model: "jev-latest" },
      },
    },
  ]);
  const read = await lbb.workflows.tests.get("wtest_1791967648726a1b2c3d4e5f6");
  assert.deepEqual(read.models?.extract, NEWER);
  assert.deepEqual(read.models?.decide, {
    provider: "typesafe",
    model: "jev-latest",
  });
});
