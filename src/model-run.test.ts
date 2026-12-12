import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LbbClient, type FetchLike } from "./client.js";
import { LbbError } from "./transport.js";
import { syncModelJournal } from "./index.js";
import { MODEL_JOURNAL_DEFAULT_DIR } from "./model-run.js";

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

type Forced = { status: number; code?: string } | undefined;

/**
 * A fake server for external models: a model is its name, a metric point is
 * its step, name and context, a param keeps its first value, and a reported
 * result is its test, scorer, label and settings, with its last value.
 */
function server() {
  const calls: Call[] = [];
  const ids = new Map<string, string>();
  const points = new Set<string>();
  const params = new Map<string, string>();
  const stated = new Map<string, number>();
  const control: {
    down: boolean;
    force: (call: Call) => Forced;
  } = { down: false, force: () => undefined };
  const reply = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    text: async () => JSON.stringify(body),
  });
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {},
      headers: init?.headers ?? {},
    };
    calls.push(call);
    if (control.down) throw new TypeError("fetch failed");
    const forced = control.force(call);
    if (forced) {
      return reply(forced.status, {
        error: { type: "x", code: forced.code ?? "boom", message: "no" },
      });
    }
    const id = call.query.get("id") ?? "";
    switch (call.path) {
      case "/v1/evals/models/external": {
        const name = String(call.body.name);
        if (!ids.has(name)) {
          ids.set(name, `mdl_${(ids.size + 1).toString(16).padStart(24, "0")}`);
        }
        return reply(200, { id: ids.get(name), name, source: "external" });
      }
      case "/v1/evals/models/external/update": {
        for (const [key, value] of Object.entries(
          (call.body.params ?? {}) as Record<string, string>,
        )) {
          if (params.has(key) && params.get(key) !== value) {
            return reply(409, {
              error: { type: "x", code: "param_conflict", message: key },
            });
          }
          params.set(key, value);
        }
        return reply(200, { id, source: "external" });
      }
      case "/v1/evals/models/metrics": {
        let accepted = 0;
        let duplicates = 0;
        for (const point of call.body.points as {
          step: number;
          name: string;
          context?: unknown;
        }[]) {
          const key = JSON.stringify([point.step, point.name, point.context]);
          if (points.has(key)) duplicates += 1;
          else accepted += 1;
          points.add(key);
        }
        return reply(200, {
          object: "eval_model_metrics",
          model: id,
          accepted,
          duplicates,
          points: points.size,
          names: 1,
        });
      }
      case "/v1/evals/models/results": {
        let accepted = 0;
        let updated = 0;
        let unchanged = 0;
        for (const result of call.body.results as {
          test: unknown;
          scorer: unknown;
          label: string;
          value: number;
          test_settings?: unknown;
        }[]) {
          const key = JSON.stringify([
            id,
            result.test,
            result.scorer,
            result.label,
            result.test_settings,
          ]);
          if (!stated.has(key)) accepted += 1;
          else if (stated.get(key) === result.value) unchanged += 1;
          else updated += 1;
          stated.set(key, result.value);
        }
        return reply(200, {
          object: "eval_model_results",
          model: id,
          accepted,
          updated,
          unchanged,
          total: stated.size,
        });
      }
      default:
        return reply(200, { id, source: "external", status: call.body.status });
    }
  };
  return {
    calls,
    points,
    stated,
    control,
    client: new LbbClient({
      baseUrl: "http://h",
      graph: "g1",
      fetch,
      retryDelayMs: 0,
      maxRetries: 2,
    }),
  };
}

async function folder<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "lbb-run-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function lines(path: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(path, "utf8");
  assert.equal(text.endsWith("\n"), true);
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const SHA = "ab".repeat(32);
const ID1 = "mdl_000000000000000000000001";
const route = (call: Call) => `${call.path.replace("/v1/evals/models", "")}`;

test("a run journals the start under the safe name, with the header first", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const run = await client.evals.startRun(
      { name: "ab/c d:e@1.2_f-g", params: { lr: "1" } },
      { journalDir: join(dir, "nested") },
    );

    assert.equal(
      run.journalPath,
      join(dir, "nested", "ab_c_d_e@1.2_f-g.jsonl"),
    );
    assert.equal(run.id, ID1);
    assert.equal(run.offline, false);
    const [header, start, ...rest] = await lines(run.journalPath);
    assert.deepEqual(Object.keys(header ?? {}), ["format", "name", "created"]);
    assert.equal(header?.format, "lbb-model-journal/1");
    assert.equal(header?.name, "ab/c d:e@1.2_f-g");
    assert.match(
      String(header?.created),
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/,
    );
    assert.equal(rest.length, 0);
    assert.deepEqual(Object.keys(start ?? {}).sort(), [
      "at",
      "body",
      "call",
      "seq",
    ]);
    assert.equal(start?.seq, 1);
    assert.equal(start?.call, "start");
    assert.equal(typeof start?.at, "number");
    assert.deepEqual(start?.body, {
      name: "ab/c d:e@1.2_f-g",
      params: { lr: "1" },
    });
    // The journal body is the request body.
    assert.deepEqual(calls[0]?.body, start?.body);
    // The call was sent, so the cursor holds it.
    assert.equal(
      await readFile(join(dir, "nested", "ab_c_d_e@1.2_f-g.cursor"), "utf8"),
      "1\n",
    );
  });
});

test("the journal goes to .lbb/models of the working directory by default", async () => {
  assert.equal(MODEL_JOURNAL_DEFAULT_DIR, ".lbb/models");
  await folder(async (dir) => {
    const here = process.cwd();
    process.chdir(dir);
    try {
      const { client } = server();
      const run = await client.evals.startRun({ name: "m1" });
      assert.equal(run.journalPath, join(".lbb", "models", "m1.jsonl"));
      assert.equal((await lines(run.journalPath)).length, 2);
    } finally {
      process.chdir(here);
    }
  });
});

test("points wait in memory and go in batches of at most 1,000", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await run.log({ "train/loss": 0.5, "train/acc": 0.1 }, { step: 0 });
    assert.equal(run.bufferedPoints, 2);
    assert.equal(calls.length, 1);

    const many: Record<string, number> = {};
    for (let index = 0; index < 1_000; index += 1) many[`m${index}`] = index;
    await run.log(many, { step: 1, context: { split: "val" } });
    // 1,002 points are in: one batch of 1,000 went, 2 wait.
    assert.equal(run.bufferedPoints, 2);
    assert.deepEqual(calls.map(route), ["/external", "/metrics"]);
    const first = calls[1]?.body.points as Record<string, unknown>[];
    assert.equal(first.length, 1_000);
    assert.equal(first[0]?.name, "train/loss");
    assert.equal(first[0]?.step, 0);
    assert.equal(typeof first[0]?.at, "number");
    assert.equal("context" in (first[0] ?? {}), false);
    assert.deepEqual(first[2]?.context, { split: "val" });
    assert.equal(calls[1]?.query.get("id"), ID1);

    await run.flush();
    assert.equal(run.bufferedPoints, 0);
    assert.equal((calls[2]?.body.points as unknown[]).length, 2);
    await run.flush();
    assert.equal(calls.length, 3);

    // The journal holds one line per batch, as it was sent.
    const journal = await lines(run.journalPath);
    assert.deepEqual(
      journal.slice(1).map((line) => [line.seq, line.call]),
      [
        [1, "start"],
        [2, "metrics"],
        [3, "metrics"],
      ],
    );
    assert.deepEqual(journal[2]?.body, calls[1]?.body);
    assert.deepEqual(journal[3]?.body, calls[2]?.body);
  });
});

test("2,500 points go in three calls, in the order they were logged", async () => {
  await folder(async (dir) => {
    const { client, calls, points } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    for (let step = 0; step < 2_500; step += 1) {
      await run.log({ loss: step }, { step });
    }
    await run.finish("done");
    const sizes = calls
      .filter((call) => call.path.endsWith("/metrics"))
      .map((call) => (call.body.points as unknown[]).length);
    assert.deepEqual(sizes, [1_000, 1_000, 500]);
    assert.equal(points.size, 2_500);
  });
});

test("finish sends the points that wait, then the status, and closes the run", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await run.log({ loss: 1 }, { step: 3 });
    await run.finish("done", {
      figures: { steps_done: 3 },
      cost: { amount: 2, currency: "eur" },
      outputs: [{ kind: "weights", sha256: SHA }],
    });

    assert.deepEqual(calls.map(route), [
      "/external",
      "/metrics",
      "/external/finish",
    ]);
    assert.deepEqual(calls[2]?.body, {
      status: "done",
      figures: { steps_done: 3 },
      cost: { amount: 2, currency: "eur" },
      outputs: [{ kind: "weights", sha256: SHA }],
    });
    assert.equal(calls[2]?.query.get("id"), ID1);
    await assert.rejects(run.log({ loss: 2 }, { step: 4 }), /has finished/);
    await assert.rejects(run.logParams({ a: 1 }), /has finished/);
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "3\n");
  });
});

test("params, tags, outputs and notes become update and note calls", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await run.logParams(
      { lr: 0.001, bf16: true, mode: "a" },
      { nonSemantic: ["mode"] },
    );
    await run.logParams({});
    await run.logTags(["t1", "t2"]);
    await run.logTags([]);
    await run.logOutput({ kind: "adapter", sha256: SHA, uri: "s3://b/a" });
    await run.update({ step: 12, figures: { steps_done: 12 } });
    await run.update({});
    await run.note({ hypothesis: "h", decision: "park" });
    await run.heartbeat();

    assert.deepEqual(
      calls.map((call) => [route(call), call.body]),
      [
        ["/external", { name: "m1" }],
        [
          "/external/update",
          {
            params: { lr: "0.001", bf16: "true", mode: "a" },
            non_semantic: ["mode"],
          },
        ],
        ["/external/update", { tags: ["t1", "t2"] }],
        [
          "/external/update",
          { outputs: [{ kind: "adapter", sha256: SHA, uri: "s3://b/a" }] },
        ],
        ["/external/update", { step: 12, figures: { steps_done: 12 } }],
        ["/note", { hypothesis: "h", decision: "park" }],
        ["/external/update", {}],
      ],
    );
    // A heartbeat is not a journal line.
    const journal = await lines(run.journalPath);
    assert.deepEqual(
      journal.slice(1).map((line) => line.call),
      ["start", "update", "update", "update", "update", "note"],
    );
    assert.equal(run.model?.id, ID1);
    await assert.rejects(
      run.logOutput({ kind: "weights", sha256: "abc123" }),
      TypeError,
    );
  });
});

test("a point that is not valid is refused before it is buffered", async () => {
  await folder(async (dir) => {
    const { client } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    for (const [values, options] of [
      [{ "Bad Name": 1 }, { step: 0 }],
      [{ loss: Number.NaN }, { step: 0 }],
      [{ loss: Infinity }, { step: 0 }],
      [{ loss: 1 }, { step: -1 }],
      [{ loss: 1 }, { step: 1.5 }],
      [
        { loss: 1 },
        {
          step: 0,
          context: {
            a: "1",
            b: "2",
            c: "3",
            d: "4",
            e: "5",
            f: "6",
            g: "7",
            h: "8",
            i: "9",
          },
        },
      ],
    ] as const) {
      await assert.rejects(run.log(values, options), TypeError);
    }
    assert.equal(run.bufferedPoints, 0);
  });
});

test("a run that cannot reach LBB journals everything and syncModelJournal sends it in order", async () => {
  await folder(async (dir) => {
    const { client, calls, control, points } = server();
    control.down = true;
    const run = await client.evals.startRun(
      { name: "m1", params: { lr: "1" } },
      { journalDir: dir },
    );
    // The start got no answer: no throw, the run is offline, and it has no id.
    assert.equal(run.offline, true);
    assert.equal(run.id, undefined);
    const tried = calls.length;
    assert.equal(tried, 3);

    await run.logParams({ seed: 7 });
    await run.log({ loss: 0.5 }, { step: 1 });
    await run.log({ loss: 0.4 }, { step: 2 });
    await run.note({ decision: "keep" });
    await run.heartbeat();
    await run.finish("done", { figures: { steps_done: 2 } });
    // Offline, a call only goes to the journal.
    assert.equal(calls.length, tried);

    const journal = await lines(run.journalPath);
    assert.deepEqual(
      journal.slice(1).map((line) => [line.seq, line.call]),
      [
        [1, "start"],
        [2, "update"],
        [3, "note"],
        [4, "metrics"],
        [5, "finish"],
      ],
    );
    assert.equal(
      ((journal[4]?.body as Record<string, unknown>).points as unknown[])
        .length,
      2,
    );

    control.down = false;
    const result = await syncModelJournal(client, run.journalPath);
    assert.deepEqual(result, { sent: 5, skipped: 0, failed: [] });
    assert.deepEqual(
      calls.slice(tried).map((call) => [route(call), call.query.get("id")]),
      [
        ["/external", null],
        ["/external/update", ID1],
        ["/note", ID1],
        ["/metrics", ID1],
        ["/external/finish", ID1],
      ],
    );
    assert.deepEqual(calls[tried + 3]?.body, journal[4]?.body);
    assert.equal(points.size, 2);
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "5\n");

    // A second sync has nothing to send, and asks nothing.
    const sent = calls.length;
    assert.deepEqual(await syncModelJournal(client, run.journalPath), {
      sent: 0,
      skipped: 5,
      failed: [],
    });
    assert.equal(calls.length, sent);
  });
});

test("a 5xx or a 429 sends the run offline, and sync brings it back", async () => {
  for (const status of [503, 429]) {
    await folder(async (dir) => {
      const { client, calls, control } = server();
      const run = await client.evals.startRun(
        { name: "m1" },
        { journalDir: dir },
      );
      control.force = (call) =>
        call.path.endsWith("/update") ? { status } : undefined;
      // The client retries (3 tries), then the run goes offline: no throw.
      await run.logTags(["a"]);
      assert.equal(run.offline, true);
      assert.equal(calls.length, 4);
      await run.logTags(["b"]);
      await run.log({ loss: 1 }, { step: 1 });
      await run.flush();
      assert.equal(calls.length, 4);

      control.force = () => undefined;
      const result = await run.sync();
      assert.equal(result.failed.length, 0);
      assert.equal(result.sent, 3);
      assert.equal(result.skipped, 1);
      assert.equal(run.offline, false);
      // Online again: a call goes out at once, and the cursor follows it.
      await run.logTags(["c"]);
      assert.equal(calls.at(-1)?.path, "/v1/evals/models/external/update");
      assert.deepEqual(calls.at(-1)?.body, { tags: ["c"] });
      assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "5\n");
    });
  }
});

test("a 409 param_conflict is thrown, stays in the journal, and stops the sync", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await run.logParams({ lr: "1" });
    await assert.rejects(
      run.logParams({ lr: "2" }),
      (error: unknown) =>
        error instanceof LbbError &&
        error.status === 409 &&
        error.code === "param_conflict",
    );
    // The run is not offline: the next calls still go out.
    assert.equal(run.offline, false);
    await run.log({ loss: 1 }, { step: 1 });
    await run.flush();
    assert.equal(calls.at(-1)?.path, "/v1/evals/models/metrics");
    await run.finish("done");

    const journal = await lines(run.journalPath);
    assert.deepEqual(
      journal.slice(1).map((line) => [line.seq, line.call]),
      [
        [1, "start"],
        [2, "update"],
        [3, "update"],
        [4, "metrics"],
        [5, "finish"],
      ],
    );
    // The cursor does not pass the line that failed.
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "2\n");

    const before = calls.length;
    const result = await syncModelJournal(client, run.journalPath);
    assert.equal(result.sent, 0);
    assert.equal(result.skipped, 2);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0]?.seq, 3);
    assert.equal((result.failed[0]?.error as LbbError).code, "param_conflict");
    // It stopped there: the start, to learn the id, and the line that failed.
    assert.deepEqual(calls.slice(before).map(route), [
      "/external",
      "/external/update",
    ]);
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "2\n");
  });
});

test("a sync from the middle learns the id again from the start", async () => {
  await folder(async (dir) => {
    const { client, calls, control } = server();
    control.down = true;
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await run.logTags(["a"]);
    await run.logTags(["b"]);
    await run.logTags(["c"]);
    control.down = false;
    // Another process sent lines 1 and 2.
    await writeFile(join(dir, "m1.cursor"), "2\n");
    const before = calls.length;
    const result = await syncModelJournal(client, run.journalPath);

    assert.deepEqual(result, { sent: 2, skipped: 2, failed: [] });
    assert.deepEqual(
      calls.slice(before).map((call) => [route(call), call.query.get("id")]),
      [
        ["/external", null],
        ["/external/update", ID1],
        ["/external/update", ID1],
      ],
    );
    assert.deepEqual(calls.at(-1)?.body, { tags: ["c"] });
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "4\n");
  });
});

test("a journal that another SDK wrote can be synced", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const path = join(dir, "m-9.jsonl");
    const rows = [
      {
        format: "lbb-model-journal/1",
        name: "m-9",
        created: "2026-12-12T09:00:00Z",
      },
      { seq: 1, at: 1_000, call: "start", body: { name: "m-9", tags: ["x"] } },
      {
        seq: 2,
        at: 1_001,
        call: "metrics",
        body: { points: [{ step: 0, name: "loss", value: 1.5, at: 1_001 }] },
      },
      { seq: 3, at: 1_002, call: "finish", body: { status: "stopped" } },
    ];
    await writeFile(
      path,
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );

    const result = await syncModelJournal(client, path);
    assert.deepEqual(result, { sent: 3, skipped: 0, failed: [] });
    assert.deepEqual(
      calls.map((call) => call.body),
      [
        { name: "m-9", tags: ["x"] },
        { points: [{ step: 0, name: "loss", value: 1.5, at: 1_001 }] },
        { status: "stopped" },
      ],
    );
    assert.equal(await readFile(join(dir, "m-9.cursor"), "utf8"), "3\n");
  });
});

test("a replay sends no point twice to the model", async () => {
  await folder(async (dir) => {
    const { client, points } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await run.log({ loss: 1 }, { step: 1 });
    await run.flush();
    await run.logParams({ lr: "1" });
    // The cursor is lost: the replay sends everything again, safely.
    await rm(join(dir, "m1.cursor"));
    const result = await syncModelJournal(client, run.journalPath);
    assert.deepEqual(result, { sent: 3, skipped: 0, failed: [] });
    assert.equal(points.size, 1);
  });
});

test("a run that starts again on its journal goes on, and a torn last line is dropped", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const first = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await first.logTags(["a"]);
    // A crash cut the next write short.
    await appendFile(first.journalPath, '{"seq":3,"at":1,"call":"upd');

    const again = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    assert.equal(again.id, ID1);
    await again.logTags(["b"]);
    const journal = await lines(again.journalPath);
    assert.deepEqual(
      journal.slice(1).map((line) => [line.seq, line.call]),
      [
        [1, "start"],
        [2, "update"],
        [3, "start"],
        [4, "update"],
      ],
    );
    assert.equal(calls.length, 4);
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "4\n");
  });
});

test("a run that finds lines LBB has not got leaves them for sync", async () => {
  await folder(async (dir) => {
    const { client, calls, control } = server();
    control.down = true;
    const first = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await first.logTags(["a"]);
    control.down = false;

    const again = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    assert.equal(again.offline, false);
    const before = calls.length;
    await again.logTags(["b"]);
    assert.equal(calls.length, before + 1);
    // Lines 1 and 2 are still unsent, so the cursor stays at 0.
    assert.equal(
      await readFile(join(dir, "m1.cursor"), "utf8").catch(() => "none"),
      "none",
    );
    const result = await again.sync();
    assert.equal(result.sent, 4);
    assert.deepEqual(result.failed, []);
  });
});

test("another model's journal under the same file name is refused", async () => {
  await folder(async (dir) => {
    const { client } = server();
    await client.evals.startRun({ name: "a:b" }, { journalDir: dir });
    await assert.rejects(
      client.evals.startRun({ name: "a/b" }, { journalDir: dir }),
      /journal of the model "a:b"/,
    );
    await assert.rejects(client.evals.startRun({ name: "" }), TypeError);
  });
});

test("a journal or a cursor that is not valid is an error, not a guess", async () => {
  await folder(async (dir) => {
    const { client } = server();
    const path = join(dir, "m1.jsonl");
    await writeFile(path, '{"format":"other/1","name":"m1","created":"x"}\n');
    await assert.rejects(
      syncModelJournal(client, path),
      /not a lbb-model-journal\/1/,
    );

    const header =
      '{"format":"lbb-model-journal/1","name":"m1","created":"x"}\n';
    await writeFile(
      path,
      `${header}not json\n{"seq":1,"at":1,"call":"note","body":{}}\n`,
    );
    await assert.rejects(syncModelJournal(client, path), /line 2 is not JSON/);

    await writeFile(
      path,
      `${header}{"seq":1,"at":1,"call":"note","body":{}}\n`,
    );
    await writeFile(join(dir, "m1.cursor"), "soon\n");
    await assert.rejects(
      syncModelJournal(client, path),
      /does not hold a sequence number/,
    );
    await writeFile(join(dir, "m1.cursor"), "4\n");
    await assert.rejects(syncModelJournal(client, path), /ends at line 1/);
  });
});

test("a sync of a line before any start fails and sends nothing", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const path = join(dir, "m1.jsonl");
    await writeFile(
      path,
      '{"format":"lbb-model-journal/1","name":"m1","created":"x"}\n' +
        '{"seq":1,"at":1,"call":"note","body":{"decision":"keep"}}\n',
    );
    const result = await syncModelJournal(client, path);
    assert.equal(result.sent, 0);
    assert.equal(result.failed[0]?.seq, 1);
    assert.equal(calls.length, 0);
  });
});

// ---- reported results ---------------------------------------------------------------------------

function reported(label: string, value: number, extra: object = {}) {
  return {
    test: { name: "clean-set", reference: "v1" },
    scorer: { name: "metrics", version: "a1" },
    label,
    value,
    ...extra,
  };
}

test("reportResults journals the call before it sends it", async () => {
  await folder(async (dir) => {
    const { client, calls, control } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    let journalWhenSent = "";
    control.force = (call) => {
      if (call.path.endsWith("/results")) {
        journalWhenSent = readFileSync(run.journalPath, "utf8");
      }
      return undefined;
    };
    const results = [
      reported("all", 0.5, { ci: [0.4, 0.6], n_unit: "image" }),
      reported("dims", 0.7, {
        test_settings: { zoom: "2" },
        vs: { model: "detector-a", delta: 0.1 },
      }),
    ];
    await run.reportResults(results);

    // The results line was on the disk when the request came in.
    const written = journalWhenSent
      .trimEnd()
      .split("\n")
      .map((row) => JSON.parse(row) as Record<string, unknown>);
    assert.deepEqual(
      written.slice(1).map((line) => [line.seq, line.call]),
      [
        [1, "start"],
        [2, "results"],
      ],
    );
    assert.deepEqual(written[2]?.body, { results });

    assert.deepEqual(calls.map(route), ["/external", "/results"]);
    assert.equal(calls[1]?.method, "POST");
    assert.equal(calls[1]?.query.get("id"), ID1);
    assert.deepEqual(calls[1]?.body, { results });
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "2\n");
    // The journal format did not change.
    assert.equal(
      (await lines(run.journalPath))[0]?.format,
      "lbb-model-journal/1",
    );
  });
});

test("reportResults offline only journals, and sync delivers it in order", async () => {
  await folder(async (dir) => {
    const { client, calls, control, stated: stored } = server();
    control.down = true;
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    assert.equal(run.offline, true);
    const tried = calls.length;
    await run.logTags(["a"]);
    await run.reportResults([reported("all", 0.5)]);
    await run.reportResults([reported("all", 0.6), reported("dims", 0.7)]);
    assert.equal(calls.length, tried);
    assert.deepEqual(
      (await lines(run.journalPath)).slice(1).map((line) => line.call),
      ["start", "update", "results", "results"],
    );

    control.down = false;
    const result = await run.sync();
    assert.deepEqual(result, { sent: 4, skipped: 0, failed: [] });
    assert.equal(run.offline, false);
    assert.deepEqual(
      calls.slice(tried).map((call) => [route(call), call.query.get("id")]),
      [
        ["/external", null],
        ["/external/update", ID1],
        ["/results", ID1],
        ["/results", ID1],
      ],
    );
    // The second call replaced the number of "all" and added "dims".
    assert.deepEqual([...stored.values()], [0.6, 0.7]);
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "4\n");
  });
});

test("a 5xx on reportResults sends the run offline and the call stays for sync", async () => {
  await folder(async (dir) => {
    const { client, calls, control, stated: stored } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    control.force = (call) =>
      call.path.endsWith("/results") ? { status: 503 } : undefined;
    await run.reportResults([reported("all", 0.5)]);
    assert.equal(run.offline, true);
    // The client tried the call 3 times.
    assert.equal(
      calls.filter((call) => call.path.endsWith("/results")).length,
      3,
    );

    control.force = () => undefined;
    assert.deepEqual(await run.sync(), { sent: 1, skipped: 1, failed: [] });
    assert.equal(stored.size, 1);
  });
});

test("a replay of a results line is safe", async () => {
  await folder(async (dir) => {
    const { client, calls, stated: stored } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await run.reportResults([reported("all", 0.5), reported("dims", 0.7)]);
    // The cursor is lost: the replay sends everything again.
    await rm(join(dir, "m1.cursor"));
    const before = calls.length;
    assert.deepEqual(await syncModelJournal(client, run.journalPath), {
      sent: 2,
      skipped: 0,
      failed: [],
    });
    assert.deepEqual(calls.slice(before).map(route), ["/external", "/results"]);
    assert.equal(stored.size, 2);
    assert.deepEqual([...stored.values()], [0.5, 0.7]);
  });
});

test("a 4xx on reportResults is thrown, and the line stays in the journal", async () => {
  await folder(async (dir) => {
    const { client, calls, control } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    control.force = (call) =>
      call.path.endsWith("/results")
        ? { status: 400, code: "invalid_request" }
        : undefined;
    await assert.rejects(
      run.reportResults([reported("all", 0.5)]),
      (error: unknown) =>
        error instanceof LbbError &&
        error.status === 400 &&
        error.code === "invalid_request",
    );
    // A refusal is not retried, and it does not send the run offline.
    assert.equal(
      calls.filter((call) => call.path.endsWith("/results")).length,
      1,
    );
    assert.equal(run.offline, false);

    control.force = () => undefined;
    await run.logTags(["a"]);
    assert.deepEqual(
      (await lines(run.journalPath))
        .slice(1)
        .map((line) => [line.seq, line.call]),
      [
        [1, "start"],
        [2, "results"],
        [3, "update"],
      ],
    );
    // The cursor does not pass the line that failed.
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "1\n");

    // A sync sends the line again and reaches the end.
    assert.deepEqual(await run.sync(), { sent: 2, skipped: 1, failed: [] });
  });
});

test("a sync reports the 4xx of a results line and stops there", async () => {
  await folder(async (dir) => {
    const { client, control } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    control.force = (call) =>
      call.path.endsWith("/results")
        ? { status: 409, code: "model_source_conflict" }
        : undefined;
    await assert.rejects(run.reportResults([reported("all", 0.5)]), LbbError);
    await run.logTags(["a"]);
    const result = await syncModelJournal(client, run.journalPath);
    assert.equal(result.sent, 0);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0]?.seq, 2);
    assert.equal(
      (result.failed[0]?.error as LbbError).code,
      "model_source_conflict",
    );
  });
});

test("reportResults splits more than 200 results into calls of 200, in order", async () => {
  await folder(async (dir) => {
    const { client, calls, stated: stored } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    const results = Array.from({ length: 450 }, (_, index) =>
      reported(`label-${index}`, index),
    );
    await run.reportResults(results);

    const sent = calls.filter((call) => call.path.endsWith("/results"));
    assert.deepEqual(
      sent.map((call) => (call.body.results as unknown[]).length),
      [200, 200, 50],
    );
    assert.deepEqual(
      sent.flatMap((call) =>
        (call.body.results as { label: string }[]).map((r) => r.label),
      ),
      results.map((result) => result.label),
    );
    assert.equal(stored.size, 450);
    // One journal line for each call, as it was sent.
    const journal = await lines(run.journalPath);
    assert.deepEqual(
      journal.slice(1).map((line) => [line.seq, line.call]),
      [
        [1, "start"],
        [2, "results"],
        [3, "results"],
        [4, "results"],
      ],
    );
    assert.deepEqual(journal[2]?.body, sent[0]?.body);
    assert.deepEqual(journal[4]?.body, sent[2]?.body);
    assert.equal(await readFile(join(dir, "m1.cursor"), "utf8"), "4\n");

    // Exactly 200 is one call.
    await run.reportResults(results.slice(0, 200));
    assert.equal(
      calls.filter((call) => call.path.endsWith("/results")).length,
      4,
    );
  });
});

test("reportResults checks the list before it journals anything", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const run = await client.evals.startRun(
      { name: "m1" },
      { journalDir: dir },
    );
    await assert.rejects(run.reportResults([]), TypeError);
    for (const bad of [
      reported("all", Number.NaN),
      reported("all", Infinity),
      reported("all", 0.5, { ci: [0.1, Number.NaN] }),
      reported("all", 0.5, { vs: { model: "detector-a", delta: Infinity } }),
    ]) {
      await assert.rejects(
        run.reportResults([reported("ok", 1), bad]),
        TypeError,
      );
    }
    assert.equal((await lines(run.journalPath)).length, 2);
    assert.equal(calls.length, 1);

    await run.finish("done");
    await assert.rejects(
      run.reportResults([reported("all", 1)]),
      /has finished/,
    );
  });
});

test("a journal that another SDK wrote with a results line can be synced", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const path = join(dir, "m-9.jsonl");
    const result = reported("all", 0.25, { notes: "n" });
    const rows = [
      {
        format: "lbb-model-journal/1",
        name: "m-9",
        created: "2026-12-12T09:00:00Z",
      },
      { seq: 1, at: 1_000, call: "start", body: { name: "m-9" } },
      { seq: 2, at: 1_001, call: "results", body: { results: [result] } },
    ];
    await writeFile(
      path,
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );

    assert.deepEqual(await syncModelJournal(client, path), {
      sent: 2,
      skipped: 0,
      failed: [],
    });
    assert.deepEqual(calls.map(route), ["/external", "/results"]);
    assert.equal(calls[1]?.query.get("id"), ID1);
    assert.deepEqual(calls[1]?.body, { results: [result] });
  });
});

test("a model start takes a described dataset in place of a dataset of the graph", async () => {
  await folder(async (dir) => {
    const { client, calls } = server();
    const body = {
      name: "m1",
      datasets: [
        {
          described: {
            name: "public-pool-x",
            version: "2026-01",
            url: "https://example.test/pool",
            rows: 1_200,
          },
          role: "train" as const,
          weight: 0.5,
        },
        { dataset: "ds_0123456789abcdef01234567", role: "val" as const },
      ],
    };
    const run = await client.evals.startRun(body, { journalDir: dir });

    assert.deepEqual(calls[0]?.body, body);
    assert.deepEqual((await lines(run.journalPath))[1]?.body, body);
  });
});
