import { test } from "node:test";
import assert from "node:assert/strict";
import { LbbClient, type FetchLike, type Schemas } from "./client.js";
import { LbbError, markTransportFailure } from "./transport.js";
import {
  fanInIdentity,
  isFanInIdentity,
  lbbUnavailable,
  lbbWaitMs,
  WorkflowError,
  workflow,
  workflowOfIdentity,
  WorkflowWorker,
} from "./workflows.js";

type Task = Schemas["WorkflowTurnTask"];
function task(steps: Task["turn"]["steps"] = []): Task {
  return {
    workflow_type: "counter",
    state: { count: 0 },
    token: "token",
    lease_ms: 60_000,
    effect_prefix: "stable",
    turn: {
      workflow_id: "agent",
      number: 1,
      message_id: "m1",
      message: { add: 1 },
      version: "v1",
      status: "running",
      attempt: 1,
      created_at_ms: 1,
      updated_at_ms: 1,
      ready_at_ms: 1,
      steps,
      result: null,
      state_after: null,
      sequence: 1,
    },
  };
}
function setup(
  tasks: Task[],
  failComplete = false,
  respond?: (path: string, body: Record<string, unknown>) => unknown,
) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 2,
    retryDelayMs: 0,
    fetch: async (input, init) => {
      const path = new URL(input).pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      calls.push({ path, body });
      if (path.endsWith("/complete") && failComplete) {
        failComplete = false;
        throw new TypeError("lost response");
      }
      return new Response(
        JSON.stringify(
          path.endsWith("/claim")
            ? { task: tasks.shift() ?? null }
            : (respond?.(path, body) ?? {}),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  return { client, calls };
}
test("continuous claims request 60 seconds and abort on stop; one-shot waits remain configurable", async () => {
  const waits: number[] = [];
  let pendingSignal: AbortSignal | null = null;
  let started!: () => void;
  const claimed = new Promise<void>((resolve) => {
    started = resolve;
  });
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 2,
    retryDelayMs: 0,
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { wait_ms: number };
      waits.push(body.wait_ms);
      if (body.wait_ms === 60_000) {
        pendingSignal = init?.signal ?? null;
        started();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        });
      }
      return new Response(JSON.stringify({ task: null }), { status: 200 });
    },
  });
  const definition = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(_ctx, state) {
      return { state };
    },
  });
  const worker = new WorkflowWorker(client, [definition], { worker: "test" });
  assert.equal(await worker.runOnce(), false);
  assert.equal(await worker.runOnce({ waitMs: 250 }), false);
  const stop = new AbortController();
  const running = worker.run({ signal: stop.signal });
  await claimed;
  stop.abort();
  await running;
  assert.equal((pendingSignal as AbortSignal | null)?.aborted, true);
  assert.deepEqual(waits, [0, 250, 60_000]);
});

test("continuous claims fall back only after the definitive old-server wait refusal", async () => {
  const waits: number[] = [];
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const stop = new AbortController();
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 2,
    fetch: async (_input, init) => {
      const wait = (JSON.parse(String(init?.body)) as { wait_ms: number })
        .wait_ms;
      waits.push(wait);
      if (wait === 60_000)
        return new Response(
          JSON.stringify({
            error: {
              type: "invalid_request_error",
              code: "invalid_request",
              message:
                "claim requires a worker, 1–64 workflow type/version pairs and wait_ms <= 10000",
            },
          }),
          { status: 400 },
        );
      ready();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
      });
    },
  });
  const definition = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(_ctx, state) {
      return { state };
    },
  });
  const worker = new WorkflowWorker(client, [definition], { worker: "test" });
  await assert.rejects(worker.runOnce({ waitMs: 60_000 }), LbbError);
  const running = worker.run({ signal: stop.signal });
  await started;
  stop.abort();
  await running;
  assert.deepEqual(waits, [60_000, 60_000, 10_000]);
});

test("continuous claims never replay a lost response or another refusal", async () => {
  for (const failure of ["network", "other-refusal"]) {
    let calls = 0;
    const client = new LbbClient({
      baseUrl: "http://localhost:7400",
      maxRetries: 2,
      fetch: async () => {
        calls++;
        if (failure === "network") throw new TypeError("lost response");
        return new Response(
          JSON.stringify({ error: { message: "invalid claim" } }),
          { status: 400 },
        );
      },
    });
    const definition = workflow({
      name: "counter",
      version: "v1",
      initialState: 0,
      async onMessage(_ctx, state) {
        return { state };
      },
    });
    await assert.rejects(
      new WorkflowWorker(client, [definition], { worker: "test" }).run({
        signal: new AbortController().signal,
      }),
    );
    assert.equal(calls, 1);
  }
});

test("a continuous worker waits and claims again after a gateway's 504 page", async () => {
  let calls = 0;
  let second!: () => void;
  const claimedAgain = new Promise<void>((resolve) => {
    second = resolve;
  });
  const stop = new AbortController();
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    fetch: async () => {
      calls++;
      if (calls === 1)
        return new Response("<html><body>504 Gateway Time-out</body></html>", {
          status: 504,
          headers: { "content-type": "text/html" },
        });
      second();
      return new Response(JSON.stringify({ task: null }), { status: 200 });
    },
  });
  const definition = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(_ctx, state) {
      return { state };
    },
  });
  const started = Date.now();
  const running = new WorkflowWorker(client, [definition], {
    worker: "test",
  }).run({ signal: stop.signal });
  // The first wait is 5 s plus at most a fifth; the loop does not end.
  await claimedAgain;
  const waited = Date.now() - started;
  stop.abort();
  await running;
  assert.ok(waited >= 4_900, `waited ${waited} ms`);
  assert.ok(calls >= 2);
});

test("a claim that reaches its own deadline aborts without being replayed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  let started!: () => void;
  const claimStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    timeoutMs: 5,
    maxRetries: 2,
    fetch: async (_input, init) => {
      calls++;
      started();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new Error("timeout")),
          { once: true },
        );
      });
    },
  });
  const definition = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(_ctx, state) {
      return { state };
    },
  });
  const running = new WorkflowWorker(client, [definition], {
    worker: "test",
  }).run({ signal: new AbortController().signal });
  const outcome = assert.rejects(running, { name: "TimeoutError" });
  await claimStarted;
  // The claim's deadline is its 60-second wait and a margin, not the client's 5 ms.
  t.mock.timers.tick(5_000);
  await Promise.resolve();
  assert.equal(calls, 1);
  t.mock.timers.tick(70_000);
  await outcome;
  assert.equal(calls, 1);
});

test("a claim carries a deadline that outlasts a client timeout shorter than its wait", async () => {
  const waits: number[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    timeoutMs: 20,
    maxRetries: 0,
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { wait_ms: number };
      waits.push(body.wait_ms);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 100);
        init?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
      return new Response(JSON.stringify({ task: null }), { status: 200 });
    },
  });
  const definition = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(_ctx, state) {
      return { state };
    },
  });
  const worker = new WorkflowWorker(client, [definition], { worker: "test" });
  // An idle claim of 250 ms is not ended by the client's 20 ms timeout.
  assert.equal(await worker.runOnce({ waitMs: 250 }), false);
  // An immediate claim keeps the client's own deadline.
  await assert.rejects(worker.runOnce(), { name: "TimeoutError" });
  assert.deepEqual(waits, [250, 0]);
});

test("the legacy fallback can receive and execute a turn", async () => {
  const waits: number[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    fetch: async (input, init) => {
      const path = new URL(input).pathname;
      if (path.endsWith("/claim")) {
        const wait = (JSON.parse(String(init?.body)) as { wait_ms: number })
          .wait_ms;
        waits.push(wait);
        if (wait === 60_000)
          return new Response(
            JSON.stringify({
              error: {
                type: "invalid_request_error",
                code: "invalid_request",
                message:
                  "claim requires a worker, 1–64 workflow type/version pairs and wait_ms <= 10000",
              },
            }),
            { status: 400 },
          );
        return new Response(JSON.stringify({ task: task() }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    },
  });
  let executions = 0;
  const definition = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(_ctx, state) {
      executions++;
      return { state };
    },
  });
  assert.equal(
    await new WorkflowWorker(client, [definition], { worker: "test" }).runOnce({
      waitMs: 60_000,
      fallbackOnLegacyServer: true,
    }),
    true,
  );
  assert.equal(executions, 1);
  assert.deepEqual(waits, [60_000, 10_000]);
});

test("replay reuses named results and a lost completion retries the same state/reply", async () => {
  const old = task([{ key: "increment", kind: "step", output: 7, at_ms: 2 }]);
  const { client, calls } = setup([old], true);
  let effects = 0;
  const counter = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx, state, message: { add: number }) {
      const value = await ctx.step("increment", async () => {
        effects++;
        return state.count + message.add;
      });
      return { state: { count: value }, result: value };
    },
  });
  await new WorkflowWorker(client, [counter], { worker: "test" }).runOnce();
  assert.equal(effects, 0);
  const done = calls.filter((c) => c.path.endsWith("/complete"));
  assert.equal(done.length, 2);
  assert.deepEqual(done[0].body, done[1].body);
  assert.deepEqual(done[0].body.state, { count: 7 });
  assert.equal(calls.filter((c) => c.path.endsWith("/checkpoint")).length, 0);
});
test("a live step returns its value with the key order a replay reads, so serialized values match", async () => {
  // The engine saves a step's output with sorted keys (Rust serde_json); a
  // replay sorts what it reads all the same.
  const saved = { é: 3, z: 4, b: 1, a: { d: [{ f: 1, e: 0 }], c: 2 } };
  const texts: string[] = [];
  const echo = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx) {
      const value = await ctx.step("read", async () => ({
        z: 4,
        é: 3,
        b: 1,
        a: { d: [{ e: 0, f: 1 }], c: 2 },
      }));
      texts.push(JSON.stringify(value));
      return { state: { count: 1 } };
    },
  });
  const live = setup([task()]);
  await new WorkflowWorker(live.client, [echo], { worker: "test" }).runOnce();
  const replay = setup([
    task([{ key: "read", kind: "step", output: saved, at_ms: 2 }]),
  ]);
  await new WorkflowWorker(replay.client, [echo], { worker: "test" }).runOnce();
  assert.deepEqual(texts, [
    '{"a":{"c":2,"d":[{"e":0,"f":1}]},"b":1,"z":4,"é":3}',
    '{"a":{"c":2,"d":[{"e":0,"f":1}]},"b":1,"z":4,"é":3}',
  ]);
});
test("sleeps release the worker and resume with stable effect ids and atomic continuation", async () => {
  const first = task();
  const second = task([
    { key: "effect", kind: "step", output: 1, at_ms: 2 },
    {
      key: "timer",
      kind: "sleep",
      output: null,
      delay_ms: 1000,
      at_ms: 3,
      wake_at_ms: 1003,
    },
  ]);
  second.token = "new-token";
  const { client, calls } = setup([first, second]);
  let effects = 0;
  const counter = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx, state, message: { add: number }) {
      const value = await ctx.step("effect", async ({ effectId }) => {
        assert.equal(effectId, "stable/effect");
        effects++;
        return message.add;
      });
      await ctx.sleep("timer", 1000);
      return ctx.continue({ count: state.count + value }, { add: 2 });
    },
  });
  const worker = new WorkflowWorker(client, [counter], { worker: "test" });
  await worker.runOnce();
  assert.equal(calls.filter((c) => c.path.endsWith("/complete")).length, 0);
  await worker.runOnce();
  assert.equal(effects, 1);
  const done = calls.find((c) => c.path.endsWith("/complete"));
  assert.deepEqual(done?.body.continuation, { message: { add: 2 } });
  assert.deepEqual(done?.body.state, { count: 1 });
});
test("changed step order is a permanent failure and cannot commit state", async () => {
  const { client, calls } = setup([
    task([{ key: "old-name", kind: "step", output: 1, at_ms: 2 }]),
  ]);
  const counter = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(ctx) {
      await ctx.step("new-name", async () => 1);
      return { state: 1 };
    },
  });
  await new WorkflowWorker(client, [counter], { worker: "test" }).runOnce();
  assert.equal(
    calls.find((c) => c.path.endsWith("/fail"))?.body.non_retryable,
    true,
  );
  assert.equal(
    calls.some((c) => c.path.endsWith("/complete")),
    false,
  );
});
test("a commit refused as outside owns fails the turn for good; another 403 keeps its attempts", async () => {
  const { client, calls } = setup([task(), task()]);
  let refusal: LbbError = new LbbError(403, "{}", {
    code: "write_outside_owns",
    message: "the commit writes a property that its workflow does not own",
  });
  const counter = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(ctx) {
      await ctx.step("write", async () => {
        throw refusal;
      });
      return { state: 1 };
    },
  });
  const worker = new WorkflowWorker(client, [counter], { worker: "test" });
  await worker.runOnce();
  refusal = new LbbError(403, "{}", {
    code: "owner_reserved",
    message: "the owner is reserved",
  });
  await worker.runOnce();
  const fails = calls.filter((c) => c.path.endsWith("/fail"));
  assert.equal(fails.length, 2);
  assert.equal(fails[0]?.body.non_retryable, true);
  assert.equal(fails[1]?.body.non_retryable, false);
});
test("a value JSON cannot hold fails the turn for good and names where it is", async () => {
  const { client, calls } = setup([task(), task()]);
  const counter = workflow<number, { add?: number; full?: boolean }>({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(ctx, _state, message) {
      if (message.add === 1)
        // A field left undefined, as a sync message without `full` once did.
        return ctx.continue(1, { full: undefined });
      return { state: 1 };
    },
  });
  await new WorkflowWorker(client, [counter], { worker: "test" }).runOnce();
  const fail = calls.find((c) => c.path.endsWith("/fail"))?.body;
  assert.equal(fail?.non_retryable, true);
  assert.match(
    JSON.stringify(fail),
    /JSON serializable \(use null for no result\): continuation\.message\.full is undefined/,
  );
  assert.equal(
    calls.some((c) => c.path.endsWith("/complete")),
    false,
  );

  const stepper = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(ctx) {
      await ctx.step("page.0", async () => ({ rows: [1, undefined] }));
      return { state: 1 };
    },
  });
  calls.length = 0;
  await new WorkflowWorker(client, [stepper], { worker: "test" }).runOnce();
  assert.match(
    JSON.stringify(calls.find((c) => c.path.endsWith("/fail"))?.body),
    /step \\"page\.0\\"\.rows\[1\] is undefined/,
  );
});

test("sequential effects checkpoint before completion and fresh turns do not inherit steps", async () => {
  const t1 = task(),
    t2 = task();
  t2.turn.number = 2;
  t2.turn.message_id = "m2";
  t2.state = { count: 1 };
  t2.effect_prefix = "next";
  const { client, calls } = setup([t1, t2]);
  const ids: string[] = [];
  const counter = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx, state) {
      const n = await ctx.step("add", async ({ effectId }) => {
        ids.push(effectId);
        return state.count + 1;
      });
      return { state: { count: n } };
    },
  });
  const worker = new WorkflowWorker(client, [counter], { worker: "test" });
  await worker.runOnce();
  await worker.runOnce();
  assert.deepEqual(ids, ["stable/add", "next/add"]);
  assert.deepEqual(
    calls.filter((c) => c.path.endsWith("/complete")).map((c) => c.body.state),
    [{ count: 1 }, { count: 2 }],
  );
});
test("handles preserve message id and graph scope", async () => {
  const { client, calls } = setup([]);
  const def = workflow({
    name: "counter",
    version: "v1",
    initialState: 0,
    async onMessage(_ctx, state, message: number) {
      return { state: state + message };
    },
  });
  const handle = await def.start(client, "agent");
  await handle.send(2, { id: "dedupe" });
  await handle.cancelTurn(3);
  assert.deepEqual(calls.find((c) => c.path.endsWith("/message"))?.body, {
    workflow_id: "agent",
    id: "dedupe",
    message: 2,
  });
  assert.equal(calls.find((c) => c.path.endsWith("/control"))?.body.turn, 3);
  assert.ok(client.graph("other").workflows);
});

test("deleteInstance posts the workflow id to the delete route in the graph scope", async () => {
  const seen: { method?: string; url: URL; body: unknown }[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    fetch: async (input, init) => {
      seen.push({
        method: init?.method,
        url: new URL(input),
        body: JSON.parse(String(init?.body ?? "null")),
      });
      return new Response(JSON.stringify({ deleted: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const deleted = await client.graph("crm").workflows.deleteInstance("agent");
  assert.deepEqual(deleted, { deleted: true });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.url.pathname, "/v1/workflows/instances/delete");
  assert.equal(seen[0]?.url.searchParams.get("graph"), "crm");
  assert.deepEqual(seen[0]?.body, { workflow_id: "agent" });
});

test("claimEnvironmentTurn posts the claim to the environment route once, and answers the graph with the task", async () => {
  const seen: { method?: string; url: URL; body: unknown }[] = [];
  const claimed = {
    claim: {
      graph_id: "alpha",
      branch_id: "main",
      graph_epoch: 7,
      task: task(),
    },
  };
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 3,
    retryDelayMs: 0,
    fetch: async (input, init) => {
      seen.push({
        method: init?.method,
        url: new URL(input),
        body: JSON.parse(String(init?.body ?? "null")),
      });
      return new Response(JSON.stringify(claimed), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const answer = await client.workflows.claimEnvironmentTurn({
    worker: "w1",
    workflows: [{ workflow_type: "counter", version: "v1" }],
    wait_ms: 0,
  });
  assert.equal(answer.claim?.graph_id, "alpha");
  assert.equal(answer.claim?.graph_epoch, 7);
  assert.equal(answer.claim?.task.workflow_type, "counter");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.url.pathname, "/v1/workflows/environment/turns/claim");
  assert.deepEqual(seen[0]?.body, {
    worker: "w1",
    workflows: [{ workflow_type: "counter", version: "v1" }],
    wait_ms: 0,
  });
});

test("claimEnvironmentTurn is not retried: a server error is the caller's to see once", async () => {
  let calls = 0;
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 3,
    retryDelayMs: 0,
    fetch: async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          error: { code: "not_found", message: "workflow route" },
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    },
  });
  await assert.rejects(
    client.workflows.claimEnvironmentTurn({
      worker: "w1",
      workflows: [{ workflow_type: "counter", version: "v1" }],
    }),
    (error: unknown) => error instanceof LbbError && error.status === 404,
  );
  assert.equal(calls, 1);
});

test("claimEnvironmentTurn carries a deadline that outlasts a client timeout shorter than its wait", async () => {
  const waits: number[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    timeoutMs: 20,
    maxRetries: 0,
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { wait_ms: number };
      waits.push(body.wait_ms);
      if (body.wait_ms === 60_000)
        return new Response(JSON.stringify({ claim: null }), { status: 200 });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 100);
        init?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
      return new Response(JSON.stringify({ claim: null }), { status: 200 });
    },
  });
  const request = {
    worker: "w1",
    workflows: [{ workflow_type: "counter", version: "v1" }],
  };
  // An idle claim of 250 ms is not ended by the client's 20 ms timeout.
  assert.deepEqual(
    await client.workflows.claimEnvironmentTurn({ ...request, wait_ms: 250 }),
    { claim: null },
  );
  // A claim of 60 seconds is sent as asked: the SDK adds no limit of its own.
  assert.deepEqual(
    await client.workflows.claimEnvironmentTurn({
      ...request,
      wait_ms: 60_000,
    }),
    { claim: null },
  );
  // An immediate claim keeps the client's own deadline.
  await assert.rejects(
    client.workflows.claimEnvironmentTurn({ ...request, wait_ms: 0 }),
    { name: "TimeoutError" },
  );
  assert.deepEqual(waits, [250, 60_000, 0]);
});

test("environmentSummary reads the environment summary route", async () => {
  const seen: { method?: string; url: URL }[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    fetch: async (input, init) => {
      seen.push({ method: init?.method, url: new URL(input) });
      return new Response(JSON.stringify({ state: "off", attention: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const summary = await client.workflows.environmentSummary();
  assert.equal(summary.state, "off");
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.url.pathname, "/v1/workflows/environment/summary");
});

test("environmentTriggered reads a page of the environment's workflows", async () => {
  const seen: { method?: string; url: URL }[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    fetch: async (input, init) => {
      seen.push({ method: init?.method, url: new URL(input) });
      return new Response(
        JSON.stringify({
          object: "list",
          data: [],
          has_more: false,
          unread: [{ graph_id: "main", reason: "timeout" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const page = await client.workflows.environmentTriggered({
    cursor: "alpha",
    limit: 50,
  });
  assert.equal(page.unread[0]?.reason, "timeout");
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.url.pathname, "/v1/workflows/environment/triggered");
  assert.equal(seen[0]?.url.searchParams.get("cursor"), "alpha");
  assert.equal(seen[0]?.url.searchParams.get("limit"), "50");
  assert.equal(seen[0]?.url.searchParams.has("observed_writes"), false);
  // The observed writes are asked for, on this list and on the named one.
  await client.workflows.environmentTriggered({ observedWrites: true });
  assert.equal(seen[1]?.url.searchParams.get("observed_writes"), "true");
  await client.workflows.named.list({ observedWrites: true });
  assert.equal(seen[2]?.url.pathname, "/v1/workflows/named");
  assert.equal(seen[2]?.url.searchParams.get("observed_writes"), "true");
  // The kinds besides the workflows with a trigger are asked for by name.
  await client.workflows.environmentTriggered({
    include: ["message_workflows", "activity_graph_runs"],
  });
  assert.equal(
    seen[3]?.url.searchParams.get("include"),
    "message_workflows,activity_graph_runs",
  );
  await client.workflows.environmentTriggered({ include: [] });
  assert.equal(seen[4]?.url.searchParams.has("include"), false);
});

test("environmentTriggered types the kinds a page was asked for and the cost of a run", async () => {
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    fetch: async () =>
      new Response(
        JSON.stringify({
          object: "list",
          data: [
            {
              graph_id: "main",
              name: "crawl",
              starter: "workflow",
              workflow: { workflow_type: "acme.crawl", version: "v1" },
              runs_in: "worker",
              triggers: [],
              paused: false,
              status: { state: "ready" },
              last_run: {
                id: "1796348640000-starter.crawl-1",
                outcome: "done",
                started_at_ms: 1,
                ended_at_ms: 2,
                cost_micro_usd: 4200,
              },
            },
          ],
          message_workflows: [
            {
              graph_id: "main",
              instance: {
                id: "sync-1",
                workflow_type: "acme.sync",
                version: "v1",
                state: {},
                status: "idle",
                created_at_ms: 1,
                updated_at_ms: 2,
                sequence: 3,
                completed_turns: 0,
                pending_messages: 0,
                history_through: 0,
                current_turn: null,
              },
            },
          ],
          activity_graph_runs: [],
          has_more: false,
          unread: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  const page = await client.workflows.environmentTriggered({
    include: ["message_workflows", "activity_graph_runs"],
  });
  assert.equal(page.data[0]?.last_run?.cost_micro_usd, 4200);
  assert.equal(page.message_workflows?.[0]?.graph_id, "main");
  assert.equal(page.message_workflows?.[0]?.instance.id, "sync-1");
  assert.deepEqual(page.activity_graph_runs, []);
});

test("durable signal wait releases the worker and resumes from the received checkpoint", async () => {
  const resolved = {
    key: "review",
    kind: "signal" as const,
    signal_name: "approval",
    delay_ms: 10_000,
    output: { received: true, value: { approved: true } },
    at_ms: 2,
    wake_at_ms: 10002,
  };
  const second = task([resolved]);
  second.token = "resumed";
  const { client, calls } = setup([task(), second], false, (path) =>
    path.endsWith("/wait-signal")
      ? {
          ...task().turn,
          status: "waiting",
          steps: [{ ...resolved, output: null }],
        }
      : undefined,
  );
  const agent = workflow({
    name: "counter",
    version: "v1",
    initialState: { approved: false },
    async onMessage(ctx) {
      const approval = await ctx.waitForSignal<{ approved: boolean }>(
        "review",
        { name: "approval", timeoutMs: 10_000 },
      );
      return {
        state: approval.received ? approval.value : { approved: false },
      };
    },
  });
  const worker = new WorkflowWorker(client, [agent], { worker: "w" });
  await worker.runOnce();
  assert.equal(calls.filter((c) => c.path.endsWith("/complete")).length, 0);
  await client.workflows
    .handle("agent")
    .signal("approval", { approved: true }, { turn: 1, id: "approval-id" });
  assert.deepEqual(calls.at(-1)?.body, {
    workflow_id: "agent",
    turn: 1,
    id: "approval-id",
    name: "approval",
    value: { approved: true },
  });
  await worker.runOnce();
  assert.equal(calls.filter((c) => c.path.endsWith("/wait-signal")).length, 1);
  assert.deepEqual(calls.at(-1)?.body.state, { approved: true });
});
test("model/tool progress is checkpointed separately from lease renewal and supplies a resume cursor", async () => {
  const { client, calls } = setup([task()], false, (path) =>
    path.endsWith("/operation")
      ? { operation: { checkpoint: { cursor: 3 } } }
      : undefined,
  );
  const agent = workflow({
    name: "counter",
    version: "v1",
    initialState: { documents: 0 },
    async onMessage(ctx) {
      const value = await ctx.step(
        "crawl",
        async ({ effectId, checkpoint, heartbeat }) => {
          assert.equal(effectId, "stable/crawl");
          assert.deepEqual(checkpoint, { cursor: 3 });
          await heartbeat({ documents: 4 }, { checkpoint: { cursor: 4 } });
          await heartbeat({ documents: 5 });
          return 5;
        },
        { kind: "tool", timeoutMs: 1000, heartbeatTimeoutMs: 500 },
      );
      return { state: { documents: value } };
    },
  });
  await new WorkflowWorker(client, [agent], { worker: "w" }).runOnce();
  const progress = calls.filter((c) => c.path.endsWith("/progress"));
  assert.deepEqual(
    progress.map((c) => c.body.sequence),
    [1, 2],
  );
  assert.deepEqual(progress[1].body.checkpoint, { cursor: 4 });
  assert.equal(calls.filter((c) => c.path.endsWith("/heartbeat")).length, 0);
  assert.deepEqual(calls.at(-1)?.body.state, { documents: 5 });
});
test("a stalled provider cannot keep a worker occupied past the progress deadline", async () => {
  const { client, calls } = setup([task()]);
  let aborted = false;
  const agent = workflow({
    name: "counter",
    version: "v1",
    initialState: {},
    async onMessage(ctx) {
      await ctx.step(
        "model",
        async ({ signal }) => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
          return new Promise<never>(() => {}); // A provider which ignores cancellation.
        },
        { kind: "model", timeoutMs: 1000, heartbeatTimeoutMs: 100 },
      );
      return { state: {} };
    },
  });
  await new WorkflowWorker(client, [agent], { worker: "w" }).runOnce();
  assert.equal(aborted, true);
  assert.equal(
    calls.some(
      (c) => c.path.endsWith("/complete") || c.path.endsWith("/checkpoint"),
    ),
    false,
  );
});
test("a late operation admission response cannot start a model call after lease loss", async () => {
  const claimed = task();
  claimed.lease_ms = 90;
  let effects = 0;
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    fetch: async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/claim")) return Response.json({ task: claimed });
      if (path.endsWith("/operation")) {
        // Deliberately ignores AbortSignal to simulate an already in-flight response.
        await new Promise((resolve) => setTimeout(resolve, 100));
        return Response.json({ operation: { checkpoint: null } });
      }
      return Response.json({ error: "lease lost" }, { status: 409 });
    },
  });
  const agent = workflow({
    name: "counter",
    version: "v1",
    initialState: {},
    async onMessage(ctx) {
      await ctx.step("model", async () => {
        effects++;
        return "unexpected";
      });
      return { state: {} };
    },
  });
  await new WorkflowWorker(client, [agent], { worker: "w" }).runOnce();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(effects, 0);
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
test("progress is coalesced: a phase change at once, then at most one write per interval, the last value when the step returns", async () => {
  const { client, calls } = setup([task()]);
  const agent = workflow({
    name: "counter",
    version: "v1",
    initialState: {},
    async onMessage(ctx) {
      await ctx.step("read", async ({ heartbeat, progress }) => {
        await heartbeat({ started: true }, { checkpoint: { page: 0 } });
        progress("reading pages", { done: 1, total: 10, unit: "pages" });
        progress("reading pages", { done: 2, total: 10, unit: "pages" });
        progress("reading pages", { done: 3, total: 10, unit: "pages" });
        progress("writing facts", { done: 0 });
        progress("writing facts", { done: 5, unit: "items" });
        await sleep(300);
        progress("writing facts", { done: 6, unit: "items" });
        return 6;
      });
      return { state: {} };
    },
  });
  await new WorkflowWorker(client, [agent], {
    worker: "w",
    progressEveryMs: 200,
  }).runOnce();
  const progress = calls.filter((c) => c.path.endsWith("/progress"));
  assert.deepEqual(
    progress.map((c) => c.body.details),
    [
      { started: true },
      { phase: "reading pages", done: 1, total: 10, unit: "pages" },
      { phase: "writing facts", done: 0 },
      { phase: "writing facts", done: 5, unit: "items" },
      { phase: "writing facts", done: 6, unit: "items" },
    ],
  );
  assert.deepEqual(
    progress.map((c) => c.body.sequence),
    [1, 2, 3, 4, 5],
  );
  // Progress keeps the resume checkpoint of the last heartbeat.
  for (const call of progress.slice(1))
    assert.deepEqual(call.body.checkpoint, { page: 0 });
  // The last value goes out before the step's checkpoint.
  const order = calls.map((c) => c.path.split("/").pop());
  assert.ok(order.lastIndexOf("progress") < order.indexOf("checkpoint"));
  assert.deepEqual(calls.at(-1)?.body.state, {});
});
test("progress writes often enough for the step's progress timeout", async () => {
  const { client, calls } = setup([task()]);
  const agent = workflow({
    name: "counter",
    version: "v1",
    initialState: {},
    async onMessage(ctx) {
      await ctx.step(
        "embed",
        async ({ progress }) => {
          progress("embedding", { done: 1 });
          progress("embedding", { done: 2 });
          // Half the progress timeout: the held value goes out at 500 ms.
          await sleep(700);
          progress("embedding", { done: 3 });
          return 3;
        },
        { kind: "model", timeoutMs: 5_000, heartbeatTimeoutMs: 1_000 },
      );
      return { state: {} };
    },
  });
  await new WorkflowWorker(client, [agent], { worker: "w" }).runOnce();
  assert.deepEqual(
    calls
      .filter((c) => c.path.endsWith("/progress"))
      .map((c) => (c.body.details as { done: number }).done),
    [1, 2, 3],
  );
  assert.ok(calls.some((c) => c.path.endsWith("/complete")));
});
test("progress outside the convention fails the turn for good and writes nothing", async () => {
  for (const [phase, counts] of [
    ["", { done: 1 }],
    ["reading", { done: -1 }],
    ["reading", { done: 1.5 }],
    ["reading", { done: 1, total: -3 }],
    ["reading", { done: 1, unit: "pages/s" }],
  ] as const) {
    const { client, calls } = setup([task()]);
    const agent = workflow({
      name: "counter",
      version: "v1",
      initialState: {},
      async onMessage(ctx) {
        await ctx.step("read", async ({ progress }) => {
          progress(phase, counts);
          return 1;
        });
        return { state: {} };
      },
    });
    await new WorkflowWorker(client, [agent], { worker: "w" }).runOnce();
    assert.equal(
      calls.find((c) => c.path.endsWith("/fail"))?.body.non_retryable,
      true,
      `${phase} ${JSON.stringify(counts)}`,
    );
    assert.equal(
      calls.some((c) => c.path.endsWith("/progress")),
      false,
    );
  }
});
test("a handler reads its message's origin, and senders and the inbox carry origins", async () => {
  const claimed = task();
  claimed.turn.origin = { kind: "commit", to_seq: 9 };
  const { client, calls } = setup([claimed], false, (path) =>
    path.endsWith("/inbox") ? { messages: [] } : undefined,
  );
  let seen: unknown;
  const agent = workflow({
    name: "counter",
    version: "v1",
    initialState: {},
    async onMessage(ctx) {
      seen = ctx.origin;
      return { state: {} };
    },
  });
  await new WorkflowWorker(client, [agent], { worker: "w" }).runOnce();
  assert.deepEqual(seen, { kind: "commit", to_seq: 9 });
  const handle = client.workflows.handle("agent");
  await handle.send(
    { n: 1 },
    { id: "m-1", origin: { kind: "app", note: "nightly import" } },
  );
  assert.deepEqual(calls.at(-1)?.body, {
    workflow_id: "agent",
    id: "m-1",
    message: { n: 1 },
    origin: { kind: "app", note: "nightly import" },
  });
  const seenUrls: URL[] = [];
  const reader = new LbbClient({
    baseUrl: "http://localhost:7400",
    fetch: async (input) => {
      seenUrls.push(new URL(input));
      return Response.json({ messages: [], instances: [] });
    },
  });
  await reader.workflows
    .handle("agent")
    .inbox({ after: 2, limit: 10, payloads: true });
  await reader.workflows.inboxByType("counter", { version: "v1", after: "a" });
  assert.equal(seenUrls[0]?.pathname, "/v1/workflows/instances/inbox");
  assert.deepEqual(Object.fromEntries(seenUrls[0]!.searchParams), {
    id: "agent",
    after: "2",
    limit: "10",
    payloads: "true",
  });
  assert.equal(seenUrls[1]?.pathname, "/v1/workflows/inbox");
  assert.deepEqual(Object.fromEntries(seenUrls[1]!.searchParams), {
    workflow_type: "counter",
    version: "v1",
    after: "a",
  });
});

test("activity calls of a turn name its run and their usage goes with the completion", async () => {
  const { lbbActivities } = await import("./activities.js");
  const claimed = task();
  claimed.turn.run = {
    id: "0000000000001-agent-1",
    started_at_ms: 1,
    queue_before: 1,
  };
  const { client, calls } = setup([claimed], true, (path, body) => {
    if (path.endsWith("/activities/reason"))
      return body.effect_id === "stable/kept"
        ? {
            value: {},
            model: "m",
            tokens_in: 0,
            tokens_out: 0,
            cost_micro_usd: 0,
            cached: true,
          }
        : {
            value: { code: "P3" },
            model: "m",
            tokens_in: 120,
            tokens_out: 30,
            cost_micro_usd: 9,
            cached: false,
          };
    if (path.endsWith("/activities/embed"))
      return {
        vectors: [[0.1]],
        model: "e",
        dim: 1,
        tokens_in: 5,
        cost_micro_usd: 1,
        cached: false,
      };
    return {};
  });
  const lbb = lbbActivities(client);
  const counter = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx, state) {
      await ctx.step("define", (s) =>
        lbb.reason(
          { prompt: "p", schema: { type: "object" } },
          { effectId: s.effectId, instance: "manual-px-210.pdf" },
        ),
      );
      // A second call of one step, with an id made from the step's.
      await ctx.step("embed", (s) =>
        lbb.embed({ texts: ["t"] }, { effectId: `${s.effectId}.2` }),
      );
      // A kept answer is no call and costs nothing.
      await ctx.step("kept", (s) =>
        lbb.reason(
          { prompt: "p", schema: { type: "object" } },
          { effectId: s.effectId },
        ),
      );
      return { state };
    },
  });
  await new WorkflowWorker(client, [counter], { worker: "test" }).runOnce();
  const activity = calls.filter((c) => c.path.includes("/activities/"));
  assert.equal(activity.length, 3);
  assert.deepEqual(activity[0].body.workflow, {
    identity: "agent",
    turn: 1,
    run_id: "0000000000001-agent-1",
    step: "define",
    instance: "manual-px-210.pdf",
  });
  assert.deepEqual(activity[1].body.workflow, {
    identity: "agent",
    turn: 1,
    run_id: "0000000000001-agent-1",
    step: "embed",
  });
  const done = calls.filter((c) => c.path.endsWith("/complete"));
  // The completion's retry after a lost answer sends the same usage.
  assert.equal(done.length, 2);
  assert.deepEqual(done[0].body, done[1].body);
  assert.deepEqual(done[0].body.usage, {
    calls: 2,
    errors: 0,
    tokens_in: 125,
    tokens_out: 30,
    cost_micro_usd: 10,
  });
  // Outside a turn an activity names no run.
  await lbb.reason(
    { prompt: "p", schema: { type: "object" } },
    { effectId: "other" },
  );
  assert.equal(calls.at(-1)?.body.workflow, undefined);
});

test("a turn without activity calls completes without usage, and a refused call counts as an error", async () => {
  const { lbbActivities } = await import("./activities.js");
  const { client, calls } = setup([task(), task()]);
  const quiet = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(_ctx, state) {
      return { state };
    },
  });
  await new WorkflowWorker(client, [quiet], { worker: "test" }).runOnce();
  const first = calls.filter((c) => c.path.endsWith("/complete"));
  assert.equal(first.length, 1);
  assert.equal(first[0].body.usage, undefined);

  const refusing = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    fetch: async (input, init) => {
      const path = new URL(input).pathname;
      calls.push({ path, body: JSON.parse(String(init?.body ?? "{}")) });
      if (path.endsWith("/claim"))
        return new Response(JSON.stringify({ task: task() }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (path.endsWith("/activities/reason"))
        return new Response(
          JSON.stringify({
            error: {
              type: "invalid_request_error",
              code: "activity_request_refused",
              message: "too large",
            },
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        );
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const lbb = lbbActivities(refusing);
  const splitting = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx, state) {
      await ctx.step("ask", async (s) => {
        try {
          await lbb.reason(
            { prompt: "p", schema: { type: "object" } },
            { effectId: s.effectId },
          );
        } catch {
          // The template splits a refused request; here it gives up.
        }
        return null;
      });
      return { state };
    },
  });
  await new WorkflowWorker(refusing, [splitting], { worker: "test" }).runOnce();
  const last = calls.filter((c) => c.path.endsWith("/complete")).at(-1);
  assert.deepEqual(last?.body.usage, {
    calls: 1,
    errors: 1,
    tokens_in: 0,
    tokens_out: 0,
    cost_micro_usd: 0,
  });
});

test("blobs: put sends the raw bytes under the writing identity, get reads them back", async () => {
  const requests: Array<{
    url: string;
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  }> = [];
  const fetch: FetchLike = async (url, init) => {
    requests.push({
      url,
      method: init?.method,
      body: init?.body,
      headers: init?.headers,
    });
    if (init?.method === "POST")
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () =>
          JSON.stringify({
            key: "rooms/ab",
            sha256: "ab",
            bytes: 9,
            created: true,
          }),
      };
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => "catalogue",
      arrayBuffer: async () => new TextEncoder().encode("catalogue").buffer,
    };
  };
  const client = new LbbClient({ baseUrl: "http://h", graph: "main", fetch });
  const blob = await client.workflows.blobs.put("catalogue", {
    workflowId: "starter.rooms",
  });
  assert.equal(blob.key, "rooms/ab");
  assert.equal(
    requests[0]?.url,
    "http://h/v1/workflows/blobs?graph=main&workflow_id=starter.rooms",
  );
  assert.equal(
    requests[0]?.headers?.["content-type"],
    "application/octet-stream",
  );
  assert.equal(await client.workflows.blobs.getText("rooms/ab"), "catalogue");
  assert.ok(requests[1]?.url.includes("key=rooms%2Fab"), requests[1]?.url);
  await assert.rejects(
    client.workflows.blobs.put(new Uint8Array(8 * 1024 * 1024 + 1), {
      workflowId: "w",
    }),
    RangeError,
  );
});

test("the identities of a named workflow: shards and the fan-in identity", () => {
  assert.equal(workflowOfIdentity("starter.rooms"), "rooms");
  assert.equal(workflowOfIdentity("starter.rooms.3"), "rooms");
  assert.equal(workflowOfIdentity("starter.rooms.things"), "rooms");
  assert.equal(workflowOfIdentity("model-checks"), undefined);
  assert.equal(fanInIdentity("rooms", "things"), "starter.rooms.things");
  assert.ok(isFanInIdentity("starter.rooms.things"));
  assert.ok(!isFanInIdentity("starter.rooms.3"));
  assert.throws(() => fanInIdentity("rooms", "3things"), RangeError);
});

const lbbError = (status: number, error: Record<string, unknown> = {}) =>
  new LbbError(status, "", {
    type: "api_error",
    code: "n",
    message: "m",
    ...error,
  } as never);

test("LBB unavailable is a busy status or a request with no answer, also wrapped", () => {
  assert.equal(lbbUnavailable(lbbError(503)), 0);
  assert.equal(lbbUnavailable(lbbError(429)), 0);
  // A full inbox of another instance drains as its turns finish.
  assert.equal(
    lbbUnavailable(
      lbbError(429, {
        type: "rate_limit_error",
        code: "workflow_inbox_full",
        retry_after_seconds: 5,
      }),
    ),
    5_000,
  );
  assert.equal(lbbUnavailable(lbbError(502)), 0);
  assert.equal(lbbUnavailable(lbbError(504)), 0);
  assert.equal(lbbUnavailable(lbbError(500, { code: "server_busy" })), 0);
  assert.equal(
    lbbUnavailable(lbbError(503, { retry_after_seconds: 30 })),
    30_000,
  );
  assert.equal(
    lbbUnavailable(lbbError(503, { retry_after_seconds: 86_400 })),
    3_600_000,
    "a Retry-After of more than an hour waits an hour",
  );
  // Wrapped by the handler's own error.
  assert.equal(
    lbbUnavailable(new Error("lookup failed", { cause: lbbError(503) })),
    0,
  );
  assert.equal(
    lbbUnavailable(markTransportFailure(new TypeError("fetch failed"))),
    0,
  );
  // Not LBB unavailable.
  assert.equal(lbbUnavailable(lbbError(500)), undefined);
  assert.equal(lbbUnavailable(lbbError(400)), undefined);
  assert.equal(lbbUnavailable(lbbError(409)), undefined);
  assert.equal(
    lbbUnavailable(lbbError(429, { retryable: false })),
    undefined,
    "a refusal the server marks final is not a wait",
  );
  assert.equal(
    lbbUnavailable(new TypeError("fetch failed")),
    undefined,
    "a failed request to another service is the handler's own error",
  );
  assert.equal(lbbUnavailable(new Error("boom")), undefined);
  assert.equal(
    lbbUnavailable(new WorkflowError("give up", { cause: lbbError(503) })),
    undefined,
    "a WorkflowError is the handler's verdict",
  );
});

test("LBB waits back off from 5 s to 5 min with jitter and honor Retry-After", () => {
  for (let i = 0; i < 50; i++) {
    const first = lbbWaitMs(0);
    assert.ok(first >= 5_000 && first <= 6_000, `first wait ${first}`);
    const second = lbbWaitMs(1);
    assert.ok(second >= 10_000 && second <= 12_000, `second wait ${second}`);
    const late = lbbWaitMs(40);
    assert.ok(late >= 300_000 && late <= 360_000, `late wait ${late}`);
  }
  assert.ok(lbbWaitMs(0, 120_000) >= 120_000);
});

test("a turn waits for LBB without an attempt until its wait budget is spent", async (t) => {
  const tasks = [task(), task(), task(), task(), task()];
  const { client, calls } = setup(tasks);
  let clock = 1_000_000;
  t.mock.method(Date, "now", () => clock);
  let fail: unknown = lbbError(503, { retry_after_seconds: 60 });
  const counter = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage() {
      throw fail;
    },
  });
  const worker = new WorkflowWorker(client, [counter], {
    worker: "test",
    lbbWaitBudgetMs: 3_600_000,
  });
  const failures = () =>
    calls.filter((c) => c.path.endsWith("/turns/fail")).map((c) => c.body);
  await worker.runOnce();
  let sent = failures().at(-1)!;
  assert.ok(Number(sent.retry_at_ms) >= clock + 60_000, "honors Retry-After");
  assert.equal(sent.non_retryable, false);
  assert.match(String(sent.error), /^LBB was unavailable, the turn waits: /);
  clock += 3_599_000;
  await worker.runOnce();
  assert.ok(failures().at(-1)!.retry_at_ms, "still within the budget");
  clock += 1_000;
  await worker.runOnce();
  sent = failures().at(-1)!;
  assert.equal(
    sent.retry_at_ms,
    undefined,
    "the spent budget counts an attempt",
  );
  assert.doesNotMatch(String(sent.error), /^LBB was unavailable/);
  // Another kind of failure clears the turn's budget.
  fail = new Error("boom");
  await worker.runOnce();
  assert.equal(failures().at(-1)!.retry_at_ms, undefined);
  fail = lbbError(503);
  await worker.runOnce();
  assert.ok(failures().at(-1)!.retry_at_ms, "a new budget starts");
});

test("ctx.sandboxes.run runs code as a step, under the step's effect id and the turn's fence", async () => {
  const calls: {
    method: string;
    path: string;
    key: string | null;
    body: Record<string, unknown>;
  }[] = [];
  const tasks = [task()];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    retryDelayMs: 0,
    fetch: async (input, init) => {
      const path = new URL(input).pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      const key = new Headers(init?.headers).get("idempotency-key");
      calls.push({ method: init?.method ?? "GET", path, key, body });
      const answer =
        path === "/v1/sandboxes"
          ? {
              id: "sbx_1",
              object: "sandbox",
              status: "destroyed",
              run: {
                status: "exited",
                exit_code: 0,
                result: 6,
                command: "cmd_1",
              },
            }
          : path.endsWith("/claim")
            ? { task: tasks.shift() ?? null }
            : {};
      return new Response(JSON.stringify(answer), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  let ran: unknown;
  const summer = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx, state) {
      ran = await ctx.sandboxes!.run("sum", {
        code: "def run(input, config):\n    return sum(input)",
        input: [1, 2, 3],
      });
      return { state };
    },
  });
  await new WorkflowWorker(client, [summer], { worker: "test" }).runOnce();
  const creates = calls.filter((c) => c.path === "/v1/sandboxes");
  assert.equal(creates.length, 1);
  assert.equal(creates[0].key, "stable/sum");
  assert.deepEqual(creates[0].body.workflow_fence, {
    workflow_id: "agent",
    turn: 1,
    token: "token",
    step: "sum",
  });
  assert.deepEqual(ran, {
    result: 6,
    status: "exited",
    exitCode: 0,
    command: "cmd_1",
    ok: true,
    sandbox: "sbx_1",
  });
  assert.equal(calls.filter((c) => c.path.endsWith("/complete")).length, 1);
});

test("a sandbox create whose fence is lost stops the attempt and fails nothing", async () => {
  const tasks = [task()];
  const paths: string[] = [];
  const client = new LbbClient({
    baseUrl: "http://localhost:7400",
    maxRetries: 0,
    retryDelayMs: 0,
    fetch: async (input) => {
      const path = new URL(input).pathname;
      paths.push(path);
      if (path === "/v1/sandboxes")
        return new Response(
          JSON.stringify({
            error: {
              type: "conflict_error",
              code: "sandbox_fence_lost",
              message: "the workflow_fence does not hold turn 1",
              param: "workflow_fence",
            },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      return new Response(
        JSON.stringify(
          path.endsWith("/claim") ? { task: tasks.shift() ?? null } : {},
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const summer = workflow({
    name: "counter",
    version: "v1",
    initialState: { count: 0 },
    async onMessage(ctx, state) {
      await ctx.sandboxes!.run("sum", { code: "def run(i, c):\n    return 1" });
      return { state };
    },
  });
  await new WorkflowWorker(client, [summer], { worker: "test" }).runOnce();
  assert.equal(paths.filter((path) => path.endsWith("/fail")).length, 0);
  assert.equal(paths.filter((path) => path.endsWith("/complete")).length, 0);
});
