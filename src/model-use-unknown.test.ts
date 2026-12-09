import { test } from "node:test";
import assert from "node:assert/strict";
import { LbbClient, type FetchLike } from "./client.js";

// A server newer than this SDK can add a use of a model. A response row then
// names a `use` the types do not list, and the SDK hands the row back as it
// came: one unknown use never fails a whole page.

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

function row(use: string) {
  return {
    id: `mch_${use}`,
    object: "model_choice",
    created: null,
    use,
    scope: "environment",
    source: "default",
    default: { provider: "mock", model: "m" },
    choosable: use !== "embed",
    options: [],
  };
}

test("a list of model choices that holds a use a newer server adds comes back as sent", async () => {
  const page = {
    object: "list",
    data: [row("extract"), row("annotate"), row("embed")],
    has_more: false,
  };
  const lbb = client([page, page]);

  const listed = await lbb.models.choices.list();
  assert.deepEqual(
    listed.data.map((choice) => choice.use),
    ["extract", "annotate", "embed"],
  );
  assert.equal(listed.data[1].id, "mch_annotate");

  const all: string[] = [];
  for await (const choice of lbb.models.choices.all()) all.push(choice.use);
  assert.deepEqual(all, ["extract", "annotate", "embed"]);
});

test("an experiment that changes a use a newer server adds comes back as sent", async () => {
  const experiment = {
    id: "exp_1791967648726a1b2c3d4e5f6",
    object: "eval_experiment",
    change: { kind: "model", use: "annotate" },
  };
  const lbb = client([experiment]);
  const read = await lbb.evals.experiments.get(experiment.id);
  assert.equal(read.change.kind, "model");
  assert.equal(read.change.use, "annotate");
});
