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
      graph: "tender",
      fetch,
      retryDelayMs: 0,
      maxRetries: 2,
    }),
    seen,
  };
}

const DATASET = {
  id: "ds_1791967648726a1b2c3d4e5f6",
  object: "eval_dataset",
  created: "2026-10-21T10:00:00.000000Z",
  name: "sinks",
  kind: "values",
  install: { properties: { width_cm: "f64" } },
  item_count: 1,
};

const ITEM = {
  name: "S 1",
  text: "S 1 Desk, 60 cm wide.",
  values: [{ property: "width_cm", value: 60, quote: "60 cm" }],
  leave_out: [],
};

test("datasets create with an idempotency key, list, read, add items, export and delete", async () => {
  const { client: lbb, seen } = client([
    { body: { ...DATASET, items: [ITEM] } },
    {
      body: {
        object: "list",
        data: [DATASET],
        has_more: true,
        next_cursor: DATASET.id,
      },
    },
    { body: { object: "list", data: [DATASET], has_more: false } },
    { body: { ...DATASET, items: [ITEM] } },
    { body: { ...DATASET, item_count: 2, items: [ITEM, ITEM] } },
    {
      body: {
        records: [{ name: "S 1", text: ITEM.text }],
        expected: { about: [], install: DATASET.install, records: [] },
      },
    },
    { body: { id: DATASET.id, object: "eval_dataset", deleted: true } },
  ]);
  const created = await lbb.evals.datasets.create({
    name: "sinks",
    kind: "values",
    install: { properties: { width_cm: "f64" } },
    items: [ITEM],
  });
  assert.equal(created.id, DATASET.id);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/datasets");
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /^eval-datasets\.create:/,
  );
  assert.equal(seen[0]?.body?.name, "sinks");
  // `all` pages through the list.
  const all = [];
  for await (const dataset of lbb.evals.datasets.all({ limit: 1 }))
    all.push(dataset);
  assert.equal(all.length, 2);
  assert.equal(seen[1]?.path, "/v1/evals/datasets");
  assert.equal(seen[1]?.query.get("limit"), "1");
  assert.equal(seen[2]?.query.get("cursor"), DATASET.id);
  const read = await lbb.evals.datasets.get(DATASET.id);
  assert.equal(read.items?.length, 1);
  assert.equal(seen[3]?.path, "/v1/evals/datasets/get");
  assert.equal(seen[3]?.query.get("id"), DATASET.id);
  const added = await lbb.evals.datasets.addItems(DATASET.id, [ITEM]);
  assert.equal(added.item_count, 2);
  assert.equal(seen[4]?.path, "/v1/evals/datasets/items");
  assert.deepEqual(seen[4]?.body, { id: DATASET.id, items: [ITEM] });
  assert.match(
    seen[4]?.headers["idempotency-key"] ?? "",
    /^eval-datasets\.items:/,
  );
  const files = await lbb.evals.datasets.export(DATASET.id);
  assert.equal(files.records[0]?.text, ITEM.text);
  assert.equal(seen[5]?.path, "/v1/evals/datasets/export");
  const deleted = await lbb.evals.datasets.delete(DATASET.id);
  assert.deepEqual(deleted, {
    id: DATASET.id,
    object: "eval_dataset",
    deleted: true,
  });
  assert.equal(seen[6]?.method, "DELETE");
  assert.equal(seen[6]?.path, "/v1/evals/datasets");
  assert.equal(seen[6]?.query.get("id"), DATASET.id);
  assert.equal(seen[6]?.body, undefined);
  assert.match(
    seen[6]?.headers["idempotency-key"] ?? "",
    /^eval-datasets\.delete:/,
  );
});

test("a list holding a kind a newer server adds returns every dataset as it came", async () => {
  const unknown = {
    ...DATASET,
    id: "ds_1791967648726a1b2c3d4e5f7",
    kind: "examples",
  };
  const { client: lbb, seen } = client([
    {
      body: {
        object: "list",
        data: [DATASET, { ...DATASET, kind: "boxes" }, unknown],
        has_more: false,
      },
    },
  ]);
  const page = await lbb.evals.datasets.list();
  assert.equal(seen[0]?.path, "/v1/evals/datasets");
  assert.deepEqual(
    page.data.map((dataset) => dataset.kind),
    ["values", "boxes", "examples"],
  );
  assert.equal(page.data[2]?.id, unknown.id);
  assert.equal(page.data[2]?.name, "sinks");
});

test("a delete that fails with a 5xx is retried under the same key", async () => {
  const { client: lbb, seen } = client([
    { status: 503, body: { error: { code: "unavailable", message: "busy" } } },
    { body: { id: DATASET.id, object: "eval_dataset", deleted: true } },
  ]);
  const deleted = await lbb.evals.datasets.delete(DATASET.id);
  assert.equal(deleted.deleted, true);
  assert.equal(seen.length, 2);
  assert.equal(
    seen[0]?.headers["idempotency-key"],
    seen[1]?.headers["idempotency-key"],
  );
});

test("a test's answers save as its one dataset by its source", async () => {
  const { client: lbb, seen } = client([{ body: DATASET }]);
  await lbb.evals.datasets.create(
    {
      name: "sinks answers",
      kind: "values",
      source: { kind: "test", id: "wtest_1791967648726a1b2c3d4e5f6" },
    },
    { idempotencyKey: "save-1" },
  );
  assert.equal(seen[0]?.headers["idempotency-key"], "save-1");
  assert.deepEqual(seen[0]?.body, {
    name: "sinks answers",
    kind: "values",
    source: { kind: "test", id: "wtest_1791967648726a1b2c3d4e5f6" },
  });
});

const BOXES = {
  ...DATASET,
  kind: "boxes",
  storage: "graph",
  install: { properties: {}, labels: ["door"] },
  item_count: 3,
};

const IMAGE = (name: string) => ({
  name,
  file: "a".repeat(64),
  width: 100,
  height: 80,
  boxes: [{ label: "door", box: [1, 2, 11, 12], by: "key:k1" }],
  values: [],
  leave_out: [],
});

test("a boxes dataset reads by page and item by item, with its history", async () => {
  const { client: lbb, seen } = client([
    { body: { ...BOXES, items: [IMAGE("a"), IMAGE("b")], next_cursor: "1:x" } },
    { body: { ...BOXES, items: [IMAGE("c")] } },
    {
      body: {
        object: "dataset_item",
        dataset: BOXES.id,
        item: IMAGE("a"),
        commit_seq: 41,
      },
    },
    {
      body: {
        object: "dataset_item",
        dataset: BOXES.id,
        item: IMAGE("a"),
        commit_seq: 12,
      },
    },
  ]);
  const page = await lbb.evals.datasets.get(BOXES.id, {
    limit: 2,
    cursor: "0:y",
  });
  assert.equal(page.next_cursor, "1:x");
  assert.equal(seen[0].path, "/v1/evals/datasets/get");
  assert.equal(seen[0].query.get("id"), BOXES.id);
  assert.equal(seen[0].query.get("limit"), "2");
  assert.equal(seen[0].query.get("cursor"), "0:y");
  await lbb.evals.datasets.get(BOXES.id);
  // The generator follows `next_cursor` to the last page.
  const names: string[] = [];
  const { client: all, seen: pages } = client([
    { body: { ...BOXES, items: [IMAGE("a"), IMAGE("b")], next_cursor: "1:x" } },
    { body: { ...BOXES, items: [IMAGE("c")] } },
  ]);
  for await (const item of all.evals.datasets.allItems(BOXES.id, {
    limit: 2,
  }))
    names.push(item.name);
  assert.deepEqual(names, ["a", "b", "c"]);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].query.get("cursor"), null);
  assert.equal(pages[1].query.get("cursor"), "1:x");
  assert.equal(pages[1].query.get("limit"), "2");
  // One item, by name or by file, now or as an earlier save left it.
  const named = await lbb.evals.datasets.item(BOXES.id, { name: "a" });
  assert.equal(named.commit_seq, 41);
  const earlier = await lbb.evals.datasets.item(
    BOXES.id,
    { file: "a".repeat(64) },
    { asOfCommitSeq: 12 },
  );
  assert.equal(earlier.commit_seq, 12);
  const last = seen.slice(-2);
  assert.equal(last[0].path, "/v1/evals/datasets/item");
  assert.equal(last[0].query.get("name"), "a");
  assert.equal(last[0].query.get("file"), null);
  assert.equal(last[1].query.get("file"), "a".repeat(64));
  assert.equal(last[1].query.get("as_of_commit_seq"), "12");
});

test("the files of a dataset and the datasets of a file", async () => {
  const sha = "a".repeat(64);
  const entry = {
    sha256: sha,
    dataset: BOXES.id,
    name: "sinks",
    item: "a",
    status: "done",
    boxes: 1,
    ignore: 0,
  };
  const { client: lbb, seen } = client([
    { body: { files: [{ sha256: sha, name: "a.png" }], datasets: [entry] } },
    { body: { object: "list", data: [entry] } },
  ]);
  const listed = await lbb.files.list({ dataset: BOXES.id, limit: 10 });
  assert.equal(listed.datasets?.[0].item, "a");
  assert.equal(seen[0].path, "/v1/files");
  assert.equal(seen[0].query.get("dataset"), BOXES.id);
  assert.equal(seen[0].query.get("limit"), "10");
  const of = await lbb.files.datasets(sha);
  assert.equal(of.data[0].boxes, 1);
  assert.equal(seen[1].path, "/v1/files/datasets");
  assert.equal(seen[1].query.get("sha256"), sha);
});

test("the labels of a boxes dataset are set with one write, with a rename only when it has one", async () => {
  const { client: lbb, seen } = client([
    {
      body: {
        ...BOXES,
        install: { properties: {}, labels: ["portal", "window"] },
      },
    },
    { body: { ...BOXES, install: { properties: {}, labels: ["door"] } } },
    {
      status: 409,
      body: {
        error: {
          type: "conflict_error",
          code: "eval_dataset_label_in_use",
          message: 'label "door" is used by 214 boxes on 37 images',
        },
      },
    },
  ]);
  const renamed = await lbb.evals.datasets.setLabels(
    BOXES.id,
    ["portal", "window"],
    { door: "portal" },
  );
  assert.deepEqual(renamed.install?.labels, ["portal", "window"]);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.path, "/v1/evals/datasets/labels");
  assert.equal(seen[0]?.query.get("id"), BOXES.id);
  assert.deepEqual(seen[0]?.body, {
    labels: ["portal", "window"],
    rename: { door: "portal" },
  });
  assert.match(
    seen[0]?.headers["idempotency-key"] ?? "",
    /^eval-datasets\.labels:/,
  );
  await lbb.evals.datasets.setLabels(BOXES.id, ["door"], {});
  assert.deepEqual(seen[1]?.body, { labels: ["door"] });
  await assert.rejects(
    () => lbb.evals.datasets.setLabels(BOXES.id, ["window"]),
    (error: { status?: number; code?: string; message?: string }) =>
      error.status === 409 &&
      error.code === "eval_dataset_label_in_use" &&
      /214 boxes on 37 images/.test(error.message ?? ""),
  );
});
